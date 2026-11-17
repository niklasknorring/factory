import type { ChatMessageView, ChatView, CreatedView, InboxItem, IntakeDraft, IntakeInfo, IssueDetail, PushView, RunEvents, RunView, TargetView } from "../../src/server/app.ts";
import type { BacklogPlan } from "../../src/core/backlog.ts";

export type { ChatMessageView, ChatView, CreatedView, InboxItem, IntakeDraft, IntakeInfo, IssueDetail, PushView, RunEvents, RunView, TargetView, BacklogPlan };
export type { Phase, Run, RunSummary, StoredEvent, StoredGate } from "../../src/driver/trace.ts";
export type { DrainView } from "../../src/driver/drain.ts";
export type { AgentOptions } from "../../src/core/contract.ts";
import type { Run } from "../../src/driver/trace.ts";
import type { Tone } from "../../src/core/backlog.ts";
export type { AgentEvent } from "../../src/agents/events.ts";
export { fmtUsage, resultUsage, type Usage } from "../../src/core/usage.ts";
export type { AgentLimitsView, WindowSpend } from "../../src/driver/limits.ts";
export { fmtClock, fmtPct, fmtSpan, litCells, windowView, type LimitWindow } from "../../src/core/limits.ts";
export { agentLabel, agentNames, agentProfileOptions, agentUsageUnit } from "../../src/agents/registry.ts";
export type { PlannedIssue, Lane, Tone } from "../../src/core/backlog.ts";
import type { PlannedIssue } from "../../src/core/backlog.ts";

export type Load<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "error"; errors: string[] };

/** Fetch JSON; a non-2xx answer with `{ errors }` becomes those errors. */
export async function load<T>(url: string): Promise<Load<T>> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    return { state: "error", errors: ["The factory server is not reachable. Start it with npm run dev."] };
  }
  const body = (await res.json().catch(() => null)) as unknown;
  if (res.ok) return { state: "ready", data: body as T };
  const errors = (body as { errors?: string[] } | null)?.errors;
  return { state: "error", errors: errors?.length ? errors : [`${url} answered ${res.status}`] };
}

/** POST JSON; same error handling as `load`. */
export async function post<T>(url: string, body: unknown): Promise<Load<T>> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { state: "error", errors: ["The factory server is not reachable. Start it with npm run dev."] };
  }
  const data = (await res.json().catch(() => null)) as unknown;
  if (res.ok) return { state: "ready", data: data as T };
  const errors = (data as { errors?: string[] } | null)?.errors;
  return { state: "error", errors: errors?.length ? errors : [`${url} answered ${res.status}`] };
}

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}


/** "ready-for-agent" → "Ready for agent". */
export function statusLabel(status: string | null): string {
  if (status === null) return "No status line";
  const words = status.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const pad = (n: number) => String(n).padStart(2, "0");

export const fmtNumber = (i: { number: number | null }) => (i.number === null ? "—" : pad(i.number));
export const fmtList = (ns: number[]) => ns.map(pad).join(", ");

/**
 * The issues that will run, in order, leaving out the one a run is working on now: it is still
 * "ready" on disk until the run marks it done, but it isn't next.
 */
export function waitingOrder(plan: Pick<BacklogPlan, "pickOrder">, runningIssue: string | null | undefined): string[] {
  return plan.pickOrder.filter((p) => p !== runningIssue);
}

/** One plain sentence on whether an issue can run, and if not, why. */
export function pickSentence(i: PlannedIssue, runsNext: boolean): string {
  const p = i.pick;
  if (p.state === "pickable") return runsNext ? "Runs next." : "Ready to run.";
  if (p.state === "blocked") {
    const parts = [];
    if (p.waitingOn.length) parts.push(`waiting for ${fmtList(p.waitingOn)} to be done`);
    if (p.missing.length) parts.push(`depends on ${fmtList(p.missing)}, which doesn't exist`);
    return `Blocked: ${parts.join("; ")}.`;
  }
  return i.status === null ? "Won't run: the file has no status line." : `Won't run while it is ${statusLabel(i.status).toLowerCase()}.`;
}

/** How a run's status reads and which lamp it gets; one place for the run page and the history. */
export function runStatusView(status: Run["status"]): { tone: Tone | "running"; label: string; long: string } {
  switch (status) {
    case "running":
      return { tone: "running", label: "Running", long: "Running" };
    case "done":
      return { tone: "ready", label: "Done", long: "Done, every check passed" };
    case "escalated":
      return { tone: "human", label: "Escalated", long: "Escalated, waiting on you" };
    case "aborted":
      return { tone: "stop", label: "Stopped", long: "Stopped" };
    case "timed-out":
      return { tone: "stop", label: "Timed out", long: "Timed out" };
    default:
      return { tone: "stop", label: "Failed", long: "Failed" };
  }
}
