import type { ChatMessageView, ChatView, CreatedView, InboxItem, IntakeDraft, IntakeInfo, IssueDetail, PushView, RunEvents, RunView, SkillInstalled, SkillLookup, SkillsView, TargetView } from "../../src/server/app.ts";
import type { BacklogPlan } from "../../src/core/backlog.ts";
import type { BootstrapPage } from "../../src/server/app.ts";
import type { BootstrapStep, BootstrapView } from "../../src/driver/bootstrap.ts";

export type { BootstrapPage, BootstrapStep, BootstrapView };
export type { ChatMessageView, ChatView, CreatedView, InboxItem, IntakeDraft, IntakeInfo, IssueDetail, PushView, RunEvents, RunView, TargetView, BacklogPlan };
export type { SkillInstalled, SkillLookup, SkillsView };
export type { Candidate, SkillView } from "../../src/driver/skills.ts";
export type { Phase, Run, RunSummary, StoredEvent, StoredGate } from "../../src/driver/trace.ts";
export type { DrainView } from "../../src/driver/drain.ts";
export type { AppLogLine, AppLogs, AppView } from "../../src/driver/app-runner.ts";
export type { AppPage } from "../../src/server/app.ts";
export { appStateLabel, appTone, type AppState } from "../../src/core/app-run.ts";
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

/** Send JSON with `method`; same error handling as `load`. */
async function send<T>(method: string, url: string, body: unknown): Promise<Load<T>> {
  let res: Response;
  try {
    res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { state: "error", errors: ["The factory server is not reachable. Start it with npm run dev."] };
  }
  const data = (await res.json().catch(() => null)) as unknown;
  if (res.ok) return { state: "ready", data: data as T };
  const errors = (data as { errors?: string[] } | null)?.errors;
  return { state: "error", errors: errors?.length ? errors : [`${url} answered ${res.status}`] };
}

export const post = <T,>(url: string, body: unknown) => send<T>("POST", url, body);
export const put = <T,>(url: string, body: unknown) => send<T>("PUT", url, body);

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

/* ---- Done lane: finished work, newest first ---- */

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** True when `finishedAt` is a real timestamp, not just the day from the status line. */
export const hasFinishTime = (i: { finishedAt: string | null }) => i.finishedAt !== null && !DAY_ONLY.test(i.finishedAt);

/** The local calendar day a done issue was finished on (`YYYY-MM-DD`), or null when undated. */
export function finishedDay(i: { finishedAt: string | null }): string | null {
  if (i.finishedAt === null) return null;
  if (DAY_ONLY.test(i.finishedAt)) return i.finishedAt;
  const d = new Date(i.finishedAt);
  return Number.isNaN(d.getTime()) ? null : dayKey(d);
}

/** Sort key for finish order. A day-only date counts as that day's local noon; undated is null. */
export function finishedMs(i: { finishedAt: string | null }): number | null {
  const day = finishedDay(i);
  if (day === null) return null;
  if (!hasFinishTime(i)) {
    const [y, m, d] = day.split("-").map(Number);
    return new Date(y!, m! - 1, d!, 12).getTime();
  }
  return new Date(i.finishedAt!).getTime();
}

/** Newest first; undated last. Ties keep a stable feature/number order. */
export function byNewestFinished(a: PlannedIssue, b: PlannedIssue): number {
  const x = finishedMs(a);
  const y = finishedMs(b);
  if (x !== y) return x === null ? 1 : y === null ? -1 : y - x;
  return a.feature.localeCompare(b.feature) || (b.number ?? 0) - (a.number ?? 0) || a.path.localeCompare(b.path);
}

export type FinishedGroup = {
  key: string;
  /** "Today", "Yesterday", or a short date. */
  label: string;
  issues: PlannedIssue[];
  /** Older than the recent window: the board folds it away until asked. */
  folded: boolean;
};

/**
 * Done issues as day groups, newest first: one group per day for the last `recentDays` days, then a
 * single folded "Earlier" group (which also holds undated issues).
 */
export function groupFinished(issues: PlannedIssue[], now: Date, recentDays = 7): FinishedGroup[] {
  const sorted = [...issues].sort(byNewestFinished);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const keyAt = (back: number) => dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - back));
  const recent = new Map<string, PlannedIssue[]>(Array.from({ length: recentDays }, (_, n) => [keyAt(n), []]));
  const earlier: PlannedIssue[] = [];
  for (const i of sorted) {
    const day = finishedDay(i);
    const bucket = day === null ? undefined : recent.get(day);
    (bucket ?? earlier).push(i);
  }
  const labelOf = (key: string, n: number) => {
    if (n === 0) return "Today";
    if (n === 1) return "Yesterday";
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y!, m! - 1, d!).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  };
  const groups: FinishedGroup[] = [...recent.entries()]
    .map(([key, list], n) => ({ key, label: labelOf(key, n), issues: list, folded: false }))
    .filter((g) => g.issues.length > 0);
  if (earlier.length > 0) groups.push({ key: "earlier", label: "Earlier", issues: earlier, folded: true });
  return groups;
}

/** "Finished 14:12" for a timestamp, nothing for a day-only date (the day heading already says it). */
export function fmtFinishedTime(i: { finishedAt: string | null }): string | null {
  return hasFinishTime(i) ? new Date(i.finishedAt!).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : null;
}

/** Finished within the last `hours`: the board marks these so fresh results stand out. */
export function justFinished(i: { finishedAt: string | null }, now: Date, hours = 24): boolean {
  if (!hasFinishTime(i)) return false;
  const age = now.getTime() - finishedMs(i)!;
  return age >= 0 && age < hours * 3_600_000;
}

/** "just now", "12 min ago", "3 h ago". For anything under a day old. */
export function fmtAgo(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  return `${Math.floor(min / 60)} h ago`;
}

/** Date plus time for a finished issue ("16 Nov, 14:12"); just the date when only the day is known. */
export function fmtFinishedFull(i: { finishedAt: string | null }): string | null {
  const day = finishedDay(i);
  if (day === null) return null;
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y!, m! - 1, d!).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const time = fmtFinishedTime(i);
  return time ? `${date}, ${time}` : date;
}
