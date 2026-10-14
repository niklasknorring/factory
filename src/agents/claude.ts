import type { LoopSpec } from "../core/contract.ts";
import { clip, num, str, type AgentEvent } from "./events.ts";
import type { AgentAdapter } from "./types.ts";

const PERMISSION_MODES = ["acceptEdits", "auto", "default", "dontAsk", "manual", "plan"];
const SETTING_SOURCES = ["user", "project", "local"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/**
 * The triage chat never writes: it may read, run read-only commands and look things up on the web
 * (docs the owner links, API references). Claude Code refuses the rest headless. Settings are limited to the target's project files, so the owner's own hooks and
 * plugins don't load into every turn.
 */
export const CHAT_FLAGS = [
  "--permission-mode",
  "default",
  "--disallowedTools",
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "--allowedTools",
  "WebFetch",
  "WebSearch",
  "--setting-sources",
  "project,local",
  // No MCP servers (claude.ai connectors included): the chat needs the repo, nothing else.
  "--strict-mcp-config",
];

/** Claude Code (`claude -p`), the factory's first agent. */
export const claudeAdapter: AgentAdapter = {
  name: "claude",
  label: "Claude Code",
  defaultCommand: ["claude"],
  usageUnit: "usd",
  capabilities: { stopHook: true },

  // Images are named by path in the prompt text; Claude Code reads them from there.
  args: ({ prompt, sessionId, resume }) => ["-p", prompt, "--output-format", "stream-json", "--verbose", resume ? "--resume" : "--session-id", sessionId],

  loopFlags(loop: LoopSpec): string[] {
    const f: string[] = [];
    if (loop.maxBudgetUsd !== undefined) f.push("--max-budget-usd", String(loop.maxBudgetUsd));
    if (loop.permissionMode) f.push("--permission-mode", loop.permissionMode);
    // One argument per tool: names like "Bash(npm run *)" contain spaces.
    if (loop.allowedTools?.length) f.push("--allowedTools", ...loop.allowedTools);
    if (loop.disallowedTools?.length) f.push("--disallowedTools", ...loop.disallowedTools);
    if (loop.settingSources?.length) f.push("--setting-sources", loop.settingSources.join(","));
    if (loop.model) f.push("--model", loop.model);
    if (loop.effort) f.push("--effort", loop.effort);
    return f;
  },

  chatFlags: ({ readDirs }) => [...CHAT_FLAGS, ...readDirs.flatMap((d) => ["--add-dir", d])],

  checkLoop(loop, at) {
    const errors: string[] = [];
    if (loop.permissionMode !== undefined && !PERMISSION_MODES.includes(loop.permissionMode)) {
      errors.push(`${at}.permissionMode must be one of ${PERMISSION_MODES.join(", ")} (bypassPermissions is not allowed)`);
    }
    for (const src of loop.settingSources ?? []) {
      if (!SETTING_SOURCES.includes(src)) errors.push(`${at}.settingSources: "${src}" is not one of ${SETTING_SOURCES.join(", ")}`);
    }
    if (loop.effort !== undefined && !EFFORTS.includes(loop.effort)) errors.push(`${at}.effort must be one of ${EFFORTS.join(", ")}`);
    return errors;
  },

  parser: () => parseStreamLine,
};

/**
 * Claude Code's `--output-format stream-json` events, reduced to what the factory shows and stores.
 * Shapes taken from a recorded run of claude 2.1.292; unknown events are kept as `other`, never dropped.
 * One stream line → zero or more events (an assistant message can hold several content blocks).
 */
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

    case "result": {
      const cost = num(e.total_cost_usd);
      return [
        {
          kind: "result",
          ok: e.is_error !== true && e.subtype === "success",
          subtype: str(e.subtype),
          sessionId: str(e.session_id),
          usage: cost === null ? null : { amount: cost, unit: "usd" },
          durationMs: num(e.duration_ms),
          turns: num(e.num_turns),
          text: str(e.result),
          permissionDenials: Array.isArray(e.permission_denials)
            ? e.permission_denials.map((d: any) => ({ tool: str(d?.tool_name), summary: toolSummary(str(d?.tool_name), d?.tool_input) }))
            : [],
        },
      ];
    }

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
