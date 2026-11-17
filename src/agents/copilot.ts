import type { LoopSpec } from "../core/contract.ts";
import type { LimitWindow, LimitsReading } from "../core/limits.ts";
import { clip, num, str, type AgentEvent } from "./events.ts";
import type { AgentAdapter } from "./types.ts";

const EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"];
const PROFILE_OPTIONS = {
  models: [
    { value: "", label: "CLI default" },
    { value: "gpt-6-astra", label: "GPT-6 Astra" },
    { value: "claude-haiku-4.5", label: "Claude Haiku 4.5" },
    { value: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
  ],
  efforts: EFFORTS,
  toolPresets: [
    {
      id: "coding",
      label: "Code and test (recommended)",
      description: "Allows file edits, common npm checks and local Git changes. Blocks pushing, branch changes and destructive Git commands.",
      allowedTools: [
        "write",
        "shell(npm test)",
        "shell(npm test:*)",
        "shell(npm run gate)",
        "shell(npm run gate:*)",
        "shell(npm run typecheck)",
        "shell(npm run typecheck:*)",
        "shell(npm run build)",
        "shell(npm run build:*)",
        "shell(git status)",
        "shell(git status:*)",
        "shell(git diff)",
        "shell(git diff:*)",
        "shell(git log)",
        "shell(git log:*)",
        "shell(git show)",
        "shell(git show:*)",
        "shell(git add)",
        "shell(git add:*)",
        "shell(git commit)",
        "shell(git commit:*)",
      ],
      disallowedTools: [
        "shell(git push)",
        "shell(git push:*)",
        "shell(git checkout)",
        "shell(git checkout:*)",
        "shell(git switch)",
        "shell(git switch:*)",
        "shell(git reset)",
        "shell(git reset:*)",
        "shell(git clean)",
        "shell(git clean:*)",
      ],
    },
    {
      id: "defaults",
      label: "CLI defaults",
      description: "Adds no allow or deny rules; Copilot CLI uses its normal permission behavior.",
      allowedTools: [],
      disallowedTools: [],
    },
  ],
} as const;

/**
 * A permission pattern as `--allow-tool` / `--deny-tool` take it: `shell(git push)`,
 * `shell(npm run:*)`, `write`, `url(https://example.com)`, `<mcp-server>(tool)`.
 */
const PATTERN = /^[A-Za-z0-9_.-]+(\([^()]+\))?$/;
const CLAUDE_STYLE = /^(Bash|Read|Write|Edit|MultiEdit|NotebookEdit|Grep|Glob|WebFetch|WebSearch|Skill|Task)\b/;

/**
 * Read-only shell commands a chat may run. Copilot's own view, grep and glob tools need no
 * permission; shell redirections stay refused even for these (recorded with Copilot CLI 1.0.61).
 */
const CHAT_SHELL = ["git log", "git show", "git diff", "git status", "git blame", "git grep", "ls", "cat", "head", "tail", "wc", "rg", "grep"];

/** GitHub Copilot CLI (`copilot -p`). Shapes recorded from 1.0.61 (multi-agent issue 01). */
export const copilotAdapter: AgentAdapter = {
  name: "copilot",
  label: "GitHub Copilot CLI",
  defaultCommand: ["copilot"],
  usageUnit: "premium-requests",
  profileOptions: PROFILE_OPTIONS,
  // Repo hooks did not run in -p mode, and the process exits right after its result.
  capabilities: { stopHook: false },

  // --session-id both starts a session with that id and resumes it, so `resume` needs no flag.
  args: ({ prompt, sessionId, attachments = [] }) => [
    "-p",
    prompt,
    "--output-format",
    "json",
    "--session-id",
    sessionId,
    // Headless: nobody can answer a question, and the run must not change under the factory.
    "--no-ask-user",
    "--no-auto-update",
    "--no-remote",
    ...attachments.flatMap((a) => ["--attachment", a]),
  ],

  // Takes no reference: Copilot CLI has no flag to tell the agent about a folder, so only chats (whose prompt says it) see the digest.
  loopFlags(loop: LoopSpec): string[] {
    const f: string[] = [];
    // `=` form: these options are variadic and would swallow the next argument.
    for (const t of loop.allowedTools ?? []) f.push(`--allow-tool=${t}`);
    for (const t of loop.disallowedTools ?? []) f.push(`--deny-tool=${t}`);
    if (loop.model) f.push("--model", loop.model);
    if (loop.effort) f.push("--effort", loop.effort);
    return f;
  },

  chatFlags: ({ readDirs }) => [
    // Deny beats every allow; the edit tools are hidden so the model doesn't try them.
    "--deny-tool=write",
    "--excluded-tools=create",
    "--excluded-tools=edit",
    ...CHAT_SHELL.map((c) => `--allow-tool=shell(${c})`),
    "--allow-all-urls",
    "--disable-builtin-mcps",
    ...readDirs.flatMap((d) => ["--add-dir", d]),
  ],

  checkLoop(loop, at) {
    const errors: string[] = [];
    const unsupported = (field: string, why: string) => errors.push(`${at}.${field} is not supported by GitHub Copilot CLI: ${why}`);
    if (loop.maxBudgetUsd !== undefined) unsupported("maxBudgetUsd", "it has no budget cap; limit the run with timeoutSeconds");
    if (loop.permissionMode !== undefined) unsupported("permissionMode", "use allowedTools and disallowedTools");
    if (loop.settingSources !== undefined) unsupported("settingSources", "it has no setting sources");
    if (loop.effort !== undefined && !EFFORTS.includes(loop.effort)) errors.push(`${at}.effort must be one of ${EFFORTS.join(", ")}`);
    for (const field of ["allowedTools", "disallowedTools"] as const) {
      for (const p of loop[field] ?? []) {
        if (CLAUDE_STYLE.test(p)) {
          errors.push(`${at}.${field}: "${p}" is a Claude Code pattern; Copilot uses shell(npm run:*), write or url(example.com)`);
        } else if (!PATTERN.test(p)) {
          errors.push(`${at}.${field}: "${p}" is not a permission pattern like shell(git:*), write or url(example.com)`);
        }
      }
    }
    return errors;
  },

  parser: (sessionId) => copilotParser(sessionId),

  // Copilot CLI prints no quota. GitHub's own clients read it from this endpoint (not a documented
  // API, so it may change); `gh` brings the login.
  limits: { from: "command", source: "GitHub (gh api)", command: ["gh", "api", "/copilot_internal/user"], parse: copilotQuota },
};

/**
 * `gh api /copilot_internal/user`, recorded 2026-10-15 on an individual plan: `copilot_plan`,
 * `quota_reset_date_utc`, and `quota_snapshots.premium_interactions` with `entitlement`,
 * `quota_remaining`, `percent_remaining`, `unlimited`, `overage_permitted`, `overage_count`.
 */
export function copilotQuota(stdout: string): LimitsReading | null {
  let j: any;
  try {
    j = JSON.parse(stdout);
  } catch {
    return null;
  }
  const p = j?.quota_snapshots?.premium_interactions;
  if (typeof p !== "object" || p === null) return null;

  const resetsAt = str(j.quota_reset_date_utc) || null;
  const facts: LimitsReading["facts"] = [];
  if (str(j.copilot_plan)) facts.push({ label: "Plan", value: str(j.copilot_plan) });
  if (p.unlimited === true) {
    facts.push({ label: "Premium requests", value: "unlimited" });
    return { windows: [], facts };
  }

  const total = num(p.entitlement);
  const left = num(p.quota_remaining);
  const pctLeft = num(p.percent_remaining);
  const used = pctLeft !== null ? (100 - pctLeft) / 100 : total && left !== null ? (total - left) / total : null;
  if (used === null) return null;
  const overageCount = num(p.overage_count) ?? 0;
  facts.push({
    label: "Overage",
    value: p.overage_permitted === true ? (overageCount > 0 ? `allowed, ${overageCount} used` : "allowed") : "not allowed",
  });

  const window: LimitWindow = {
    id: "premium_interactions",
    label: "Premium requests (month)",
    used,
    resetsAt,
    lengthMs: resetsAt ? monthBefore(resetsAt) : null,
    ...(total !== null && left !== null ? { count: { used: Math.round((total - left) * 10) / 10, total, unit: "premium requests" } } : {}),
  };
  return { windows: [window], facts };
}

/** The length of the monthly window that ends at `iso`. */
function monthBefore(iso: string): number {
  const end = new Date(iso);
  const start = new Date(end);
  start.setUTCMonth(start.getUTCMonth() - 1);
  return end.getTime() - start.getTime();
}

/** Lines that only animate an interactive UI: deltas, background-task pings. */
const NOISE = new Set([
  "assistant.message_delta",
  "assistant.reasoning_delta",
  "assistant.message_start",
  "session.background_tasks_changed",
  "session.mcp_server_status_changed",
]);

/**
 * Copilot CLI's `--output-format json` lines → the factory's events. Stateful: a refused call
 * names its tool only in the request, and the final result carries no text.
 */
export function copilotParser(sessionId: string): (line: string) => AgentEvent[] {
  const calls = new Map<string, { name: string; summary: string }>();
  const denials: { tool: string; summary: string }[] = [];
  let started = false;
  let turns = 0;
  let lastText = "";

  return (line) => {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      return [{ kind: "other", type: "unparseable" }];
    }
    if (typeof e !== "object" || e === null) return [{ kind: "other", type: "unparseable" }];
    const type = str(e.type);
    const d = typeof e.data === "object" && e.data !== null ? e.data : {};
    if (NOISE.has(type)) return [];

    switch (type) {
      case "session.tools_updated":
        if (started) return [];
        started = true;
        return [{ kind: "init", sessionId, model: str(d.model), permissionMode: "" }];

      case "assistant.turn_start":
        turns++;
        return [];

      case "assistant.reasoning":
        return [{ kind: "thinking" }];

      case "assistant.message": {
        const out: AgentEvent[] = [];
        const text = str(d.content);
        if (text.trim()) {
          lastText = text;
          out.push({ kind: "text", text });
        }
        for (const t of Array.isArray(d.toolRequests) ? d.toolRequests : []) {
          const call = { name: str(t?.name), summary: copilotToolSummary(str(t?.name), t?.arguments) };
          calls.set(str(t?.toolCallId), call);
          out.push({ kind: "tool_use", id: str(t?.toolCallId), ...call });
        }
        return out;
      }

      case "tool.execution_start": {
        // Usually announced by the message already; keep the name for calls that weren't.
        const id = str(d.toolCallId);
        if (!calls.has(id)) calls.set(id, { name: str(d.toolName), summary: copilotToolSummary(str(d.toolName), d.arguments) });
        return [];
      }

      case "tool.execution_complete": {
        const id = str(d.toolCallId);
        const ok = d.success === true;
        const error = typeof d.error === "object" && d.error !== null ? d.error : {};
        if (!ok && error.code === "denied") {
          const call = calls.get(id);
          if (call) denials.push({ tool: call.name, summary: call.summary });
        }
        const text = ok ? str(d.result?.content) : str(error.message);
        return [{ kind: "tool_result", toolUseId: id, isError: !ok, summary: clip(text) }];
      }

      case "result": {
        const exitCode = num(e.exitCode);
        const u = typeof e.usage === "object" && e.usage !== null ? e.usage : {};
        const requests = num(u.premiumRequests);
        return [
          {
            kind: "result",
            ok: exitCode === 0,
            subtype: exitCode === 0 ? "success" : `exit ${exitCode ?? "unknown"}`,
            sessionId: str(e.sessionId) || sessionId,
            usage: requests === null ? null : { amount: requests, unit: "premium-requests" },
            durationMs: num(u.sessionDurationMs),
            turns,
            text: lastText,
            permissionDenials: denials,
          },
        ];
      }

      default:
        return [{ kind: "other", type: type || "unknown" }];
    }
  };
}

/** The one line a person needs to recognise a Copilot tool call. */
export function copilotToolSummary(name: string, input: unknown): string {
  const i = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const pick =
    (name === "bash" && i.command) ||
    ((name === "view" || name === "create" || name === "edit") && i.path) ||
    ((name === "grep" || name === "glob") && i.pattern) ||
    (name === "skill" && i.skill) ||
    (name === "task" && i.description) ||
    (name === "web_fetch" && i.url);
  return clip(typeof pick === "string" ? pick : JSON.stringify(i));
}
