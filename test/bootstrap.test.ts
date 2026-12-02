import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bootstrapLoop, bootstrapPrompt, onboardPrompt, BootstrapService, planBootstrap, planOnboard, skillText, type BootstrapView } from "../src/driver/bootstrap.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { createApp } from "../src/server/app.ts";
import { EventBus, type FactoryEvent } from "../src/server/events.ts";
import { FIX } from "./helpers.ts";

const ROOT = resolve(import.meta.dirname, "..");
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-boot-")));
const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
const json = { "content-type": "application/json" };

const base = (parent: string, over: object = {}) => ({ name: "demo", brief: "A thing that does X.", stack: "node-ts", parent, ...over });
const errorsOf = (r: ReturnType<typeof planBootstrap>): string[] => (r.ok ? [] : r.errors);
const opts = (parent: string, existingNames: string[] = []) => ({ defaultParent: parent, existingNames });

test("plan: a good request resolves to a folder under the parent", () => {
  const parent = tmp();
  const p = planBootstrap(base(parent), opts(parent));
  assert.ok(p.ok);
  assert.equal(p.path, join(parent, "demo"));
  assert.equal(p.agent, "claude");
});

test("plan: the default location and the auto stack apply when the form leaves them out", () => {
  const parent = tmp();
  const p = planBootstrap({ name: "x", brief: "y" }, opts(parent));
  assert.ok(p.ok);
  assert.equal(p.path, join(parent, "x"));
  assert.equal(p.stack, "auto");
});

test("plan: every problem is reported at once, in words that say how to fix it", () => {
  const p = planBootstrap({ name: "bad name!", brief: " ", stack: "cobol", agent: "nope", parent: "relative/dir" }, opts(tmp()));
  assert.ok(!p.ok);
  assert.equal(p.errors.length, 5);
  assert.match(p.errors.join("\n"), /letters, digits/);
  assert.match(p.errors.join("\n"), /sentence or two/);
  assert.match(p.errors.join("\n"), /absolute/);
});

test("plan: names already taken (any case), missing parents, non-empty folders and repos around are refused", () => {
  const parent = tmp();
  assert.match(errorsOf(planBootstrap(base(parent, { name: "Demo" }), opts(parent, ["demo"])))[0] ?? "", /already has a target/);
  assert.match(errorsOf(planBootstrap(base(join(parent, "missing")), opts(parent)))[0] ?? "", /not a folder that exists/);

  mkdirSync(join(parent, "demo"));
  writeFileSync(join(parent, "demo", "a.txt"), "x");
  assert.match(errorsOf(planBootstrap(base(parent), opts(parent)))[0] ?? "", /already has files/);

  const repo = tmp();
  git(repo, "init", "-q", "-b", "main");
  assert.match(errorsOf(planBootstrap(base(repo), opts(repo)))[0] ?? "", /inside the git repo/);
});

test("plan: an empty existing folder is fine", () => {
  const parent = tmp();
  mkdirSync(join(parent, "demo"));
  assert.ok(planBootstrap(base(parent), opts(parent)).ok);
});

test("prompt: carries the brief, the factory root and both skills, and says what code already did", () => {
  const done = bootstrapPrompt({ root: ROOT, path: "/p/demo", brief: "Track padel scores.", stack: "web", scaffolded: true });
  assert.match(done, /Track padel scores\./);
  assert.ok(done.includes(`(FACTORY): ${ROOT}`));
  assert.match(done, /starter code already exist/);
  assert.match(done, /# Skill: bootstrap[\s\S]*# Skill: onboard/);
  assert.doesNotMatch(done, /^name: bootstrap/m, "frontmatter is stripped");
  const auto = bootstrapPrompt({ root: ROOT, path: "/p/demo", brief: "x", stack: "auto", scaffolded: false });
  assert.match(auto, /Nothing is scaffolded yet/);
  assert.ok(skillText(ROOT, "onboard").length > 1000);
});

test("loop: claude may run the onboard CLI and commit but not push; copilot gets its own syntax", () => {
  const dir = tmp();
  const c = bootstrapLoop("claude", dir, ROOT);
  assert.ok(c.allowedTools!.includes(`Bash(npm --prefix ${ROOT} run -s onboard*)`));
  assert.ok(c.allowedTools!.includes("Bash(git commit*)"));
  assert.ok(c.disallowedTools!.includes("Bash(git push*)"));
  assert.equal(c.permissionMode, "acceptEdits");
  const k = bootstrapLoop("copilot", dir, ROOT);
  assert.equal(k.permissionMode, undefined);
  assert.ok(k.allowedTools!.some((t) => t.startsWith("shell(")));
});

/** A service whose agent is test/fixtures/fake-bootstrap.ts and whose starter check is a stub. */
function makeService(o: { check?: () => Promise<{ ok: true } | { ok: false; step: string; output: string }>; timeoutMs?: number; clone?: unknown; sshDir?: string } = {}) {
  const parent = tmp();
  const bus = new EventBus();
  const events: FactoryEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const registered: { name: string; path: string }[] = [];
  const names: string[] = [];
  const argsFile = join(parent, "args.json");
  process.env.FAKE_ARGS_FILE = argsFile;
  const service = new BootstrapService({
    executor: localExecutor([process.execPath, "--import", import.meta.resolve("tsx"), join(FIX, "fake-bootstrap.ts")]),
    bus,
    root: ROOT,
    defaultParent: parent,
    targetNames: () => names,
    targetPaths: () => registered.map((target) => target.path),
    register(name, path) {
      registered.push({ name, path });
      names.push(name);
      return { ok: true };
    },
    check: (o.check ?? (async () => ({ ok: true }))) as never,
    sshDir: o.sshDir ?? tmp(),
    ...(o.clone ? { clone: o.clone as never } : {}),
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
  });
  return { service, parent, events, registered, argsFile };
}

async function finished(service: BootstrapService, id: string): Promise<BootstrapView> {
  for (let i = 0; i < 400; i++) {
    const v = service.get(id)!;
    if (v.status !== "running") return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("job did not finish");
}

const start = (s: BootstrapService, over: object = {}) => {
  const r = s.start({ name: "demo", brief: "A thing.", stack: "node-ts", ...over });
  assert.ok(r.ok, r.ok ? "" : r.errors.join("; "));
  return r.job;
};

test("job: scaffolds, registers, runs the agent in the new folder, verifies, and finishes done", async () => {
  process.env.FAKE_BOOT = "ok";
  const { service, parent, events, registered, argsFile } = makeService();
  const job = start(service);
  const done = await finished(service, job.id);

  assert.equal(done.status, "done", done.error ?? "");
  assert.deepEqual(done.steps.map((s) => s.state), ["done", "done", "done", "done"]);
  assert.deepEqual(registered, [{ name: "demo", path: join(parent, "demo") }]);
  assert.ok(existsSync(join(parent, "demo/package.json")), "starter written by code");
  assert.ok(existsSync(join(parent, "demo/factory.config.json")), "contract written by the agent");
  assert.equal(git(join(parent, "demo"), "status", "--porcelain"), "");
  assert.equal(done.checks!.every((c) => c.ok), true);
  assert.match(done.steps[3]!.detail!, /1 of 1 issues can run/);
  assert.match(done.text, /Bootstrapped/);
  assert.deepEqual(done.usage, { amount: 0.42, unit: "usd" });
  assert.ok(done.activity.some((a) => a.startsWith("Bash")));
  assert.ok(events.some((e) => e.type === "bootstrap-changed" && e.id === job.id));
  assert.ok(events.some((e) => e.type === "targets-changed"));

  const seen = JSON.parse(readFileSync(argsFile, "utf8"));
  assert.equal(seen.cwd, join(parent, "demo"), "the agent runs in the new project");
  assert.match(seen.argv.join(" "), /--permission-mode acceptEdits/);
  assert.match(seen.argv.join(" "), /A thing\./);
});

test("job: a failing starter check stops before any agent runs and keeps the folder", async () => {
  process.env.FAKE_BOOT = "ok";
  const { service, parent } = makeService({ check: async () => ({ ok: false, step: "npm run gate", output: "tsc exploded" }) });
  const done = await finished(service, start(service).id);
  assert.equal(done.status, "failed");
  assert.deepEqual(done.steps.map((s) => s.state), ["done", "failed", "pending", "pending"]);
  assert.match(done.error!, /tsc exploded/);
  assert.match(done.error!, new RegExp(`kept at ${parent}`));
  assert.ok(!existsSync(join(parent, "demo/factory.config.json")), "the agent never ran");
});

test("job: stack 'auto' makes an empty repo and leaves the stack to the agent; the check is skipped", async () => {
  process.env.FAKE_BOOT = "ok";
  const { service, parent } = makeService();
  const job = start(service, { stack: "auto" });
  assert.equal(job.steps[1]!.state, "skipped");
  const done = await finished(service, job.id);
  assert.equal(done.status, "done", done.error ?? "");
  assert.ok(!existsSync(join(parent, "demo/package.json")), "no starter was written by code");
});

test("job: the agent's word is a claim; a dirty tree it leaves behind fails verification", async () => {
  process.env.FAKE_BOOT = "dirty";
  const { service } = makeService();
  const done = await finished(service, start(service).id);
  assert.equal(done.status, "failed");
  assert.equal(done.steps[3]!.state, "failed");
  assert.match(done.error!, /git state/);
  assert.ok(done.checks!.some((c) => !c.ok && c.name === "git state"));
});

test("job: an agent that ends without a result fails the agent step and says how to finish by hand", async () => {
  process.env.FAKE_BOOT = "silent";
  const { service } = makeService();
  const done = await finished(service, start(service).id);
  assert.equal(done.status, "failed");
  assert.equal(done.steps[2]!.state, "failed");
  assert.match(done.error!, /ended without a reply/);
  assert.match(done.error!, /\/onboard/);
});

test("job: stopping the agent ends the job as stopped, not failed", async () => {
  process.env.FAKE_BOOT = "hang";
  const { service } = makeService();
  const job = start(service);
  for (let i = 0; i < 200 && !service.stop(job.id); i++) await new Promise((r) => setTimeout(r, 25));
  const done = await finished(service, job.id);
  assert.equal(done.status, "stopped");
  assert.equal(service.stop(job.id), false, "nothing left to stop");
});

test("job: the same name can't be started twice while the first is still running", async () => {
  process.env.FAKE_BOOT = "hang";
  const { service } = makeService();
  const first = start(service);
  const again = service.start({ name: "demo", brief: "x", stack: "node-ts" });
  assert.ok(!again.ok && /already has a target|already being set up/.test(again.errors[0]!));
  for (let i = 0; i < 200 && !service.stop(first.id); i++) await new Promise((r) => setTimeout(r, 25));
  await finished(service, first.id);
});

test("api: the form's choices, validation errors, a started job and its progress", async () => {
  process.env.FAKE_BOOT = "ok";
  const { service, parent } = makeService();
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: parent, targets: [] }, { bootstrap: service });
  const post = (url: string, body: unknown) => app.request(url, { method: "POST", headers: json, body: JSON.stringify(body) });

  const page = await (await app.request("/api/bootstrap")).json();
  assert.equal(page.info.parent, parent);
  assert.deepEqual(page.info.stacks.map((s: { id: string }) => s.id), ["auto", "node-ts", "web", "none"]);
  assert.deepEqual(page.info.agents.map((a: { name: string }) => a.name), ["claude", "copilot"]);

  const bad = await post("/api/bootstrap", { name: "", brief: "" });
  assert.equal(bad.status, 400);
  assert.ok((await bad.json()).errors.length >= 2);
  assert.equal((await post("/api/bootstrap", "nope")).status, 400);

  const ok = await post("/api/bootstrap", { name: "viaapi", brief: "Do it.", stack: "node-ts" });
  assert.equal(ok.status, 202);
  const job = await ok.json();
  assert.equal(job.status, "running");
  const done = await finished(service, job.id);
  assert.equal(done.status, "done", done.error ?? "");
  assert.equal(((await (await app.request(`/api/bootstrap/${job.id}`)).json()) as BootstrapView).status, "done");
  assert.equal((await app.request("/api/bootstrap/nope")).status, 404);
  assert.equal((await post(`/api/bootstrap/${job.id}/stop`, {})).status, 409);
  assert.equal((await (await app.request("/api/bootstrap")).json()).jobs[0].id, job.id);
});

test("api: refuses cross-site writes like every other route, and answers 404 when the server has no bootstrap", async () => {
  const dataDir = tmp();
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir, targets: [] });
  assert.equal((await app.request("/api/bootstrap")).status, 404);
  const cross = await app.request("/api/bootstrap", { method: "POST", headers: { ...json, origin: "https://evil.example" }, body: "{}" });
  assert.equal(cross.status, 403);
  const form = await app.request("/api/bootstrap", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
  assert.equal(form.status, 415);
});

function existingRepo(): string {
  const path = tmp();
  git(path, "init", "-q", "-b", "main");
  writeFileSync(join(path, "README.md"), "# Existing project\n");
  writeFileSync(join(path, "AGENTS.md"), "# Existing instructions\n");
  git(path, "add", "README.md", "AGENTS.md");
  git(path, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial");
  return path;
}

test("onboard plan rejects dirty, nested, registered and non-Git paths", () => {
  const path = existingRepo();
  const options = { root: ROOT, existingNames: [], existingPaths: [] };
  assert.ok(planOnboard({ path }, options).ok);
  assert.ok(!planOnboard({ path: ROOT }, options).ok);
  assert.ok(!planOnboard({ path: tmp() }, options).ok);
  mkdirSync(join(path, "nested"));
  const nested = planOnboard({ path: join(path, "nested") }, options);
  assert.ok(!nested.ok && nested.errors.some((e) => /repository root/.test(e)));
  const registered = planOnboard({ path }, { ...options, existingPaths: [path] });
  assert.ok(!registered.ok && registered.errors.some((e) => /already registered/.test(e)));
  writeFileSync(join(path, "README.md"), "owner's changes");
  const dirty = planOnboard({ path }, options);
  assert.ok(!dirty.ok && dirty.errors.some((e) => /uncommitted changes/.test(e)));
});

test("onboard job preserves existing code, runs the onboard skill, verifies and registers", async () => {
  process.env.FAKE_BOOT = "ok";
  const { service, registered, argsFile } = makeService();
  const path = existingRepo();
  const start = service.startOnboard({ path, name: "suite", brief: "Extend this project." });
  assert.ok(start.ok, start.ok ? "" : start.errors.join("; "));
  const job = await finished(service, start.job.id);
  assert.equal(job.kind, "onboard");
  assert.equal(job.status, "done", job.error ?? "");
  assert.deepEqual(job.steps.map((s) => s.state), ["done", "done", "done", "done"]);
  assert.deepEqual(registered, [{ name: "suite", path }]);
  assert.equal(readFileSync(join(path, "README.md"), "utf8"), "# Existing project\n");
  assert.equal(readFileSync(join(path, "AGENTS.md"), "utf8"), "# Existing instructions\n");
  assert.equal(git(path, "status", "--porcelain"), "");
  assert.ok(job.checks?.every((c) => c.ok));
  const args = JSON.parse(readFileSync(argsFile, "utf8"));
  assert.equal(args.cwd, path);
  assert.match(args.argv.join(" "), /# Skill: onboard/);
  assert.doesNotMatch(args.argv.join(" "), /# Skill: bootstrap/);
  assert.match(onboardPrompt({ root: ROOT, path, brief: "" }), /Never overwrite existing files/);
});

test("onboard failures do not register an incomplete target", async () => {
  process.env.FAKE_BOOT = "dirty";
  const { service, registered } = makeService();
  const started = service.startOnboard({ path: existingRepo() });
  assert.ok(started.ok);
  const job = await finished(service, started.job.id);
  assert.equal(job.status, "failed");
  assert.equal(job.steps.find((s) => s.id === "verify")?.state, "failed");
  assert.match(job.error!, /git state/);
  assert.deepEqual(registered, []);
});

test("onboard recovers from a denied Git command in the same agent session", async () => {
  process.env.FAKE_BOOT = "approval";
  const { service, registered, argsFile } = makeService();
  const path = existingRepo();
  const started = service.startOnboard({ path, name: "approval" });
  assert.ok(started.ok);
  const job = await finished(service, started.job.id);
  assert.equal(job.status, "done", job.error ?? "");
  const args = JSON.parse(readFileSync(argsFile, "utf8")) as { argv: string[] };
  assert.ok(args.argv.includes("--resume"), "the correction resumes the original session");
  assert.ok(args.argv.some((s) => /git add/.test(s) && /without.*-C/i.test(s)));
  assert.deepEqual(job.usage, { amount: 0.52, unit: "usd" });
  assert.deepEqual(registered, [{ name: "approval", path }]);
  assert.equal(git(path, "status", "--porcelain"), "");
});

test("onboard stops after one unsuccessful permission correction and explains the denial", async () => {
  process.env.FAKE_BOOT = "approval-uncommitted";
  const { service, registered, argsFile } = makeService();
  const started = service.startOnboard({ path: existingRepo() });
  assert.ok(started.ok);
  const job = await finished(service, started.job.id);
  assert.equal(job.status, "failed");
  assert.match(job.error!, /Git command was denied/);
  assert.ok((JSON.parse(readFileSync(argsFile, "utf8")) as { argv: string[] }).argv.includes("--resume"));
  assert.deepEqual(job.usage, { amount: 0.2, unit: "usd" });
  assert.deepEqual(registered, []);
});

test("onboard verifies the instructions even when the backlog and Git checks pass", async () => {
  process.env.FAKE_BOOT = "missing-doc";
  const { service, registered } = makeService();
  const started = service.startOnboard({ path: existingRepo() });
  assert.ok(started.ok);
  const job = await finished(service, started.job.id);
  assert.equal(job.status, "failed");
  assert.match(job.error!, /onboarding files: missing: CLAUDE\.md/);
  assert.deepEqual(registered, []);
});

test("onboard API validates and starts existing-repository jobs", async () => {
  process.env.FAKE_BOOT = "ok";
  const { service, parent } = makeService();
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: parent, targets: [] }, { bootstrap: service });
  const post = (body: unknown) => app.request("/api/onboard", { method: "POST", headers: json, body: JSON.stringify(body) });
  assert.equal((await post({ path: "relative" })).status, 400);
  const response = await post({ path: existingRepo(), name: "existing" });
  assert.equal(response.status, 202);
  const job = await response.json() as BootstrapView;
  assert.equal(job.kind, "onboard");
  assert.equal((await finished(service, job.id)).status, "done");
});

test("clone job: fetches the URL with the picked key, then onboards the clone and registers it", async () => {
  process.env.FAKE_BOOT = "ok";
  const sshDir = tmp();
  writeFileSync(join(sshDir, "work"), "-----BEGIN OPENSSH PRIVATE KEY-----\n");
  const seen: { url: string; dest: string; key: string | undefined }[] = [];
  const clone = async (url: string, dest: string, o: { key?: { name: string } | null }) => {
    seen.push({ url, dest, key: o.key?.name });
    mkdirSync(dest);
    git(dest, "init", "-q", "-b", "main");
    writeFileSync(join(dest, "README.md"), "# Cloned\n");
    git(dest, "add", "README.md");
    git(dest, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial");
    return { ok: true };
  };
  const { service, registered, parent } = makeService({ sshDir, clone });
  assert.deepEqual(service.info().sshKeys, [{ name: "work" }]);
  const started = service.startClone({ url: "git@github.com:o/cloned.git", sshKey: "work" });
  assert.ok(started.ok, started.ok ? "" : started.errors.join("; "));
  const job = await finished(service, started.job.id);
  assert.equal(job.status, "done", job.error ?? "");
  assert.deepEqual(job.steps.map((s) => [s.id, s.state]), [["clone", "done"], ["inspect", "done"], ["agent", "done"], ["verify", "done"], ["register", "done"]]);
  assert.deepEqual(seen, [{ url: "git@github.com:o/cloned.git", dest: join(parent, "cloned"), key: "work" }]);
  assert.deepEqual(registered, [{ name: "cloned", path: join(parent, "cloned") }]);
});

test("clone job: a failed clone stops there, registers nothing and shows git's reason", async () => {
  const { service, registered } = makeService({ clone: async () => ({ ok: false, error: "Permission denied (publickey)." }) });
  const started = service.startClone({ url: "git@github.com:o/private.git" });
  assert.ok(started.ok);
  const job = await finished(service, started.job.id);
  assert.equal(job.status, "failed");
  assert.deepEqual(job.steps.map((s) => s.state), ["failed", "pending", "pending", "pending", "pending"]);
  assert.match(job.error!, /Permission denied/);
  assert.deepEqual(registered, []);
});

test("onboard API: a url starts a clone job and a bad one is refused", async () => {
  const { service, parent } = makeService({ clone: async () => ({ ok: false, error: "no network" }) });
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: parent, targets: [] }, { bootstrap: service });
  const post = (body: unknown) => app.request("/api/onboard", { method: "POST", headers: json, body: JSON.stringify(body) });
  assert.equal((await post({ url: "ext::sh -c id" })).status, 400);
  const ok = await post({ url: "git@github.com:o/r.git" });
  assert.equal(ok.status, 202);
  const job = await ok.json() as BootstrapView;
  assert.equal(job.steps[0]!.id, "clone");
  assert.equal((await finished(service, job.id)).status, "failed");
});
