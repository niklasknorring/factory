import type { LimitsReading } from "../core/limits.ts";
import type { Usage } from "../core/usage.ts";

/**
 * What the factory shows and stores of an agent's output, whichever agent printed it. Each adapter
 * turns its CLI's own lines into these; unknown lines are kept as `other`, never dropped.
 */
export type AgentEvent =
  | { kind: "init"; sessionId: string; model: string; permissionMode: string }
  | { kind: "hook"; stage: "started" | "response"; hookEvent: string; name: string; outcome?: string }
  | { kind: "tool_use"; id: string; name: string; summary: string }
  | { kind: "tool_result"; toolUseId: string; isError: boolean; summary: string }
  | { kind: "text"; text: string }
  | { kind: "thinking" }
  | {
      kind: "result";
      ok: boolean;
      subtype: string;
      sessionId: string;
      usage: Usage | null;
      durationMs: number | null;
      turns: number | null;
      text: string;
      /** Tool calls headless mode refused because nothing allowed them. */
      permissionDenials: { tool: string; summary: string }[];
    }
  /** The provider's quota as the agent reported it mid-stream (Claude's rate_limit_event). */
  | { kind: "limits"; reading: LimitsReading }
  | { kind: "other"; type: string; subtype?: string };

export type ResultEvent = Extract<AgentEvent, { kind: "result" }>;

const MAX_SUMMARY = 400;

export function clip(s: string): string {
  const one = s.replace(/\s+\n/g, "\n").trim();
  return one.length > MAX_SUMMARY ? `${one.slice(0, MAX_SUMMARY)}…` : one;
}

export const str = (v: unknown): string => (typeof v === "string" ? v : "");
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
