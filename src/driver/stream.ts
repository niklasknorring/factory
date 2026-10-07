/**
 * Claude Code's `--output-format stream-json` events, reduced to what the factory shows and stores.
 * Shapes taken from a recorded run of claude 2.1.292; unknown events are kept as `other`, never dropped.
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
      costUsd: number | null;
      durationMs: number | null;
      turns: number | null;
      text: string;
      /** Tool calls headless mode refused because nothing allowed them. */
      permissionDenials: { tool: string; summary: string }[];
    }
  | { kind: "other"; type: string; subtype?: string };

const MAX_SUMMARY = 400;

/** One stream line → zero or more events (an assistant message can hold several content blocks). */
export function parseStreamLine(line: string): AgentEvent[] {
  let e: any;
  try {
    e = JSON.parse(line);
  } catch {
    return [{ kind: "other", type: "unparseable" }];
  }
  if (typeof e !== "object" || e === null) return [{ kind: "other", type: "unparseable" }];

  switch (e.type) {
    case "system":
      if (e.subtype === "init") {
        return [{ kind: "init", sessionId: str(e.session_id), model: str(e.model), permissionMode: str(e.permissionMode) }];
      }
      if (e.subtype === "hook_started" || e.subtype === "hook_response") {
        return [
          {
            kind: "hook",
            stage: e.subtype === "hook_started" ? "started" : "response",
            hookEvent: str(e.hook_event),
            name: str(e.hook_name),
            ...(e.outcome !== undefined ? { outcome: str(e.outcome) } : {}),
          },
        ];
      }
      return [{ kind: "other", type: "system", subtype: str(e.subtype) }];

    case "assistant":
      return blocks(e).flatMap((b: any): AgentEvent[] => {
        if (b.type === "text" && str(b.text).trim()) return [{ kind: "text", text: str(b.text) }];
        if (b.type === "tool_use") return [{ kind: "tool_use", id: str(b.id), name: str(b.name), summary: toolSummary(b.name, b.input) }];
        if (b.type === "thinking" || b.type === "redacted_thinking") return [{ kind: "thinking" }];
        return [];
      });

    case "user":
      return blocks(e).flatMap((b: any): AgentEvent[] =>
        b.type === "tool_result"
          ? [{ kind: "tool_result", toolUseId: str(b.tool_use_id), isError: b.is_error === true, summary: clip(resultText(b.content)) }]
          : [],
      );

    case "result":
      return [
        {
          kind: "result",
          ok: e.is_error !== true && e.subtype === "success",
          subtype: str(e.subtype),
          sessionId: str(e.session_id),
          costUsd: num(e.total_cost_usd),
          durationMs: num(e.duration_ms),
          turns: num(e.num_turns),
          text: str(e.result),
          permissionDenials: Array.isArray(e.permission_denials)
            ? e.permission_denials.map((d: any) => ({ tool: str(d?.tool_name), summary: toolSummary(str(d?.tool_name), d?.tool_input) }))
            : [],
        },
      ];

    default:
      return [{ kind: "other", type: str(e.type) || "unknown" }];
  }
}

/** The one line a person needs to recognise a tool call. */
export function toolSummary(name: string, input: unknown): string {
  const i = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const pick =
    (name === "Bash" && i.command) ||
    ((name === "Read" || name === "Write" || name === "Edit" || name === "NotebookEdit") && i.file_path) ||
    ((name === "Grep" || name === "Glob") && i.pattern) ||
    (name === "Skill" && i.skill) ||
    ((name === "Agent" || name === "Task") && i.description) ||
    ((name === "WebFetch" || name === "WebSearch") && (i.url ?? i.query));
  return clip(typeof pick === "string" ? pick : JSON.stringify(i));
}

function blocks(e: any): any[] {
  return Array.isArray(e.message?.content) ? e.message.content : [];
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c: any) => (c?.type === "text" ? str(c.text) : `[${str(c?.type)}]`)).join("\n");
  return "";
}

function clip(s: string): string {
  const one = s.replace(/\s+\n/g, "\n").trim();
  return one.length > MAX_SUMMARY ? `${one.slice(0, MAX_SUMMARY)}…` : one;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
