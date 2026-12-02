import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentFor, agentNames, DEFAULT_AGENT } from "../agents/registry.ts";
import { validBranchPattern } from "./branches.ts";

export const CONTRACT_FILE = "factory.config.json";

export type AgentOptions = {
  /** Claude only: passed to `--max-budget-usd`. */
  maxBudgetUsd?: number;
  /** Claude only: passed to `--permission-mode`. bypassPermissions is refused: the factory never turns checks off. */
  permissionMode?: string;
  /**
   * In the agent's own pattern syntax. Claude: `--allowedTools` / `--disallowedTools`, e.g. "Bash(npm run *)".
   * Copilot: `--allow-tool` / `--deny-tool`, e.g. "shell(npm run:*)".
   */
  allowedTools?: string[];
  disallowedTools?: string[];
  /** Claude only: passed to `--setting-sources`; ["project", "local"] keeps the owner's user-level hooks and plugins out. */
  settingSources?: string[];
  /** Passed to `--model`, e.g. "sonnet" or a full model id. Unset: the CLI's default model. */
  model?: string;
  /** Passed to `--effort`; the agent decides which levels exist. Unset: the CLI's default effort. */
  effort?: string;
};

export type LoopSpec = AgentOptions & {
  /** Which coding agent runs the loop: "claude" (default) or "copilot". Options below are checked by that agent. */
  agent: string;
  command: string;
  gate: string;
  /** The whole run, agent start to last check, must finish within this. */
  timeoutSeconds: number;
  /** Agent silence after which the UI flags the run as possibly stalled. Default 600. */
  stallSeconds: number;
  /** Options per agent; when present, only the selected agent's profile is passed to its adapter. */
  agentProfiles?: Record<string, AgentOptions>;
};

export function agentOptionsOf(loop: LoopSpec): AgentOptions {
  return {
    ...(loop.maxBudgetUsd !== undefined ? { maxBudgetUsd: loop.maxBudgetUsd } : {}),
    ...(loop.permissionMode !== undefined ? { permissionMode: loop.permissionMode } : {}),
    ...(loop.allowedTools !== undefined ? { allowedTools: loop.allowedTools } : {}),
    ...(loop.disallowedTools !== undefined ? { disallowedTools: loop.disallowedTools } : {}),
    ...(loop.settingSources !== undefined ? { settingSources: loop.settingSources } : {}),
    ...(loop.model !== undefined ? { model: loop.model } : {}),
    ...(loop.effort !== undefined ? { effort: loop.effort } : {}),
  };
}

/** How the factory starts a target's own app (its dev server) from the dashboard. */
export type RunSpec = {
  /** Shell command, run with `sh -c` in `cwd`: `npm run dev`. */
  command: string;
  /** Relative to the target root. Default ".". */
  cwd: string;
  /** Added to the factory's environment (minus its own variables) for the app. */
  env: Record<string, string>;
  /** Passed to the app as PORT, and the only port the factory looks for. Unset: whichever port the app opens. */
  port?: number;
  /** The link the dashboard shows, instead of the one found. Must be a loopback address. */
  url?: string;
  /** How long the app may take to open a port before the start counts as failed. Default 60. */
  readyTimeoutSeconds: number;
};

/** How a target repo describes itself to the factory. Everything target-specific comes from here. */
export type TargetContract = {
  /** Glob relative to the target root; `*` matches one path segment. Directory wildcards name the feature. */
  backlog: string;
  status: {
    /** Group 1 = status, optional group 2 = date. */
    pattern: RegExp;
    pickable: string[];
    done: string;
    escalated: string[];
    /** Statuses that mean "the owner's turn". */
    human: string[];
    neverPick: string[];
    /** How the factory writes a status line; must read back with `pattern`. */
    format: { plain: string; dated: string };
  };
  /** Group 1 = the dependency list text; every number in it is a dependency. */
  dependsOn: RegExp;
  independent: RegExp;
  comments: string;
  acceptance: string;
  loops: Record<string, LoopSpec>;
  /** The agent for triage and intake chats. Unset: the `issue` loop's agent (or the first loop's). */
  chatAgent: string;
  /** The integration branch (usually main): what runs and pushes use unless a work branch is checked out. */
  branch: string;
  /**
   * Opt-in: further branches the factory may run on and push, as name patterns ("feat/*"). The UI
   * can create and switch to them; each is pushed to a remote branch of the same name.
   */
  workBranches?: string[];
  backlogCommitPrefix: string;
  /**
   * Opt-in: how this target writes "waits on an issue in another target". An issue filed together
   * with a blocker elsewhere gets `blockedStatus` and `blockedByLine` (with `{path}` = the
   * blocker's path relative to this target's root, usually starting "../").
   */
  crossLink?: { blockedStatus: string; blockedByLine: string };
  /** Opt-in: the factory may push `branch` to this remote, after `gate` passes when set. */
  push?: { remote: string; gate?: string };
  /** Opt-in: the dashboard can start, stop and restart the target's own app. */
  run?: RunSpec;
};

export type ContractResult = { ok: true; contract: TargetContract } | { ok: false; errors: string[] };

export type ContractState =
  | { state: "valid"; contract: TargetContract }
  | { state: "missing" }
  | { state: "invalid"; errors: string[] };

/** Parse and validate a contract. Collects every problem rather than stopping at the first. */
export function parseContract(text: string): ContractResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`not valid JSON: ${(e as Error).message}`] };
  }
  if (!isObject(raw)) return { ok: false, errors: ["top level must be an object"] };

  const errors: string[] = [];
  const str = (v: unknown, at: string): string => {
    if (typeof v === "string" && v !== "") return v;
    errors.push(`${at} must be a non-empty string`);
    return "";
  };
  const strList = (v: unknown, at: string, required = true): string[] => {
    if (v === undefined && !required) return [];
    if (Array.isArray(v) && v.every((s) => typeof s === "string" && s !== "")) return v as string[];
    errors.push(`${at} must be an array of non-empty strings`);
    return [];
  };
  const parseAgentOptions = (options: Record<string, unknown>, at: string): AgentOptions => {
    const profile: AgentOptions = {};
    const budget = options.maxBudgetUsd;
    if (budget !== undefined && (typeof budget !== "number" || !(budget > 0))) {
      errors.push(`${at}.maxBudgetUsd must be a positive number`);
    } else if (typeof budget === "number") profile.maxBudgetUsd = budget;
    const mode = options.permissionMode;
    if (mode !== undefined && (typeof mode !== "string" || mode === "")) errors.push(`${at}.permissionMode must be a non-empty string`);
    else if (typeof mode === "string") profile.permissionMode = mode;
    const allowed = strList(options.allowedTools, `${at}.allowedTools`, false);
    const disallowed = strList(options.disallowedTools, `${at}.disallowedTools`, false);
    const sources = strList(options.settingSources, `${at}.settingSources`, false);
    for (const [field, list] of [["allowedTools", allowed], ["disallowedTools", disallowed], ["settingSources", sources]] as const) {
      for (const value of list) if (value.startsWith("-")) errors.push(`${at}.${field}: "${value}" must not start with "-"`);
    }
    if (options.allowedTools !== undefined) profile.allowedTools = allowed;
    if (options.disallowedTools !== undefined) profile.disallowedTools = disallowed;
    if (options.settingSources !== undefined) profile.settingSources = sources;
    const model = options.model;
    if (model !== undefined && (typeof model !== "string" || model.trim() === "" || model.startsWith("-"))) {
      errors.push(`${at}.model must be a non-empty string that doesn't start with "-"`);
    } else if (typeof model === "string") profile.model = model;
    const effort = options.effort;
    if (effort !== undefined && (typeof effort !== "string" || effort === "")) errors.push(`${at}.effort must be a non-empty string`);
    else if (typeof effort === "string") profile.effort = effort;
    return profile;
  };
  const regex = (v: unknown, at: string, minGroups: number): RegExp => {
    const source = str(v, at);
    if (source === "") return /$^/;
    let re: RegExp;
    try {
      re = new RegExp(source, "m");
    } catch (e) {
      errors.push(`${at} is not a valid regular expression: ${(e as Error).message}`);
      return /$^/;
    }
    // Count capture groups by matching the empty alternative.
    const groups = new RegExp(`${source}|`, "m").exec("")!.length - 1;
    if (groups < minGroups) errors.push(`${at} needs at least ${minGroups} capture group(s), has ${groups}`);
    return re;
  };

  const backlog = str(raw.backlog, "backlog");
  if (backlog.startsWith("/") || backlog.split("/").includes("..")) {
    errors.push("backlog must be a relative path inside the target");
  }

  const s = isObject(raw.status) ? raw.status : (errors.push("status must be an object"), {} as Record<string, unknown>);
  const status = {
    pattern: regex(s.pattern, "status.pattern", 1),
    pickable: strList(s.pickable, "status.pickable"),
    done: str(s.done, "status.done"),
    escalated: strList(s.escalated, "status.escalated"),
    human: strList(s.human, "status.human", false),
    neverPick: strList(s.neverPick, "status.neverPick"),
    format: { plain: "Status: {status}", dated: "Status: {status} ({date})" },
  };
  if (s.format !== undefined) {
    const f = isObject(s.format) ? s.format : (errors.push("status.format must be an object"), {} as Record<string, unknown>);
    if (f.plain !== undefined) status.format.plain = str(f.plain, "status.format.plain");
    if (f.dated !== undefined) status.format.dated = str(f.dated, "status.format.dated");
  }
  // The factory writes status lines; refuse a format the pattern can't read back.
  for (const [k, fmt] of Object.entries(status.format)) {
    if (!fmt.includes("{status}")) errors.push(`status.format.${k} must contain {status}`);
    else if (status.pattern.source !== "$^") {
      const sample = fmt.replaceAll("{status}", "ready-for-agent").replaceAll("{date}", "2026-01-31");
      if (status.pattern.exec(sample)?.[1] !== "ready-for-agent") {
        errors.push(`status.format.${k} "${fmt}" does not read back with status.pattern`);
      }
    }
  }
  for (const p of status.pickable) {
    if (status.neverPick.includes(p)) errors.push(`status "${p}" is both pickable and in neverPick`);
    if (status.escalated.includes(p)) errors.push(`status "${p}" is both pickable and escalated`);
  }
  if (status.pickable.includes(status.done)) errors.push(`status "${status.done}" is both pickable and done`);
  for (const e of status.escalated) {
    if (!status.neverPick.includes(e)) errors.push(`escalated status "${e}" must also be in neverPick`);
  }

  const dependsOn = regex(raw.dependsOn, "dependsOn", 1);
  const independent = regex(raw.independent, "independent", 0);
  const comments = str(raw.comments, "comments");
  const acceptance = raw.acceptance === undefined ? "## Acceptance" : str(raw.acceptance, "acceptance");

  const loops: Record<string, LoopSpec> = {};
  if (!isObject(raw.loops) || Object.keys(raw.loops).length === 0) {
    errors.push("loops must be an object with at least one loop");
  } else {
    for (const [name, l] of Object.entries(raw.loops)) {
      const at = `loops.${name}`;
      if (!isObject(l)) {
        errors.push(`${at} must be an object`);
        continue;
      }
      const agent = l.agent ?? DEFAULT_AGENT;
      const knownAgent = typeof agent === "string" && agentNames().includes(agent);
      if (!knownAgent) errors.push(`${at}.agent must be one of ${agentNames().join(", ")}, got ${JSON.stringify(agent)}`);
      const command = str(l.command, `${at}.command`);
      if (command !== "" && !command.includes("{path}")) errors.push(`${at}.command must contain {path}`);
      const t = l.timeoutSeconds;
      if (typeof t !== "number" || !Number.isInteger(t) || t <= 0) {
        errors.push(`${at}.timeoutSeconds must be a positive integer`);
      }
      const stall = l.stallSeconds ?? 600;
      if (typeof stall !== "number" || !(stall > 0)) errors.push(`${at}.stallSeconds must be a positive number`);
      const base = {
        command,
        gate: str(l.gate, `${at}.gate`),
        timeoutSeconds: t as number,
        stallSeconds: stall as number,
      };
      let agentProfiles: Record<string, AgentOptions> | undefined;
      let activeOptions: AgentOptions;
      if (l.agentProfiles !== undefined) {
        const legacyFields = ["maxBudgetUsd", "permissionMode", "allowedTools", "disallowedTools", "settingSources", "model", "effort"];
        if (legacyFields.some((field) => Object.hasOwn(l, field))) {
          errors.push(`${at} cannot combine agentProfiles with legacy agent options`);
        }
        if (!isObject(l.agentProfiles)) {
          errors.push(`${at}.agentProfiles must be an object keyed by agent name`);
          agentProfiles = {};
        } else {
          agentProfiles = {};
          for (const [profileAgent, value] of Object.entries(l.agentProfiles)) {
            const profileAt = `${at}.agentProfiles.${profileAgent}`;
            if (!agentNames().includes(profileAgent)) {
              errors.push(`${profileAt}: unknown agent; known ones are ${agentNames().join(", ")}`);
              continue;
            }
            if (!isObject(value)) {
              errors.push(`${profileAt} must be an object`);
              continue;
            }
            const knownFields = new Set(["maxBudgetUsd", "permissionMode", "allowedTools", "disallowedTools", "settingSources", "model", "effort"]);
            for (const field of Object.keys(value)) if (!knownFields.has(field)) errors.push(`${profileAt}.${field} is not a supported agent option`);
            const options = parseAgentOptions(value, profileAt);
            const checkedLoop: LoopSpec = { ...base, agent: profileAgent, ...options };
            errors.push(...agentFor(profileAgent).checkLoop(checkedLoop, profileAt));
            agentProfiles[profileAgent] = options;
          }
        }
        activeOptions = agentProfiles[agent as string] ?? {};
      } else {
        activeOptions = parseAgentOptions(l, at);
      }
      const loop: LoopSpec = {
        ...base,
        agent: agent as string,
        ...activeOptions,
        ...(agentProfiles ? { agentProfiles } : {}),
      };
      if (knownAgent && !agentProfiles) errors.push(...agentFor(loop.agent).checkLoop(loop, at));
      loops[name] = loop;
    }
  }

  const fallback = loops.issue?.agent ?? Object.values(loops)[0]?.agent ?? DEFAULT_AGENT;
  const chatAgent = raw.chatAgent ?? fallback;
  if (typeof chatAgent !== "string" || !agentNames().includes(chatAgent)) {
    errors.push(`chatAgent must be one of ${agentNames().join(", ")}, got ${JSON.stringify(chatAgent)}`);
  }

  const branch = str(raw.branch, "branch");
  let workBranches: string[] | undefined;
  if (raw.workBranches !== undefined) {
    const list = strList(raw.workBranches, "workBranches");
    for (const p of list) if (!validBranchPattern(p)) errors.push(`workBranches entry "${p}" must be a branch-name pattern with a "/" in it, such as feat/*`);
    if (list.length) workBranches = list;
  }
  const backlogCommitPrefix = str(raw.backlogCommitPrefix, "backlogCommitPrefix");

  let push: TargetContract["push"];
  if (raw.push !== undefined) {
    const p = isObject(raw.push) ? raw.push : (errors.push("push must be an object"), {} as Record<string, unknown>);
    const remote = str(p.remote, "push.remote");
    // A remote name, never an option or a URL with credentials in it.
    if (remote && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) errors.push("push.remote must be a remote name, e.g. origin");
    const gate = p.gate === undefined ? undefined : str(p.gate, "push.gate");
    push = { remote, ...(gate ? { gate } : {}) };
  }

  let crossLink: TargetContract["crossLink"];
  if (raw.crossLink !== undefined) {
    const c = isObject(raw.crossLink) ? raw.crossLink : (errors.push("crossLink must be an object"), {} as Record<string, unknown>);
    const blockedStatus = str(c.blockedStatus, "crossLink.blockedStatus");
    const blockedByLine = str(c.blockedByLine, "crossLink.blockedByLine");
    if (blockedStatus && !status.neverPick.includes(blockedStatus)) errors.push(`crossLink.blockedStatus "${blockedStatus}" must be in status.neverPick`);
    if (blockedByLine && !blockedByLine.includes("{path}")) errors.push("crossLink.blockedByLine must contain {path}");
    if (blockedByLine.includes("\n")) errors.push("crossLink.blockedByLine must be one line");
    crossLink = { blockedStatus, blockedByLine };
  }

  let run: RunSpec | undefined;
  if (raw.run !== undefined) run = parseRun(raw.run, errors);

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    contract: { backlog, status, dependsOn, independent, comments, acceptance, loops, chatAgent: chatAgent as string, branch, ...(workBranches ? { workBranches } : {}), backlogCommitPrefix, ...(crossLink ? { crossLink } : {}), ...(push ? { push } : {}), ...(run ? { run } : {}) },
  };
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The `run` block. Problems go to `errors`, named by field. */
function parseRun(v: unknown, errors: string[]): RunSpec | undefined {
  if (!isObject(v)) {
    errors.push("run must be an object");
    return undefined;
  }
  const before = errors.length;
  const command = typeof v.command === "string" && v.command.trim() !== "" ? v.command : (errors.push("run.command must be a non-empty string"), "");
  let cwd = ".";
  if (v.cwd !== undefined) {
    if (typeof v.cwd !== "string" || v.cwd === "" || v.cwd.startsWith("/") || v.cwd.split("/").includes("..")) {
      errors.push("run.cwd must be a relative path inside the target");
    } else cwd = v.cwd;
  }
  const env: Record<string, string> = {};
  if (v.env !== undefined) {
    if (!isObject(v.env)) errors.push("run.env must be an object of strings");
    else {
      for (const [k, val] of Object.entries(v.env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) errors.push(`run.env.${k}: not a valid variable name`);
        else if (typeof val !== "string") errors.push(`run.env.${k} must be a string`);
        else env[k] = val;
      }
    }
  }
  let port: number | undefined;
  if (v.port !== undefined) {
    if (typeof v.port !== "number" || !Number.isInteger(v.port) || v.port < 1 || v.port > 65535) errors.push("run.port must be a port number, 1-65535");
    else port = v.port;
  }
  let url: string | undefined;
  if (v.url !== undefined) {
    let u: URL | null = null;
    try {
      if (typeof v.url === "string") u = new URL(v.url);
    } catch {
      // reported below
    }
    if (!u || !/^https?:$/.test(u.protocol) || !LOOPBACK_HOSTS.has(u.hostname)) {
      errors.push("run.url must be an http(s) address on this machine: localhost, 127.0.0.1 or [::1]");
    } else url = v.url as string;
  }
  const ready = v.readyTimeoutSeconds ?? 60;
  if (typeof ready !== "number" || !Number.isInteger(ready) || ready <= 0) errors.push("run.readyTimeoutSeconds must be a positive integer");
  if (errors.length > before) return undefined;
  return { command, cwd, env, ...(port !== undefined ? { port } : {}), ...(url ? { url } : {}), readyTimeoutSeconds: ready as number };
}

/** Read the contract at a target's root. A missing file is its own state, not an error list. */
export function loadContract(targetPath: string): ContractState {
  let text: string;
  try {
    text = readFileSync(join(targetPath, CONTRACT_FILE), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing" };
    return { state: "invalid", errors: [`cannot read ${CONTRACT_FILE}: ${(e as Error).message}`] };
  }
  const r = parseContract(text);
  return r.ok ? { state: "valid", contract: r.contract } : { state: "invalid", errors: r.errors };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Every status the contract names, in the order a person triaging would reach for them. */
export function knownStatuses(c: TargetContract): string[] {
  const s = c.status;
  return [...new Set([...s.pickable, ...s.human, ...s.escalated, ...s.neverPick, s.done])];
}
