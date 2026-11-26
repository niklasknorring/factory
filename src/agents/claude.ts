import type { LoopSpec } from "../core/contract.ts";
import type { LimitWindow, LimitsReading } from "../core/limits.ts";
import type { Reference } from "../core/portfolio.ts";
import { clip, num, str, type AgentEvent } from "./events.ts";
import type { AgentAdapter } from "./types.ts";

const PERMISSION_MODES = ["acceptEdits", "auto", "default", "dontAsk", "manual", "plan"];
const SETTING_SOURCES = ["user", "project", "local"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const PROFILE_OPTIONS = {
  models: [
    { value: "", label: "CLI default" },
    { value: "default", label: "Account default" },
    { value: "sonnet", label: "Sonnet — daily coding" },
    { value: "opus", label: "Opus — complex reasoning" },
    { value: "haiku", label: "Haiku — fast tasks" },
    { value: "fable", label: "Fable — hardest tasks" },
    { value: "best", label: "Best — same as Opus" },
    { value: "sonnet[1m]", label: "Sonnet — 1M context" },
    { value: "opus[1m]", label: "Opus — 1M context" },
    { value: "opusplan", label: "Opus planning, Sonnet execution" },
  ],
  efforts: EFFORTS,
  toolPresets: [
    {
      id: "coding",
      label: "Code and test (recommended)",
      description: "Allows file edits, common npm checks and local Git changes. Blocks pushing, branch creation and destructive Git commands.",
      allowedTools: [
        "Edit",
        "Write",
        "Bash(npm test*)",
        "Bash(npm run gate*)",
        "Bash(npm run typecheck*)",
        "Bash(npm run build*)",
        "Bash(git status*)",
        "Bash(git diff*)",
        "Bash(git log*)",
        "Bash(git show*)",
        "Bash(git add *)",
        "Bash(git commit *)",
      ],
      disallowedTools: [
        "Bash(git push *)",
        "Bash(git checkout -b *)",
        "Bash(git switch -c *)",
        "Bash(git reset --hard *)",
        "Bash(git clean *)",
      ],
    },
    {
      id: "defaults",
      label: "CLI defaults",
      description: "Adds no allow or deny rules; Claude Code uses its normal permission behavior.",
      allowedTools: [],
      disallowedTools: [],
    },
  ],
} as const;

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

/**
 * Permission rule that stops every file-editing tool in `dir`. `//` marks an absolute path in Claude Code's
 * rule syntax, and only `Edit(path)` rules are matched: it refuses `Write(path)` (checked against claude, Nov 2026).
 */
export const denyEdits = (dir: string): string[] => [`Edit(//${dir.replace(/^\/+/, "")}/**)`];

// No node: imports here: the UI bundles this file. A path from a file: URL, so spaces are decoded.
const SKILL_HOOK = decodeURIComponent(new URL("./claude-skill-hook.mjs", import.meta.url).pathname);
const HOOKED_TOOLS = ["Edit", "Write", "MultiEdit"];

/**
 * `--settings` that lets an allowed Edit/Write reach `.claude/skills|commands|agents` in the target.
 * Claude Code protects `.claude/` with a safety check that allow rules and permission modes can't
 * clear in a headless run (verified Nov 2026): the run is denied with "you haven't granted it yet"
 * however many times the owner allows Edit. Only a PermissionRequest hook can answer it, so the
 * hook answers for the tools the contract already allows, on those folders only.
 */
export function skillEditSettings(allowedTools: string[] | undefined): string[] {
  const tools = HOOKED_TOOLS.filter((t) => allowedTools?.includes(t));
  if (!tools.length) return [];
  const command = [process.execPath, SKILL_HOOK, ...tools].map((a) => JSON.stringify(a)).join(" ");
  const hooks = { PermissionRequest: [{ matcher: tools.join("|"), hooks: [{ type: "command", command }] }] };
  return ["--settings", JSON.stringify({ hooks })];
}

/** Claude Code (`claude -p`), the factory's first agent. */
export const claudeAdapter: AgentAdapter = {
  name: "claude",
  label: "Claude Code",
  defaultCommand: ["claude"],
  usageUnit: "usd",
  profileOptions: PROFILE_OPTIONS,
  capabilities: { stopHook: true },

  // Images are named by path in the prompt text; Claude Code reads them from there.
  args: ({ prompt, sessionId, resume }) => ["-p", prompt, "--output-format", "stream-json", "--verbose", resume ? "--resume" : "--session-id", sessionId],

  loopFlags(loop: LoopSpec, reference?: Reference): string[] {
    const f: string[] = [];
    if (loop.maxBudgetUsd !== undefined) f.push("--max-budget-usd", String(loop.maxBudgetUsd));
    if (loop.permissionMode) f.push("--permission-mode", loop.permissionMode);
    // One argument per tool: names like "Bash(npm run *)" contain spaces.
    if (loop.allowedTools?.length) f.push("--allowedTools", ...loop.allowedTools);
    // `--add-dir` makes the folder writable under acceptEdits, so the reference is closed to edits again.
    const deny = [...(loop.disallowedTools ?? []), ...(reference ? denyEdits(reference.dir) : [])];
    if (deny.length) f.push("--disallowedTools", ...deny);
    if (loop.settingSources?.length) f.push("--setting-sources", loop.settingSources.join(","));
    f.push(...skillEditSettings(loop.allowedTools));
    if (loop.model) f.push("--model", loop.model);
    if (loop.effort) f.push("--effort", loop.effort);
    if (reference) f.push("--add-dir", reference.dir, "--append-system-prompt", reference.note);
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
  limits: { from: "stream", source: "the last Claude run or chat" },
};

const HOUR = 3_600_000;
/** Claude's quota windows, as `/usage` shows them. Unknown ones still show, under their own name. */
const WINDOWS: Record<string, { label: string; lengthMs: number }> = {
  five_hour: { label: "Session (5 h)", lengthMs: 5 * HOUR },
  seven_day: { label: "Week (7 d)", lengthMs: 168 * HOUR },
  seven_day_opus: { label: "Week (7 d), Opus", lengthMs: 168 * HOUR },
  seven_day_sonnet: { label: "Week (7 d), Sonnet", lengthMs: 168 * HOUR },
};

/**
 * A `rate_limit_event`'s `rate_limit_info`, recorded from claude 2.1.29x on a subscription:
 * `{ status, rateLimitType, utilization?, resetsAt (epoch s), overageStatus?, overageDisabledReason?,
 * isUsingOverage, unifiedWindows: { five_hour: { utilization, resetsAt }, seven_day: {…} } }`.
 * Null when it carries no window (API-key logins send `{}`).
 */
export function claudeLimits(info: any): LimitsReading | null {
  if (typeof info !== "object" || info === null) return null;
  const type = str(info.rateLimitType);
  const unified: [string, any][] =
    typeof info.unifiedWindows === "object" && info.unifiedWindows !== null ? Object.entries(info.unifiedWindows) : [];
  if (unified.length === 0 && type && num(info.utilization) !== null) unified.push([type, info]);

  const windows = unified.flatMap(([id, w]): LimitWindow[] => {
    const used = num(w?.utilization);
    if (used === null) return [];
    const reset = num(w?.resetsAt);
    const known = WINDOWS[id];
    return [
      {
        id,
        label: known?.label ?? id.replace(/_/g, " "),
        used,
        resetsAt: reset === null ? null : new Date(reset * 1000).toISOString(),
        lengthMs: known?.lengthMs ?? null,
        ...(id === type && str(info.status) ? { status: str(info.status) } : {}),
      },
    ];
  });
  if (windows.length === 0) return null;

  const facts: LimitsReading["facts"] = [];
  const overage = str(info.overageStatus);
  if (overage) {
    const reason = str(info.overageDisabledReason).replace(/_/g, " ");
    facts.push({ label: "Extra usage", value: reason ? `${overage}, ${reason}` : overage });
  }
  if (info.isUsingOverage === true) facts.push({ label: "Now drawing on", value: "extra usage" });
  return { windows, facts };
}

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

    case "rate_limit_event": {
      const reading = claudeLimits(e.rate_limit_info);
      return reading ? [{ kind: "limits", reading }] : [{ kind: "other", type: "rate_limit_event" }];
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
