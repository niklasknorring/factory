// No imports: the UI bundles this file, so it must not pull in anything that needs Node.

/**
 * What a run or a chat turn used, in the unit its agent reports. Units are never added together:
 * Claude Code reports an API-equivalent dollar figure, Copilot CLI premium requests.
 */
export type UsageUnit = "usd" | "premium-requests";
export type Usage = { amount: number; unit: UsageUnit };

export const USAGE_UNITS: UsageUnit[] = ["usd", "premium-requests"];

/** `a + b`; null when neither has usage. Different units can't be added: the later one wins. */
export function addUsage(a: Usage | null, b: Usage | null): Usage | null {
  if (!a) return b;
  if (!b) return a;
  return a.unit === b.unit ? { amount: a.amount + b.amount, unit: a.unit } : b;
}

/** One total per unit, in first-seen order. */
export function usageTotals(items: (Usage | null)[]): Usage[] {
  const totals: Usage[] = [];
  for (const u of items) {
    if (!u) continue;
    const t = totals.find((x) => x.unit === u.unit);
    if (t) t.amount += u.amount;
    else totals.push({ ...u });
  }
  return totals;
}

export function fmtUsage(u: Usage | null): string {
  if (!u) return "—";
  if (u.unit === "usd") return `$${u.amount.toFixed(2)}`;
  const n = Number.isInteger(u.amount) ? String(u.amount) : u.amount.toFixed(2);
  return `${n} premium request${u.amount === 1 ? "" : "s"}`;
}

/**
 * A stored result event's usage. Events recorded before usage had units carry `costUsd` instead.
 */
export function resultUsage(e: { usage?: Usage | null; costUsd?: number | null }): Usage | null {
  if (e.usage !== undefined) return e.usage;
  return typeof e.costUsd === "number" ? { amount: e.costUsd, unit: "usd" } : null;
}
