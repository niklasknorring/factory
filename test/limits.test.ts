import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeLimits, parseStreamLine } from "../src/agents/claude.ts";
import { copilotQuota } from "../src/agents/copilot.ts";
import { fmtPct, fmtSpan, litCells, windowView, type LimitWindow } from "../src/core/limits.ts";
import { LimitsBoard } from "../src/driver/limits.ts";
import { TraceStore } from "../src/driver/trace.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-10-15T10:00:00Z");

// Recorded from a factory run (claude 2.1.29x, subscription login).
const RATE_LIMIT_LINE = JSON.stringify({
  type: "rate_limit_event",
  rate_limit_info: {
    status: "allowed_warning",
    resetsAt: 1791529200,
    rateLimitType: "seven_day",
    utilization: 0.95,
    isUsingOverage: false,
    surpassedThreshold: 0.75,
    overageStatus: "rejected",
    overageDisabledReason: "out_of_credits",
    unifiedWindows: { five_hour: { utilization: 0.88, resetsAt: 1791456000 }, seven_day: { utilization: 0.95, resetsAt: 1791529200 } },
  },
  session_id: "s",
});

// Recorded from `gh api /copilot_internal/user` (trimmed), 2026-10-15.
const COPILOT_USER = JSON.stringify({
  copilot_plan: "individual",
  quota_reset_date_utc: "2026-11-01T00:00:00.000Z",
  quota_snapshots: {
    chat: { unlimited: true, percent_remaining: 100 },
    premium_interactions: {
      entitlement: 1500,
      quota_remaining: 1210.6,
      percent_remaining: 80.7,
      unlimited: false,
      overage_permitted: true,
      overage_count: 0,
    },
  },
});

const win = (over: Partial<LimitWindow>): LimitWindow => ({
  id: "five_hour",
  label: "Session (5 h)",
  used: 0.3,
  resetsAt: new Date(NOW + 2.5 * HOUR).toISOString(),
  lengthMs: 5 * HOUR,
  ...over,
});

test("a rate_limit_event becomes a limits event with both windows, as /usage shows them", () => {
  const [ev] = parseStreamLine(RATE_LIMIT_LINE);
  assert.ok(ev?.kind === "limits");
  assert.deepEqual(
    ev.reading.windows.map((w) => [w.id, w.label, w.used, w.resetsAt, w.status]),
    [
      ["five_hour", "Session (5 h)", 0.88, "2026-10-08T10:40:00.000Z", undefined],
      ["seven_day", "Week (7 d)", 0.95, "2026-10-09T07:00:00.000Z", "allowed_warning"],
    ],
  );
  assert.deepEqual(ev.reading.facts, [{ label: "Extra usage", value: "rejected, out of credits" }]);
});

test("a rate_limit_event without windows (API-key login) stays an other event", () => {
  assert.deepEqual(parseStreamLine(`{"type":"rate_limit_event","rate_limit_info":{}}`), [{ kind: "other", type: "rate_limit_event" }]);
  assert.equal(claudeLimits(null), null);
});

test("an older event with only the top-level window still reads", () => {
  const r = claudeLimits({ status: "allowed", rateLimitType: "five_hour", utilization: 0.4, resetsAt: 1791886200 });
  assert.deepEqual(r?.windows.map((w) => [w.id, w.used, w.status]), [["five_hour", 0.4, "allowed"]]);
});

test("Copilot's quota reads as one monthly window with counts", () => {
  const r = copilotQuota(COPILOT_USER);
  assert.ok(r);
  const [w] = r.windows;
  assert.equal(w?.label, "Premium requests (month)");
  assert.equal(Math.round(w!.used * 1000), 193);
  assert.deepEqual(w?.count, { used: 289.4, total: 1500, unit: "premium requests" });
  assert.equal(w?.lengthMs, 31 * 24 * HOUR, "October has 31 days");
  assert.deepEqual(r.facts, [
    { label: "Plan", value: "individual" },
    { label: "Overage", value: "allowed" },
  ]);
});

test("unlimited or unreadable Copilot answers", () => {
  const unlimited = copilotQuota(JSON.stringify({ quota_snapshots: { premium_interactions: { unlimited: true } } }));
  assert.deepEqual(unlimited, { windows: [], facts: [{ label: "Premium requests", value: "unlimited" }] });
  assert.equal(copilotQuota("not json"), null);
  assert.equal(copilotQuota("{}"), null);
});

test("pace: half the window gone with 30 % used is within pace", () => {
  const v = windowView(win({ used: 0.3 }), NOW);
  assert.equal(v.elapsed, 0.5);
  assert.equal(v.projected, 0.6);
  assert.deepEqual([v.tone, v.verdict], ["ready", "Within pace"]);
});

test("pace: using faster than the clock is ahead of pace", () => {
  const v = windowView(win({ used: 0.7 }), NOW);
  assert.equal(v.projected, 1.4);
  assert.deepEqual([v.tone, v.verdict], ["running", "Ahead of pace"]);
});

test("early in a window there is no projection; the provider's warning still counts", () => {
  const early = win({ used: 0.05, resetsAt: new Date(NOW + 4.9 * HOUR).toISOString() });
  assert.equal(windowView(early, NOW).projected, null);
  assert.equal(windowView(early, NOW).verdict, "Plenty left");
  assert.equal(windowView({ ...early, status: "allowed_warning" }, NOW).tone, "running");
});

test("full, rejected and already reset windows", () => {
  assert.deepEqual(pick(windowView(win({ used: 1 }), NOW)), ["stop", "Limit reached"]);
  assert.deepEqual(pick(windowView(win({ used: 0.2, status: "rejected" }), NOW)), ["stop", "Limit reached"]);
  assert.deepEqual(pick(windowView(win({ resetsAt: new Date(NOW - 1000).toISOString() }), NOW)), ["idle", "Window has reset since this reading"]);
});

test("formatting helpers", () => {
  assert.equal(fmtSpan(2 * HOUR + 14 * 60_000), "2 h 14 m");
  assert.equal(fmtSpan(53 * HOUR), "2 d 5 h");
  assert.equal(fmtSpan(45_000), "45 s");
  assert.equal(fmtPct(0.035), "3.5%");
  assert.equal(fmtPct(0.82), "82%");
  assert.equal(fmtPct(0), "0%");
  assert.equal(litCells(0.26, 20), 5);
  assert.equal(litCells(1.3, 20), 20);
});

test("the board keeps the newest stream reading and seeds from raw run logs", () => {
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-limits-")));
  trace.createRun({ id: "r1", target: "t", issue: "i", loop: "issue", prompt: "p", sessionId: "s", agent: "claude" });
  trace.appendRaw("r1", `{"type":"system","subtype":"init"}`);
  trace.appendRaw("r1", RATE_LIMIT_LINE);
  trace.finishRun("r1", { status: "done", usage: { amount: 1.5, unit: "usd" } });

  const board = new LimitsBoard({ trace, run: async () => "{}" });
  board.seed();
  return board.view().then((views) => {
    const claude = views.find((v) => v.agent === "claude")!;
    assert.equal(claude.reading?.windows[0]?.used, 0.88);
    assert.ok(claude.at);
    // An older note doesn't replace it; a newer one does.
    board.note("claude", { windows: [win({ used: 0.1 })], facts: [] }, "2000-01-01T00:00:00Z");
    board.note("claude", { windows: [win({ used: 0.5 })], facts: [] }, "2999-01-01T00:00:00Z");
    return board.view().then((again) => {
      assert.equal(again.find((v) => v.agent === "claude")!.reading?.windows[0]?.used, 0.5);
    });
  });
});

test("the board reports what factory runs used inside each window", async () => {
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-limits-")));
  trace.createRun({ id: "r1", target: "t", issue: "i", loop: "issue", prompt: "p", sessionId: "s", agent: "claude" });
  trace.finishRun("r1", { status: "done", usage: { amount: 1.25, unit: "usd" } });
  trace.createRun({ id: "r2", target: "t", issue: "i", loop: "issue", prompt: "p", sessionId: "s2", agent: "copilot" });
  trace.finishRun("r2", { status: "done", usage: { amount: 3, unit: "premium-requests" } });

  const board = new LimitsBoard({ trace, run: async () => COPILOT_USER });
  board.note("claude", { windows: [win({ resetsAt: new Date(Date.now() + HOUR).toISOString() })], facts: [] });
  const views = await board.view();
  assert.deepEqual(views.find((v) => v.agent === "claude")!.spend, [{ windowId: "five_hour", usage: { amount: 1.25, unit: "usd" }, runs: 1 }]);
  assert.deepEqual(views.find((v) => v.agent === "copilot")!.spend, [
    { windowId: "premium_interactions", usage: { amount: 3, unit: "premium-requests" }, runs: 1 },
  ]);
});

test("command agents: cached for a minute, and a missing program says so", async () => {
  let calls = 0;
  const board = new LimitsBoard({ run: async () => (calls++, COPILOT_USER) });
  await board.view();
  await board.view();
  assert.equal(calls, 1);

  const missing = new LimitsBoard({ run: async () => Promise.reject(Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" })) });
  const copilot = (await missing.view()).find((v) => v.agent === "copilot")!;
  assert.equal(copilot.reading, null);
  assert.match(copilot.error ?? "", /gh is not installed/);
});

const pick = (v: { tone: string; verdict: string }) => [v.tone, v.verdict];
