import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EventBus } from "../server/events.ts";
import { coalesce } from "../server/events.ts";
import { knownStatuses, type TargetContract } from "../core/contract.ts";
import { parseProposal, planProposal } from "../core/triage-proposal.ts";
import type { ChatMessage, ChatStore } from "./chat-store.ts";
import type { AgentProcess, Executor } from "./executor.ts";
import { dirtyFiles, git } from "./git.ts";
import { parseStreamLine } from "./stream.ts";

/** What a turn in progress has done so far, for the page. Lives in memory only. */
export type ChatLive = { startedAt: string; activity: string[]; text: string };

/**
 * The triage chat never writes: it may read and run read-only commands. Claude Code refuses the
 * rest headless. Settings are limited to the target's project files, so the owner's own hooks and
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
  "--setting-sources",
  "project,local",
  // No MCP servers (claude.ai connectors included): the chat needs the repo, nothing else.
  "--strict-mcp-config",
];

const MAX_ACTIVITY = 30;

export const hashText = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

export function firstPrompt(issue: string, contract: TargetContract, ownerText: string): string {
  const statuses = knownStatuses(contract);
  // Examples use this backlog's own statuses, or the agent copies one the contract doesn't know.
  const ready = contract.status.pickable[0] ?? statuses[0];
  const fresh = contract.status.human.at(-1) ?? ready;
  return `You are in a triage chat with the owner of this repository about one issue: ${issue}
Read it first, then whatever code, docs and ADRs you need.

How this chat works:
- You never change files. The factory changes the backlog when the owner clicks Apply on a proposal.
- Keep replies short. When something is unclear, ask one question at a time. Check what the owner says against the code.
- Code is not changed in this chat. When the work is clear, propose the decisions and a status, so the issue loop builds it.
- When you and the owner agree on changes, end your reply with exactly one proposal block:

\`\`\`factory-triage
{
  "note": "One or two sentences: what was decided. Added to the issue's comments.",
  "status": "${ready}",
  "body": "The issue's full new text ABOVE its comments section, starting with its # title line and keeping its status line.",
  "newIssues": [{ "slug": "short-kebab-name", "title": "Title", "status": "${fresh}", "body": "Markdown after the title and status line, in this backlog's format." }]
}
\`\`\`

Only "note" is required; leave out what you don't change. Use only these statuses: ${statuses.join(", ")}.
New issues are written next to this one with the next free number.

The owner says:

${ownerText}`;
}

export type SendResult = { ok: true } | { ok: false; error: string };
export type ApplyResult = { ok: true; commit: string; files: string[] } | { ok: false; error: string };

export class ChatService {
  #live = new Map<string, { live: ChatLive; proc: AgentProcess | null; stopped: boolean }>();

  constructor(
    private deps: { store: ChatStore; executor: Executor; bus?: EventBus; timeoutMs?: number; today?: () => string },
  ) {}

  live(target: string, issue: string): ChatLive | null {
    return this.#live.get(key(target, issue))?.live ?? null;
  }

  isActive(target: string, issue: string): boolean {
    return this.#live.has(key(target, issue));
  }

  stop(target: string, issue: string): boolean {
    const t = this.#live.get(key(target, issue));
    if (!t?.proc) return false;
    t.stopped = true;
    t.proc.stop(2000);
    return true;
  }

  /** Start a turn. Returns once it has started; the reply arrives through the store and the bus. */
  send(target: { name: string; path: string }, contract: TargetContract, issue: string, text: string): SendResult {
    const k = key(target.name, issue);
    if (this.#live.has(k)) return { ok: false, error: "the agent is still answering; wait or stop it" };
    const file = join(target.path, issue);
    if (!existsSync(file)) return { ok: false, error: `${issue} does not exist` };

    // Taken before the first await, so two sends can't both start.
    const turn = { live: { startedAt: new Date().toISOString(), activity: [], text: "" } as ChatLive, proc: null as AgentProcess | null, stopped: false };
    this.#live.set(k, turn);
    const { store } = this.deps;
    store.add({ target: target.name, issue, role: "owner", text, issueHash: null, costUsd: null, error: null, warning: null });
    this.#changed(target.name, issue);
    void this.#turn(target, contract, issue, text, turn).finally(() => {
      this.#live.delete(k);
      this.#changed(target.name, issue);
    });
    return { ok: true };
  }

  async #turn(
    target: { name: string; path: string },
    contract: TargetContract,
    issue: string,
    text: string,
    turn: { live: ChatLive; proc: AgentProcess | null; stopped: boolean },
  ) {
    const { store, executor, timeoutMs = 15 * 60_000 } = this.deps;
    const issueHash = hashText(readFileSync(join(target.path, issue), "utf8"));
    const existing = store.session(target.name, issue);
    const sessionId = existing ?? randomUUID();
    let prompt = text;
    if (!existing) prompt = firstPrompt(issue, contract, text);
    else if (store.lastAgentReply(target.name, issue)?.issueHash !== issueHash) {
      prompt = `[${issue} changed since your last reply (the owner may have applied a proposal). Re-read it before proposing.]\n\n${text}`;
    }

    const before = await dirtyFiles(target.path);
    const changed = coalesce(() => this.#changed(target.name, issue), 150);
    let result: { text: string; costUsd: number | null; ok: boolean; subtype: string } | null = null;
    let started = false;
    const proc = executor.start({ cwd: target.path, prompt, sessionId, resume: !!existing, flags: CHAT_FLAGS, session: "chat" });
    turn.proc = proc;
    const timer = setTimeout(() => {
      turn.stopped = true;
      proc.stop(2000);
    }, timeoutMs);
    timer.unref();

    for await (const line of proc.lines) {
      for (const e of parseStreamLine(line)) {
        if (e.kind === "init" && !started) {
          started = true;
          // The session exists in Claude Code from here on; later turns resume it.
          if (!existing) store.saveSession(target.name, issue, sessionId);
        } else if (e.kind === "tool_use") {
          turn.live.activity = [...turn.live.activity, `${e.name}: ${e.summary.split("\n")[0]}`].slice(-MAX_ACTIVITY);
        } else if (e.kind === "text") {
          turn.live.text = turn.live.text ? `${turn.live.text}\n\n${e.text}` : e.text;
        } else if (e.kind === "result") {
          result = { text: e.text, costUsd: e.costUsd, ok: e.ok, subtype: e.subtype };
        }
        changed();
      }
    }
    const exit = await proc.exited;
    clearTimeout(timer);
    changed.cancel();

    const after = await dirtyFiles(target.path);
    const touched = (after.files ?? []).filter((f) => !(before.files ?? []).includes(f));
    const r = result as typeof result;
    const error = turn.stopped
      ? "Stopped before the agent finished."
      : !r
        ? `The agent ended without a reply${exit.spawnError ? `: ${exit.spawnError}` : exit.stderr.trim() ? `: ${stderrReason(exit.stderr)}` : ""}.`
        : !r.ok
          ? `The agent's turn ended with ${r.subtype}.`
          : null;
    store.add({
      target: target.name,
      issue,
      role: "agent",
      text: (r?.text || turn.live.text).trim(),
      issueHash,
      costUsd: r?.costUsd ?? null,
      error,
      warning: touched.length ? `The agent changed files, which it must not do in a chat: ${touched.join(", ")}. They were left as they are.` : null,
    });
  }

  /** Write and commit an agent reply's proposal: the issue, plus any new issues, in one backlog commit. */
  async apply(target: { name: string; path: string }, contract: TargetContract, issue: string, messageId: number): Promise<ApplyResult> {
    const { store, today = isoToday } = this.deps;
    const m = store.get(messageId);
    if (!m || m.target !== target.name || m.issue !== issue || m.role !== "agent") return { ok: false, error: "no such reply in this chat" };
    const preview = previewOf(target.path, contract, m, today());
    if (!preview.ok) return { ok: false, error: preview.error };
    const { plan } = preview;

    const dirty = await git(target.path, ["status", "--porcelain", "--", issue]);
    if (!dirty.ok) return { ok: false, error: dirty.error };
    if (dirty.out.trim()) return { ok: false, error: `${issue} has uncommitted changes; commit or discard them first` };

    const taken = plan.newFiles.find((f) => existsSync(join(target.path, f.path)));
    if (taken) return { ok: false, error: `${taken.path} already exists; ask the agent again` };
    const files = [issue, ...plan.newFiles.map((f) => f.path)];
    writeFileSync(join(target.path, issue), plan.issueText);
    for (const f of plan.newFiles) writeFileSync(join(target.path, f.path), f.text);
    const undo = async () => {
      await git(target.path, ["checkout", "--", issue]);
      for (const f of plan.newFiles) rmSync(join(target.path, f.path), { force: true });
      if (plan.newFiles.length) await git(target.path, ["reset", "-q", "--", ...plan.newFiles.map((f) => f.path)]);
    };
    const add = plan.newFiles.length ? await git(target.path, ["add", "--", ...plan.newFiles.map((f) => f.path)]) : { ok: true as const, out: "" };
    const commit = add.ok
      ? await git(target.path, ["commit", "-q", "-m", `${contract.backlogCommitPrefix} triage chat on ${issue}`, "--", ...files])
      : add;
    if (!commit.ok) {
      await undo();
      return { ok: false, error: `committing failed: ${commit.error}` };
    }
    const head = await git(target.path, ["rev-parse", "--short", "HEAD"]);
    const sha = head.ok ? head.out.trim() : "";
    store.markApplied(m.id, sha);
    this.#changed(target.name, issue);
    return { ok: true, commit: sha, files };
  }

  #changed(target: string, issue: string) {
    this.deps.bus?.publish({ type: "chat-changed", target, issue });
  }
}

export type Preview =
  | { ok: true; plan: { issueText: string; newFiles: { path: string; text: string }[] }; current: string }
  | { ok: false; error: string; current?: string };

/** What applying a reply's proposal would write now, or why it can't be applied. */
export function previewOf(targetPath: string, contract: TargetContract, m: ChatMessage, today: string): Preview {
  const parsed = parseProposal(m.text, knownStatuses(contract));
  if (!parsed) return { ok: false, error: "this reply has no proposal" };
  if (!parsed.ok) return { ok: false, error: `the proposal can't be applied: ${parsed.errors.join("; ")}` };
  if (m.appliedCommit) return { ok: false, error: `already applied in ${m.appliedCommit}` };
  const file = join(targetPath, m.issue);
  if (!existsSync(file)) return { ok: false, error: `${m.issue} no longer exists` };
  const current = readFileSync(file, "utf8");
  if (m.issueHash && hashText(current) !== m.issueHash) {
    return { ok: false, error: "the issue changed after this proposal was made; ask the agent for a new one", current };
  }
  const siblings = readdirSync(dirname(file));
  const plan = planProposal({ current, issuePath: m.issue, contract, proposal: parsed.proposal, today, siblings });
  if (!plan.ok) return { ok: false, error: `the proposal can't be applied: ${plan.errors.join("; ")}`, current };
  return { ok: true, plan, current };
}

/** The line of stderr that says what went wrong: the first error line, else the last line. */
function stderrReason(stderr: string): string {
  const lines = stderr.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /error/i.test(l)) ?? lines.at(-1) ?? "";
}

const key = (target: string, issue: string) => `${target}\0${issue}`;

function isoToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
