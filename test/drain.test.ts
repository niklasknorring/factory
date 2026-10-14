import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextDrainStep, type DrainOptions, type DrainedRun } from "../src/core/drain.ts";
import type { PlannedIssue } from "../src/core/backlog.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { Drainer } from "../src/driver/drain.ts";
import { Runner } from "../src/driver/runner.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { createApp } from "../src/server/app.ts";
import { EventBus } from "../src/server/events.ts";
import { FIX, gitTarget } from "./helpers.ts";

// ---- the pure step ----

const issue = (path: string, feature: string, pick: PlannedIssue["pick"]["state"] = "pickable") =>
  ({ path, feature, pick: pick === "blocked" ? { state: "blocked", waitingOn: [1], missing: [] } : { state: pick } }) as PlannedIssue;

const plan = {
  issues: [issue("a/01", "a"), issue("a/02", "a", "blocked"), issue("b/01", "b")],
  pickOrder: ["a/01", "b/01"],
};
const opts = (o: Partial<DrainOptions> = {}): DrainOptions => ({
  feature: null,
  maxIssues: null,
  maxCostUsd: null,
  maxPremiumRequests: null,
  maxMinutes: null,
  stopOnEscalation: true,
  ...o,
});
const ran = (issue: string, status = "done", usd: number | null = 0.1): DrainedRun => ({ issue, runId: `r-${issue}`, status, usage: usd === null ? null : { amount: usd, unit: "usd" } });
const step = (o: Partial<DrainOptions>, runs: DrainedRun[] = [], { now = 0, pauseRequested = false } = {}) =>
  nextDrainStep(plan, opts(o), { runs, startedAt: 0, pauseRequested }, now);

test("drain step: picks in pick order, within the feature, never the same issue twice", () => {
  assert.deepEqual(step({}), { do: "run", issue: "a/01" });
  assert.deepEqual(step({ feature: "b" }), { do: "run", issue: "b/01" });
  // a/01 ran and is somehow still pickable: skip it rather than loop on it.
  assert.deepEqual(step({}, [ran("a/01")]), { do: "run", issue: "b/01" });
  assert.deepEqual(step({ feature: "a" }, [ran("a/01")]), { do: "stop", reason: "nothing left that can run (2 ready but blocked)" });
  assert.deepEqual(step({ feature: "b" }, [ran("b/01")]), { do: "stop", reason: "nothing left that can run (1 ready but blocked)" });
});

test("drain step: anything but done stops it; escalation only when asked to", () => {
  for (const status of ["failed", "aborted", "timed-out"]) {
    assert.deepEqual(step({ stopOnEscalation: false }, [ran("a/01", status)]), { do: "stop", reason: `a/01 ended ${status}` });
  }
  assert.deepEqual(step({}, [ran("a/01", "escalated")]), { do: "stop", reason: "a/01 escalated" });
  assert.deepEqual(step({ stopOnEscalation: false }, [ran("a/01", "escalated")]), { do: "run", issue: "b/01" });
});

test("drain step: each limit and a pause stop it before the next issue", () => {
  assert.deepEqual(step({}, [], { pauseRequested: true }), { do: "stop", reason: "paused" });
  assert.equal(step({ maxIssues: 1 }, [ran("a/01")]).do, "stop");
  assert.equal(step({ maxIssues: 2 }, [ran("a/01")]).do, "run");
  assert.equal(step({ maxCostUsd: 0.25 }, [ran("a/01", "done", 0.3)]).do, "stop");
  assert.equal(step({ maxCostUsd: 0.25 }, [ran("a/01", "done", null)]).do, "run", "unknown cost counts as 0");
  assert.deepEqual(step({ maxMinutes: 10 }, [], { now: 10 * 60_000 }), { do: "stop", reason: "reached the time limit of 10 min" });
  assert.equal(step({ maxMinutes: 10 }, [], { now: 10 * 60_000 - 1 }).do, "run");
});

// ---- draining a real (fixture) repo with the acting fake agent and real verification ----

const G = ".scratch/gamma/issues";

/** The fixture target plus feature "gamma": 01, then 02 and 03 both depending on 01. */
function gammaTarget(): string {
  const path = gitTarget();
  mkdirSync(join(path, G), { recursive: true });
  const write = (name: string, header: string) =>
    writeFileSync(join(path, G, name), `# ${name}\n\nStatus: ready-for-agent\n${header}\n\n## Acceptance\n\n- it works\n`);
  write("01-one.md", "Independent.");
  write("02-two.md", "Depends on 01.");
  write("03-three.md", "Depends on 01.");
  execFileSync("git", ["add", "-A"], { cwd: path });
  execFileSync("git", ["commit", "-qm", "gamma"], { cwd: path });
  return path;
}

function setup({ byIssue = {}, now }: { byIssue?: Record<string, string>; now?: () => number } = {}) {
  delete process.env.FAKE_ISSUE;
  delete process.env.FAKE_STATE;
  Object.assign(process.env, { FAKE_ACT: "complete", FAKE_ACT_RESUME: "complete", FAKE_ACT_BY_ISSUE: JSON.stringify(byIssue) });
  const path = gammaTarget();
  const target = { name: "fixture", path };
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-drain-")));
  const bus = new EventBus();
  const runner = new Runner({ trace, bus, executor: localExecutor([process.execPath, join(FIX, "fake-agent.mjs")]), today: () => "2026-10-12" });
  const drainer = new Drainer({ runner, bus, ...(now ? { now } : {}) });
  const drain = (o: Partial<DrainOptions> = {}) => {
    const s = drainer.start(target, opts({ feature: "gamma", ...o }));
    assert.ok(s.ok, s.ok ? "" : s.reasons.join("; "));
    return s;
  };
  const status = (n: string) => /^Status: (.+)$/m.exec(readFileSync(join(path, G, n), "utf8"))?.[1];
  return { path, target, trace, bus, runner, drainer, drain, status };
}

test("drain step: a dollar limit counts only dollars, a premium-request limit only premium requests", () => {
  const copilot = (issue: string, n: number): DrainedRun => ({ issue, runId: `r-${issue}`, status: "done", usage: { amount: n, unit: "premium-requests" } });
  assert.equal(step({ maxCostUsd: 0.25 }, [copilot("a/01", 5)]).do, "run", "premium requests are not dollars");
  assert.equal(step({ maxPremiumRequests: 2 }, [ran("a/01", "done", 9)]).do, "run", "dollars are not premium requests");
  const stop = step({ maxPremiumRequests: 2 }, [copilot("a/01", 1), copilot("a/02", 1)]);
  assert.deepEqual(stop, { do: "stop", reason: "reached the limit of 2 premium requests" });
});

test("drains a feature in pick order until nothing is left, re-reading the backlog after each issue", async () => {
  const { drain, status, drainer } = setup();
  const view = await drain().finished;
  assert.deepEqual(view.runs.map((r) => [r.issue.split("/").pop(), r.status]), [["01-one.md", "done"], ["02-two.md", "done"], ["03-three.md", "done"]]);
  assert.equal(view.state, "stopped");
  assert.equal(view.stopReason, "nothing left to run");
  assert.equal(view.remaining, 0);
  assert.equal(view.usage.length, 1);
  assert.equal(view.usage[0]!.unit, "usd");
  assert.ok(Math.abs(view.usage[0]!.amount - 0.3) < 1e-9);
  assert.deepEqual(["01-one.md", "02-two.md", "03-three.md"].map(status), ["done (2026-10-07)", "done (2026-10-07)", "done (2026-10-07)"]);
  assert.ok(!drainer.isActive("fixture"));
  // Other features were left alone.
  assert.equal(drainer.view("fixture")!.runs.every((r) => r.issue.startsWith(G)), true);
});

test("an escalation stops the drain when asked, and is passed over when not", async () => {
  const esc = { [`${G}/02-two.md`]: "escalate" };
  const stopped = await setup({ byIssue: esc }).drain().finished;
  assert.deepEqual(stopped.runs.map((r) => r.status), ["done", "escalated"]);
  assert.equal(stopped.stopReason, `${G}/02-two.md escalated`);
  assert.equal(stopped.remaining, 1, "03 still ready");

  const went = await setup({ byIssue: esc }).drain({ stopOnEscalation: false }).finished;
  assert.deepEqual(went.runs.map((r) => r.status), ["done", "escalated", "done"]);
  assert.equal(went.stopReason, "nothing left to run");
});

test("a run that fails verification twice (factory escalation) stops it too", async () => {
  const { drain } = setup({ byIssue: { [`${G}/01-one.md`]: "claim-only" } });
  process.env.FAKE_ACT_RESUME = "claim-only";
  const view = await drain({ stopOnEscalation: true }).finished;
  assert.deepEqual(view.runs.map((r) => r.status), ["escalated"]);
});

test("each limit stops it", async () => {
  assert.equal((await setup().drain({ maxIssues: 2 }).finished).runs.length, 2);
  // The fake reports $0.10 a run.
  const cost = await setup().drain({ maxCostUsd: 0.15 }).finished;
  assert.equal(cost.runs.length, 2);
  assert.equal(cost.stopReason, "reached the cost limit of $0.15");
  // A clock that jumps 6 minutes on every look: the second look is past a 10-minute limit.
  let t = 0;
  const timed = await setup({ now: () => (t += 6 * 60_000) }).drain({ maxMinutes: 10 }).finished;
  assert.equal(timed.runs.length, 1);
  assert.equal(timed.stopReason, "reached the time limit of 10 min");
});

test("pause lets the current run finish, then stops", async () => {
  const { drain, drainer } = setup();
  const started = drain();
  assert.ok(drainer.pause("fixture"));
  assert.equal(drainer.view("fixture")!.state, "pausing");
  const view = await started.finished;
  assert.deepEqual(view.runs.map((r) => r.status), ["done"]);
  assert.equal(view.stopReason, "paused");
  assert.ok(!drainer.pause("fixture"), "nothing to pause once stopped");
});

test("a preflight refusal stops the drain with the reason", async () => {
  const { drain, path } = setup();
  writeFileSync(join(path, "mine.txt"), "uncommitted\n");
  const view = await drain().finished;
  assert.deepEqual(view.runs.map((r) => r.status), ["failed"]);
  assert.match(view.stopReason!, /was not started: the working tree has 1 uncommitted file/);
});

// ---- the API ----

test("API: start a drain on a feature, see it on the target, refuse a second one and single runs meanwhile, pause it", async () => {
  const { path, drainer, runner, trace, bus } = setup();
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: "/unused", targets: [{ name: "fixture", path }] }, { bus, runner, drainer, trace });
  const post = (url: string, body: unknown = {}) =>
    app.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  assert.equal((await post("/api/targets/fixture/drain", { maxIssues: -1 })).status, 400);
  assert.equal((await post("/api/targets/fixture/drain", { feature: "nope" })).status, 404);

  const res = await post("/api/targets/fixture/drain", { feature: "gamma", maxIssues: 2 });
  assert.equal(res.status, 201);
  const { drain } = (await res.json()) as any;
  assert.deepEqual(drain.options, { feature: "gamma", maxIssues: 2, maxCostUsd: null, maxPremiumRequests: null, maxMinutes: null, stopOnEscalation: true });

  assert.equal((await post("/api/targets/fixture/drain", { feature: "gamma" })).status, 409);
  const single = await post("/api/targets/fixture/runs", { issue: ".scratch/beta/issues/01-first.md" });
  assert.equal(single.status, 409);

  const targets = (await (await app.request("/api/targets")).json()) as any[];
  assert.equal(targets[0].drain.options.feature, "gamma");

  assert.equal((await post("/api/targets/fixture/drain/pause")).status, 200);
  for (let i = 0; i < 200 && drainer.isActive("fixture"); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(drainer.view("fixture")!.stopReason, "paused");
  assert.equal((await post("/api/targets/fixture/drain/pause")).status, 409);
});
