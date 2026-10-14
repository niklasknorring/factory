import type { BacklogPlan } from "./backlog.ts";
import { usageTotals, type Usage } from "./usage.ts";

/**
 * Draining runs pickable issues one after another, in pick order, until something says stop.
 * Pure: the drainer feeds it the fresh plan and what happened so far, it names the next step.
 */

export type DrainOptions = {
  /** Only issues in this feature folder (an epic); null drains the whole backlog. */
  feature: string | null;
  maxIssues: number | null;
  /** Counts only runs whose agent reports dollars (Claude Code). */
  maxCostUsd: number | null;
  /** Counts only runs whose agent reports premium requests (Copilot CLI). */
  maxPremiumRequests: number | null;
  maxMinutes: number | null;
  /** Stop when a run ends escalated. Anything else that isn't done always stops. */
  stopOnEscalation: boolean;
};

export type DrainedRun = { issue: string; runId: string; status: string; usage: Usage | null };

export type DrainSoFar = {
  runs: DrainedRun[];
  /** Epoch ms. */
  startedAt: number;
  pauseRequested: boolean;
};

export type DrainStep = { do: "run"; issue: string } | { do: "stop"; reason: string };

/** What the drain used so far, one total per unit: dollars and premium requests are never added. */
export const drainUsage = (runs: DrainedRun[]): Usage[] => usageTotals(runs.map((r) => r.usage));

const spent = (runs: DrainedRun[], unit: Usage["unit"]) => drainUsage(runs).find((u) => u.unit === unit)?.amount ?? 0;

export function nextDrainStep(plan: Pick<BacklogPlan, "issues" | "pickOrder">, o: DrainOptions, s: DrainSoFar, now: number): DrainStep {
  const last = s.runs.at(-1);
  if (last && last.status !== "done") {
    if (last.status !== "escalated") return { do: "stop", reason: `${last.issue} ended ${last.status}` };
    if (o.stopOnEscalation) return { do: "stop", reason: `${last.issue} escalated` };
  }
  if (s.pauseRequested) return { do: "stop", reason: "paused" };
  if (o.maxIssues !== null && s.runs.length >= o.maxIssues) return { do: "stop", reason: `reached the limit of ${o.maxIssues} issues` };
  if (o.maxCostUsd !== null && spent(s.runs, "usd") >= o.maxCostUsd) return { do: "stop", reason: `reached the cost limit of $${o.maxCostUsd}` };
  if (o.maxPremiumRequests !== null && spent(s.runs, "premium-requests") >= o.maxPremiumRequests) {
    return { do: "stop", reason: `reached the limit of ${o.maxPremiumRequests} premium requests` };
  }
  if (o.maxMinutes !== null && now - s.startedAt >= o.maxMinutes * 60_000) {
    return { do: "stop", reason: `reached the time limit of ${o.maxMinutes} min` };
  }

  // An issue already run in this drain is never picked again: if it is still pickable, its run didn't finish it.
  const attempted = new Set(s.runs.map((r) => r.issue));
  const byPath = new Map(plan.issues.map((i) => [i.path, i]));
  const next = plan.pickOrder.find((p) => !attempted.has(p) && (o.feature === null || byPath.get(p)?.feature === o.feature));
  if (next) return { do: "run", issue: next };
  const left = drainRemaining(plan, o.feature);
  return { do: "stop", reason: left ? `nothing left that can run (${left} ready but blocked)` : "nothing left to run" };
}

/** Issues in scope that are ready, whether they can run now or wait on a dependency. */
export function drainRemaining(plan: Pick<BacklogPlan, "issues">, feature: string | null): number {
  return plan.issues.filter((i) => i.pick.state !== "not-pickable" && (feature === null || i.feature === feature)).length;
}
