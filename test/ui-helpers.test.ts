import { test } from "node:test";
import assert from "node:assert/strict";
import { waitingOrder } from "../ui/src/api.ts";

test("waitingOrder: the issue a run is working on is not next", () => {
  const plan = { pickOrder: ["a/01.md", "a/02.md", "b/01.md"] };
  assert.deepEqual(waitingOrder(plan, null), plan.pickOrder);
  assert.deepEqual(waitingOrder(plan, "a/01.md"), ["a/02.md", "b/01.md"]);
  assert.deepEqual(waitingOrder(plan, "c/09.md"), plan.pickOrder, "a run on an issue not in the order changes nothing");
});

import { byNewestFinished, finishedDay, fmtAgo, groupFinished, hasFinishTime, justFinished } from "../ui/src/api.ts";
import type { PlannedIssue } from "../ui/src/api.ts";

const done = (path: string, finishedAt: string | null, feature = "f", number = 1): PlannedIssue =>
  ({ path, feature, number, finishedAt }) as PlannedIssue;
// Local-time constructors keep these tests independent of the machine's timezone.
const local = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const iso = (d: Date) => d.toISOString();
const NOW = local(2026, 11, 20, 15, 0);

test("finishedDay: a timestamp resolves to its local day, a day-only date stays as written", () => {
  assert.equal(finishedDay({ finishedAt: iso(local(2026, 11, 16, 23, 30)) }), "2026-11-16");
  assert.equal(finishedDay({ finishedAt: "2026-11-16" }), "2026-11-16");
  assert.equal(finishedDay({ finishedAt: null }), null);
  assert.equal(hasFinishTime({ finishedAt: "2026-11-16" }), false);
  assert.equal(hasFinishTime({ finishedAt: iso(NOW) }), true);
});

test("byNewestFinished: newest first, a time beats a day-only date's noon, undated last", () => {
  const issues = [
    done("old", "2026-11-10"),
    done("none", null),
    done("morning", iso(local(2026, 11, 20, 9))),
    done("evening", iso(local(2026, 11, 20, 18))),
    done("dayonly", "2026-11-20"),
  ];
  assert.deepEqual(issues.sort(byNewestFinished).map((i) => i.path), ["evening", "dayonly", "morning", "old", "none"]);
});

test("groupFinished: day groups for the last week, older and undated folded into Earlier", () => {
  const issues = [
    done("today-a", iso(local(2026, 11, 20, 9))),
    done("today-b", iso(local(2026, 11, 20, 14))),
    done("yday", iso(local(2026, 11, 19, 10))),
    done("six-days", "2026-11-14"),
    done("eight-days", "2026-11-12"),
    done("undated", null),
  ];
  const groups = groupFinished(issues, NOW);
  assert.deepEqual(groups.map((g) => g.key), ["2026-11-20", "2026-11-19", "2026-11-14", "earlier"]);
  assert.deepEqual(groups.map((g) => g.label).slice(0, 2), ["Today", "Yesterday"]);
  assert.deepEqual(groups[0]!.issues.map((i) => i.path), ["today-b", "today-a"]);
  assert.deepEqual(groups[3]!.issues.map((i) => i.path), ["eight-days", "undated"]);
  assert.deepEqual(groups.map((g) => g.folded), [false, false, false, true]);
  assert.deepEqual(groupFinished([], NOW), []);
});

test("justFinished: only real timestamps inside the window count", () => {
  assert.equal(justFinished({ finishedAt: iso(local(2026, 11, 20, 13)) }, NOW), true);
  assert.equal(justFinished({ finishedAt: iso(local(2026, 11, 19, 14)) }, NOW), false, "25 h old");
  assert.equal(justFinished({ finishedAt: "2026-11-20" }, NOW), false, "day-only: no time to judge");
  assert.equal(justFinished({ finishedAt: iso(local(2026, 11, 20, 16)) }, NOW), false, "future clock skew");
});

test("fmtAgo: minutes then hours", () => {
  assert.equal(fmtAgo(20_000), "just now");
  assert.equal(fmtAgo(12 * 60_000), "12 min ago");
  assert.equal(fmtAgo(3 * 3_600_000 + 5 * 60_000), "3 h ago");
});
