import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { EventBus } from "../src/server/events.ts";
import { ChatService } from "../src/driver/chat.ts";
import { ChatStore } from "../src/driver/chat-store.ts";
import { PROJECT_CHAT_KEY } from "../src/core/chat-keys.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { copilotTranscript, editContract, FIX, gitOut, gitTarget } from "./helpers.ts";

const ISSUE = ".scratch/alpha/issues/06-review-copy.md";
const SID = "11111111-1111-4111-8111-111111111111";
const json = { "content-type": "application/json" };

/** A one-turn stream whose final reply is `reply`. */
function transcript(dir: string, reply: string): string {
  const file = join(dir, `t-${Math.random().toString(36).slice(2)}.jsonl`);
  const lines = [
    { type: "system", subtype: "init", session_id: SID, model: "fake", permissionMode: "default" },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: ISSUE } }] }, session_id: SID },
    { type: "assistant", message: { content: [{ type: "text", text: reply }] }, session_id: SID },
    { type: "result", subtype: "success", is_error: false, session_id: SID, total_cost_usd: 0.05, num_turns: 2, result: reply },
  ];
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

const proposal = (o: object) => `We agree.\n\n\`\`\`factory-triage\n${JSON.stringify(o)}\n\`\`\``;

function makeApp(dataDir = mkdtempSync(join(tmpdir(), "factory-chat-")), path = gitTarget()) {
  const trace = new TraceStore(dataDir);
  const store = new ChatStore(trace.db);
  const bus = new EventBus();
  const argsFile = join(dataDir, "args.json");
  process.env.FAKE_ARGS_FILE = argsFile;
  const service = new ChatService({
    store,
    bus,
    executor: localExecutor([process.execPath, join(FIX, "fake-claude.mjs")]),
    today: () => "2026-10-07",
    imagesDir: join(dataDir, "chat-images"),
  });
  const app = createApp(
    { host: "127.0.0.1", port: 4700, dataDir, targets: [{ name: "fixture", path }] },
    { bus, trace, chat: { service, store }, today: () => "2026-10-07" },
  );
  const say = (text: string) => app.request("/api/targets/fixture/chat", { method: "POST", headers: json, body: JSON.stringify({ issue: ISSUE, text }) });
  const view = async () => (await (await app.request(`/api/targets/fixture/chat?issue=${encodeURIComponent(ISSUE)}`)).json()) as any;
  const apply = (message: number) =>
    app.request("/api/targets/fixture/chat/apply", { method: "POST", headers: json, body: JSON.stringify({ issue: ISSUE, message }) });
  const settled = async () => {
    for (let i = 0; i < 200 && service.isActive("fixture", ISSUE); i++) await new Promise((r) => setTimeout(r, 25));
  };
  const args = () => JSON.parse(readFileSync(argsFile, "utf8")).argv as string[];
  const session = () => JSON.parse(readFileSync(argsFile, "utf8")).session as string;
  return { app, path, dataDir, say, view, apply, settled, args, session, service, store, bus };
}

test("two messages share one session; the transcript survives a restart", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "Which screens?");
  assert.equal((await c.say("Is the copy done?")).status, 202);
  assert.equal((await c.say("Again")).status, 409, "one turn at a time");
  await c.settled();
  const first = c.args();
  const sid = first[first.indexOf("--session-id") + 1]!;
  assert.match(first[first.indexOf("-p") + 1]!, /triage chat[\s\S]*06-review-copy\.md[\s\S]*The owner says:\n\nIs the copy done\?$/);
  assert.ok(first.includes("--disallowedTools") && first.includes("Write"));
  assert.ok(first.includes("WebFetch") && first.includes("WebSearch"), "the chat can read docs the owner links");
  assert.equal(c.session(), "chat", "the target's hooks can tell a chat turn from a run");

  assert.equal((await c.say("Only the review screens.")).status, 202);
  await c.settled();
  const second = c.args();
  assert.equal(second[second.indexOf("--resume") + 1], sid);
  assert.equal(second[second.indexOf("-p") + 1], "Only the review screens.");

  const again = makeApp(c.dataDir, c.path);
  const v = await again.view();
  assert.deepEqual(
    v.messages.map((m: any) => [m.role, m.text]),
    [
      ["owner", "Is the copy done?"],
      ["agent", "Which screens?"],
      ["owner", "Only the review screens."],
      ["agent", "Which screens?"],
    ],
  );
  assert.deepEqual(v.messages[1].usage, { amount: 0.05, unit: "usd" });
  assert.equal(v.live, null);
});

test("project chat answers independently of issue chat and resumes across a restart", async () => {
  const c = makeApp();
  const url = "/api/targets/fixture/project-chat";
  const events: string[] = [];
  c.bus.subscribe((event) => {
    if (event.type === "chat-changed") events.push(`${event.target}/${event.issue}`);
  });
  const say = (text: string) => c.app.request(url, { method: "POST", headers: json, body: JSON.stringify({ text }) });
  const settled = async () => {
    for (let i = 0; i < 200 && c.service.isActive("fixture", PROJECT_CHAT_KEY); i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(c.service.isActive("fixture", PROJECT_CHAT_KEY), false);
  };
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "The latest commit is abc123.");
  assert.deepEqual(await (await c.app.request(url)).json(), { messages: [], live: null });
  assert.equal((await say("What is the latest commit?")).status, 202);
  assert.equal((await say("One more question")).status, 409);
  await settled();
  const first = c.args();
  const sid = first[first.indexOf("--session-id") + 1]!;
  assert.match(first[first.indexOf("-p") + 1]!, /local Git history[\s\S]*read-only conversation[\s\S]*What is the latest commit\?$/);
  assert.ok(first.includes("--disallowedTools") && first.includes("Write"));
  assert.deepEqual((await c.view()).messages, [], "project chat does not appear on an issue");
  assert.ok(events.includes(`fixture/${PROJECT_CHAT_KEY}`), "live events identify the project chat");
  const other = createApp(
    { host: "127.0.0.1", port: 4700, dataDir: c.dataDir, targets: [{ name: "other", path: c.path }] },
    { chat: { service: c.service, store: c.store } },
  );
  assert.deepEqual(await (await other.request("/api/targets/other/project-chat")).json(), { messages: [], live: null });

  assert.equal((await say("And the deployment URL?")).status, 202);
  await settled();
  const second = c.args();
  assert.equal(second[second.indexOf("--resume") + 1], sid);
  assert.equal(second[second.indexOf("-p") + 1], "And the deployment URL?");

  const again = makeApp(c.dataDir, c.path);
  const view = await (await again.app.request(url)).json() as any;
  assert.deepEqual(view.messages.map((m: any) => [m.role, m.text, m.proposal]), [
    ["owner", "What is the latest commit?", null],
    ["agent", "The latest commit is abc123.", null],
    ["owner", "And the deployment URL?", null],
    ["agent", "The latest commit is abc123.", null],
  ]);
  assert.equal(view.live, null);
});

test("project chat validates requests and uses the contract's chat agent", async () => {
  const path = gitTarget();
  editContract(path, (contract) => {
    contract.chatAgent = "copilot";
    contract.backlog = "absent/*.md";
  });
  const c = makeApp(undefined, path);
  const url = "/api/targets/fixture/project-chat";
  const send = (body: object) => c.app.request(url, { method: "POST", headers: json, body: JSON.stringify(body) });
  assert.equal((await c.app.request("/api/targets/fixture/backlog")).status, 409);
  assert.equal((await c.app.request(url)).status, 200, "chat works even when the backlog cannot be read");
  assert.equal((await c.app.request("/api/targets/missing/project-chat")).status, 404);
  assert.equal((await send({ text: " " })).status, 400);
  assert.equal((await c.app.request(`${url}/stop`, { method: "POST", headers: json, body: "{}" })).status, 409);
  process.env.FAKE_TRANSCRIPT = copilotTranscript(c.dataDir, "Look in README.md.");
  assert.equal((await send({ text: "Where is it?" })).status, 202);
  for (let i = 0; i < 200 && c.service.isActive("fixture", PROJECT_CHAT_KEY); i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(c.service.isActive("fixture", PROJECT_CHAT_KEY), false);
  assert.ok(c.args().includes("--deny-tool=write"));
  const view = await (await c.app.request(url)).json() as any;
  assert.equal(view.messages[1].text, "Look in README.md.");
  assert.deepEqual(view.messages[1].usage, { amount: 0.33, unit: "premium-requests" });
});

test("project chat can be stopped immediately after sending", async () => {
  const c = makeApp();
  const url = "/api/targets/fixture/project-chat";
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "An answer.");
  assert.equal((await c.app.request(url, { method: "POST", headers: json, body: JSON.stringify({ text: "Summarize the project." }) })).status, 202);
  assert.equal((await c.app.request(`${url}/stop`, { method: "POST", headers: json, body: "{}" })).status, 202);
  for (let i = 0; i < 200 && c.service.isActive("fixture", PROJECT_CHAT_KEY); i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(c.service.isActive("fixture", PROJECT_CHAT_KEY), false);
  const view = await (await c.app.request(url)).json() as any;
  assert.equal(view.messages[1].error, "Stopped before the agent finished.");
  assert.equal(view.live, null);
});

test("a proposal previews as a diff, applies as one commit with new issues, then reads as applied", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(
    c.dataDir,
    proposal({
      note: "Review screens only; export split out.",
      status: "ready-for-agent",
      newIssues: [{ slug: "export-copy", title: "Export the copy", status: "needs-triage", body: "## What\n\nCSV of all strings.\n" }],
    }),
  );
  await c.say("Split export out and send it to the agent.");
  await c.settled();
  const reply = (await c.view()).messages[1];
  assert.equal(reply.prose, "We agree.");
  assert.equal(reply.proposal.state, "ready");
  assert.ok(reply.proposal.diff.some((l: any) => l.op === "add" && l.text === "Status: ready-for-agent"));
  assert.deepEqual(reply.proposal.newFiles.map((f: any) => f.path), [".scratch/alpha/issues/07-export-copy.md"]);

  const r = await c.apply(reply.id);
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  assert.deepEqual(gitOut(c.path, "show", "--name-only", "--format=%s", "HEAD").split("\n").filter(Boolean), [
    `chore(backlog): triage chat on ${ISSUE}`,
    ISSUE,
    ".scratch/alpha/issues/07-export-copy.md",
  ]);
  assert.equal(gitOut(c.path, "status", "--porcelain"), "");
  assert.match(readFileSync(join(c.path, ISSUE), "utf8"), /^Status: ready-for-agent$/m);
  const after = (await c.view()).messages[1];
  assert.equal(after.proposal.state, "applied");
  assert.equal((await c.apply(reply.id)).status, 409, "applying twice is refused");
});

test("stale, invalid and uncommitted: Apply refuses and writes nothing", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, proposal({ note: "Done here.", status: "done" }));
  await c.say("Close it.");
  await c.settled();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, proposal({ note: "x", status: "shipped" }));
  await c.say("Typo?");
  await c.settled();
  const [, good, , bad] = (await c.view()).messages;
  assert.equal(bad.proposal.state, "blocked");
  assert.match(bad.proposal.reason, /status must be one of/);
  assert.equal((await c.apply(bad.id)).status, 409);

  writeFileSync(join(c.path, ISSUE), readFileSync(join(c.path, ISSUE), "utf8") + "my draft\n");
  assert.match(((await (await c.apply(good.id)).json()) as any).errors[0], /changed after this proposal/);
  assert.equal(gitOut(c.path, "rev-list", "--count", "HEAD"), "1");
  assert.ok(readFileSync(join(c.path, ISSUE), "utf8").endsWith("my draft\n"));
});

test("the next turn after the issue changed tells the agent to re-read it", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "Ok.");
  await c.say("Hi");
  await c.settled();
  writeFileSync(join(c.path, ISSUE), readFileSync(join(c.path, ISSUE), "utf8") + "\nmore\n");
  await c.say("I edited it.");
  await c.settled();
  const a = c.args();
  assert.match(a[a.indexOf("-p") + 1]!, /^\[\.scratch\/alpha\/issues\/06-review-copy\.md changed since your last reply/);
});

const PNG = "data:image/png;base64," + Buffer.from("\x89PNG fake").toString("base64");

test("pasted images are stored, pointed out to the agent, readable by it and served to the page", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "I see the overlap.");
  const send = (body: object) => c.app.request("/api/targets/fixture/chat", { method: "POST", headers: json, body: JSON.stringify({ issue: ISSUE, ...body }) });
  assert.equal((await send({ text: "This overlaps", images: [PNG] })).status, 202);
  await c.settled();
  const argv = c.args();
  const dir = join(c.dataDir, "chat-images");
  assert.equal(argv[argv.indexOf("--add-dir") + 1], dir);
  const prompt = argv[argv.indexOf("-p") + 1]!;
  const path = new RegExp(`${dir}/[0-9a-f-]{36}\\.png`).exec(prompt)?.[0];
  assert.ok(path, prompt);
  assert.match(prompt, /This overlaps\n\n\[The owner attached a screenshot\. Look at it before answering/);
  assert.equal(readFileSync(path).toString(), "\x89PNG fake");

  const owner = (await c.view()).messages[0];
  assert.deepEqual(owner.images, [path.split("/").pop()]);
  const served = await c.app.request(`/api/chat-images/${owner.images[0]}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "image/png");
  assert.equal((await c.app.request("/api/chat-images/..%2Fargs.json")).status, 404);

  assert.equal((await send({ images: [PNG] })).status, 202, "an image alone is a message");
  await c.settled();
  assert.equal((await send({ text: "x", images: ["not a data url"] })).status, 400);
  assert.equal((await send({ text: "x", images: Array(7).fill(PNG) })).status, 400);
  assert.equal((await send({ text: " " })).status, 400);
  assert.ok(existsSync(dir));

  // Any other file goes the same way, under its own name; only pictures and PDFs open in the browser.
  const doc = (type: string, name: string) => `data:${type};name=${encodeURIComponent(name)};base64,${Buffer.from("%PDF fake").toString("base64")}`;
  assert.equal((await send({ text: "See the spec", images: [doc("application/pdf", "Spec v2.pdf"), doc("application/vnd.ms-excel", "plan.xls")] })).status, 202);
  await c.settled();
  const withFiles = (await c.view()).messages.filter((m: any) => m.role === "owner").pop();
  assert.equal(withFiles.images.length, 2);
  assert.match(withFiles.images[0], /^[0-9a-f-]{36}_Spec-v2\.pdf$/);
  const prompt2 = c.args()[c.args().indexOf("-p") + 1]!;
  assert.match(prompt2, /attached 2 files\. Read each[\s\S]*Spec-v2\.pdf[\s\S]*plan\.xls/);
  const pdf = await c.app.request(`/api/chat-images/${withFiles.images[0]}`);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  const xls = await c.app.request(`/api/chat-images/${withFiles.images[1]}`);
  assert.equal(xls.headers.get("content-type"), "application/octet-stream");
  assert.match(xls.headers.get("content-disposition")!, /^attachment; filename="plan\.xls"$/);
});

test("a target whose chats run on Copilot: read-only flags, one session resumed by id, images attached, premium requests", async () => {
  const path = gitTarget();
  editContract(path, (c) => (c.chatAgent = "copilot"));
  const c = makeApp(undefined, path);
  process.env.FAKE_TRANSCRIPT = copilotTranscript(c.dataDir, "Which screens?");
  const send = (body: object) => c.app.request("/api/targets/fixture/chat", { method: "POST", headers: json, body: JSON.stringify({ issue: ISSUE, ...body }) });
  assert.equal((await send({ text: "Is the copy done?", images: [PNG] })).status, 202);
  await c.settled();
  const first = c.args();
  assert.equal(first[first.indexOf("--output-format") + 1], "json");
  const sid = first[first.indexOf("--session-id") + 1]!;
  assert.ok(first.includes("--deny-tool=write") && first.includes("--disable-builtin-mcps"));
  assert.ok(!first.includes("--disallowedTools"), "no Claude flags");
  const attached = first[first.indexOf("--attachment") + 1]!;
  assert.match(attached, new RegExp(`${join(c.dataDir, "chat-images")}/[0-9a-f-]{36}\\.png`));
  assert.ok(first[first.indexOf("-p") + 1]!.includes(attached), "the path is in the prompt too");

  assert.equal((await send({ text: "Only the review screens." })).status, 202);
  await c.settled();
  const second = c.args();
  assert.equal(second[second.indexOf("--session-id") + 1], sid, "the next turn resumes the same session");
  assert.equal(second[second.indexOf("-p") + 1], "Only the review screens.");
  assert.ok(!second.includes("--attachment"));

  const v = await c.view();
  assert.deepEqual(v.messages[1].usage, { amount: 0.33, unit: "premium-requests" });
  assert.equal(v.messages[1].text, "Which screens?");
});

test("when the chat's agent changes, the next turn starts a new session with the first prompt", async () => {
  const path = gitTarget();
  const c = makeApp(undefined, path);
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "Which screens?");
  await c.say("Is the copy done?");
  await c.settled();
  const claudeSid = c.args()[c.args().indexOf("--session-id") + 1];

  editContract(path, (k) => (k.chatAgent = "copilot"));
  process.env.FAKE_TRANSCRIPT = copilotTranscript(c.dataDir, "Still on it.");
  await c.say("Any news?");
  await c.settled();
  const a = c.args();
  assert.notEqual(a[a.indexOf("--session-id") + 1], claudeSid);
  assert.match(a[a.indexOf("-p") + 1]!, /triage chat[\s\S]*The owner says:\n\nAny news\?$/);
});
