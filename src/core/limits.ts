// No imports: the UI bundles this file, so it must not pull in anything that needs Node.

/**
 * One quota window an agent's provider enforces, e.g. Claude's 5-hour session or Copilot's monthly
 * premium requests. Adapters turn their provider's own report into these.
 */
export type LimitWindow = {
  /** The provider's own name for the window: "five_hour", "premium_interactions". */
  id: string;
  /** For people: "Session (5 h)". */
  label: string;
  /** Fraction used, 0..1; above 1 when the provider lets usage run over. */
  used: number;
  /** When the window starts over, ISO; null when the provider doesn't say. */
  resetsAt: string | null;
  /** How long the window is, for pace; null when unknown. */
  lengthMs: number | null;
  /** The provider's verdict on this window when it gives one ("allowed_warning", "rejected"). */
  status?: string;
  /** Absolute counts, when the provider reports them. */
  count?: { used: number; total: number; unit: string };
};

export type LimitsReading = {
  windows: LimitWindow[];
  /** Other facts worth a line: plan, extra usage. */
  facts: { label: string; value: string }[];
};

export type WindowTone = "ready" | "running" | "stop" | "idle";

export type WindowView = {
  /** Fraction of the window already gone, 0..1. */
  elapsed: number | null;
  /** Where usage lands at reset if it keeps the pace so far. Null early in a window, where it means little. */
  projected: number | null;
  resetsInMs: number | null;
  tone: WindowTone;
  verdict: string;
};

/** Pace is only projected once this much of the window has gone. */
const MIN_ELAPSED = 0.1;
const NEAR = 0.8;

export function windowView(w: LimitWindow, now: number): WindowView {
  const resetsInMs = w.resetsAt === null ? null : Math.max(0, Date.parse(w.resetsAt) - now);
  const elapsed = w.lengthMs && resetsInMs !== null ? clamp(1 - resetsInMs / w.lengthMs, 0, 1) : null;
  const projected = elapsed !== null && elapsed >= MIN_ELAPSED ? w.used / elapsed : null;
  const base = { elapsed, projected, resetsInMs };

  if (resetsInMs === 0) return { ...base, projected: null, tone: "idle", verdict: "Window has reset since this reading" };
  if (w.used >= 1 || w.status === "rejected") return { ...base, tone: "stop", verdict: "Limit reached" };
  if (projected !== null && projected > 1) return { ...base, tone: "running", verdict: "Ahead of pace" };
  if (w.used >= NEAR || w.status === "allowed_warning") return { ...base, tone: "running", verdict: "Near the limit" };
  return { ...base, tone: "ready", verdict: projected === null ? "Plenty left" : "Within pace" };
}

/** How many of `cells` gauge cells are lit. Over 100 % lights them all. */
export const litCells = (used: number, cells: number): number => Math.round(clamp(used, 0, 1) * cells);

/** "47%", "3.5%", "0%"; one decimal under 10. */
export function fmtPct(fraction: number): string {
  const p = fraction * 100;
  if (p > 0 && p < 10) return `${(Math.round(p * 10) / 10).toString()}%`;
  return `${Math.round(p)}%`;
}

/** A span as the two largest units: "2 d 5 h", "2 h 14 m", "45 s". */
export function fmtSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return h > 0 ? `${d} d ${h} h` : `${d} d`;
  if (h > 0) return m > 0 ? `${h} h ${m} m` : `${h} h`;
  if (m > 0) return `${m} m`;
  return `${s} s`;
}

/** A reset time in local time, as precise as it needs to be: "14:30", "Thu 21:00", "1 Nov". */
export function fmtClock(iso: string, now: number): string {
  const t = new Date(iso);
  const ahead = t.getTime() - now;
  const hm: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hour12: false };
  if (ahead < 86_400_000 && t.getDate() === new Date(now).getDate()) return t.toLocaleTimeString("en-GB", hm);
  if (ahead < 6 * 86_400_000) return t.toLocaleString("en-GB", { weekday: "short", ...hm });
  return t.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
