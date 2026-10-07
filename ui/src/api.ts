import type { TargetView } from "../../src/server/app.ts";
import type { BacklogPlan } from "../../src/core/backlog.ts";

export type { TargetView, BacklogPlan };
export type { PlannedIssue, Lane, Tone } from "../../src/core/backlog.ts";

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

/** "ready-for-agent" → "Ready for agent". */
export function statusLabel(status: string | null): string {
  if (status === null) return "No status line";
  const words = status.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
