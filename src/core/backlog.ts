import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { TargetContract } from "./contract.ts";
import { expandGlob, type GlobMatch } from "./glob.ts";

export type Issue = {
  /** Relative to the target root. */
  path: string;
  /** What the backlog glob's directory wildcards matched, joined by `/`. */
  feature: string;
  /** Leading digits of the file name; dependencies refer to it. */
  number: number | null;
  title: string;
  /** null when the file has no status line. */
  status: string | null;
  statusDate: string | null;
  dependsOn: number[];
  independent: boolean;
  hasAcceptance: boolean;
};

export type Tone = "ready" | "stop" | "human" | "done" | "idle";

export type Pick =
  | { state: "pickable" }
  | { state: "blocked"; waitingOn: number[]; missing: number[] }
  | { state: "not-pickable" };

export type PlannedIssue = Issue & {
  pick: Pick;
  tone: Tone;
  /**
   * When a done issue was finished: the end of its last done run (an ISO timestamp), else the day in
   * its status line (`YYYY-MM-DD`, day grain). null for issues that are not done or carry no date.
   */
  finishedAt: string | null;
};

export type Lane = { status: string | null; issues: PlannedIssue[] };

export type BacklogPlan = {
  issues: PlannedIssue[];
  /** Paths of pickable issues, first = next to run. */
  pickOrder: string[];
  /** Non-empty lanes in the contract's order; issues without a status line last. */
  lanes: Lane[];
  /** Paths of issues whose status means "the owner's turn", by feature then number. */
  yourQueue: string[];
  /** Paths of escalated issues (waiting on an answer), by feature then number. */
  inbox: string[];
};

export type BacklogResult = { ok: true; issues: Issue[] } | { ok: false; errors: string[] };

/**
 * Parse one issue file. Status, dependencies and "independent" are read from the header only
 * (before the first `## ` heading), so a quoted "Status:" or "Depends on" in Comments never counts.
 */
export function parseIssue(match: GlobMatch, text: string, contract: TargetContract): Issue {
  const firstSection = text.search(/^## /m);
  const header = firstSection === -1 ? text : text.slice(0, firstSection);

  const status = contract.status.pattern.exec(header);
  const deps = contract.dependsOn.exec(header);
  const num = /^(\d+)/.exec(basename(match.path));

  return {
    path: match.path,
    feature: match.dirCaptures.join("/"),
    number: num ? Number(num[1]) : null,
    title: cleanTitle(/^# (.+)$/m.exec(text)?.[1]?.trim() ?? basename(match.path), num ? Number(num[1]) : null),
    status: status?.[1] ?? null,
    statusDate: status?.[2] ?? null,
    dependsOn: deps ? [...deps[1]!.matchAll(/\d+/g)].map((m) => Number(m[0])) : [],
    independent: contract.independent.test(header),
    hasAcceptance: text.split("\n").some((line) => line.trim() === contract.acceptance),
  };
}

/** Read every issue the contract's backlog glob matches. Matching nothing is an error, never an empty board. */
export function readBacklog(root: string, contract: TargetContract): BacklogResult {
  const matches = expandGlob(root, contract.backlog);
  if (matches.length === 0) {
    return { ok: false, errors: [`backlog pattern "${contract.backlog}" matched no files in ${root}`] };
  }
  const issues = matches.map((m) => parseIssue(m, readFileSync(join(root, m.path), "utf8"), contract));
  if (issues.every((i) => i.status === null)) {
    return {
      ok: false,
      errors: [`none of the ${issues.length} backlog files has a line matching status.pattern ${contract.status.pattern}`],
    };
  }
  return { ok: true, issues };
}

/**
 * Decide what can run and in which order. Pure.
 * `finishedByPath`: when each issue's last done run ended, from the run history.
 */
export function planBacklog(issues: Issue[], contract: TargetContract, finishedByPath: Record<string, string> = {}): BacklogPlan {
  const { status: s } = contract;
  const byFeature = new Map<string, Issue[]>();
  for (const i of issues) byFeature.set(i.feature, [...(byFeature.get(i.feature) ?? []), i]);

  const pickOf = (i: Issue): Pick => {
    if (i.status === null || !s.pickable.includes(i.status)) return { state: "not-pickable" };
    const siblings = byFeature.get(i.feature) ?? [];
    const waitingOn: number[] = [];
    const missing: number[] = [];
    for (const n of i.dependsOn) {
      const deps = siblings.filter((x) => x.number === n && x !== i);
      if (deps.length === 0) missing.push(n);
      else if (!deps.every((d) => d.status === s.done)) waitingOn.push(n);
    }
    return waitingOn.length + missing.length === 0 ? { state: "pickable" } : { state: "blocked", waitingOn, missing };
  };

  const toneOf = (i: Issue): Tone => {
    if (i.status === null) return "idle";
    if (s.pickable.includes(i.status)) return "ready";
    if (s.escalated.includes(i.status)) return "stop";
    if (s.human.includes(i.status)) return "human";
    if (i.status === s.done) return "done";
    return "idle";
  };

  const planned = issues.map((i): PlannedIssue => {
    const pick = pickOf(i);
    // A blocked issue is not "ready" yet: its lamp stays idle and the card says why.
    const finishedAt = i.status === s.done ? (finishedByPath[i.path] ?? i.statusDate) : null;
    return { ...i, pick, tone: pick.state === "blocked" ? "idle" : toneOf(i), finishedAt };
  });

  const pickOrder = planned
    .filter((i) => i.pick.state === "pickable")
    .sort(
      (a, b) =>
        Number(b.independent) - Number(a.independent) ||
        (a.number ?? Infinity) - (b.number ?? Infinity) ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    )
    .map((i) => i.path);

  const order = unique([
    ...s.pickable,
    ...s.escalated,
    ...s.human,
    ...s.neverPick,
    s.done,
    ...planned.map((i) => i.status).filter((x): x is string => x !== null),
  ]);
  const lanes: Lane[] = [...order, null]
    .map((status) => ({ status, issues: planned.filter((i) => i.status === status) }))
    .filter((l) => l.issues.length > 0);

  const byFeatureThenNumber = (a: PlannedIssue, b: PlannedIssue) =>
    (a.feature < b.feature ? -1 : a.feature > b.feature ? 1 : 0) ||
    (a.number ?? Infinity) - (b.number ?? Infinity) ||
    (a.path < b.path ? -1 : 1);
  const withStatusIn = (set: string[]) =>
    planned.filter((i) => i.status !== null && set.includes(i.status)).sort(byFeatureThenNumber).map((i) => i.path);

  return { issues: planned, pickOrder, lanes, yourQueue: withStatusIn(s.human), inbox: withStatusIn(s.escalated) };
}

/** "04 — Render parity" in file 04-… → "Render parity"; the number is shown separately. */
function cleanTitle(title: string, number: number | null): string {
  const m = /^(\d+)\s*[—–:.-]\s*(.+)$/.exec(title);
  return m && number !== null && Number(m[1]) === number ? m[2]! : title;
}

function unique<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}
