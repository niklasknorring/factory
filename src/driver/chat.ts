import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentFor } from "../agents/registry.ts";
import type { AgentAdapter } from "../agents/types.ts";
import type { EventBus } from "../server/events.ts";
import { coalesce } from "../server/events.ts";
import { knownStatuses, type TargetContract } from "../core/contract.ts";
import { parseProposal, planProposal } from "../core/triage-proposal.ts";
import { issueFolder, parseIntake, planNewIssues, type NewIssuesPlan } from "../core/new-issue.ts";
import type { PlannedIssue } from "../core/backlog.ts";
import { withImages, type PastedImage } from "../core/chat-images.ts";
import type { ChatMessage, ChatStore } from "./chat-store.ts";
import type { AgentProcess, Executor } from "./executor.ts";
import { dirtyFiles, git } from "./git.ts";
import type { LimitsBoard } from "./limits.ts";
import { addUsage, type Usage } from "../core/usage.ts";

/** What a turn in progress has done so far, for the page. Lives in memory only. */
export type ChatLive = { startedAt: string; activity: string[]; text: string };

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

/** Intake drafts share the chat tables with issue chats, under this key instead of an issue path. */
export const intakeKey = (draft: string) => `intake:${draft}`;
export const isIntakeKey = (key: string) => key.startsWith("intake:");

export function intakePrompt(contract: TargetContract, issues: PlannedIssue[], ownerText: string): string {
  const statuses = knownStatuses(contract);
  const ready = contract.status.pickable[0] ?? statuses[0];
  const human = contract.status.human.length ? contract.status.human : statuses.filter((s) => s !== ready);
  const features = [...new Set(issues.map((i) => i.feature).filter(Boolean))];
  const example = issues.find((i) => i.status === ready) ?? issues.at(-1);
  return `You are in an intake chat with the owner of this repository. Together you turn a problem, an error or an idea into new issues for its backlog, which an agent loop then builds one issue at a time.

The backlog is the files matching ${contract.backlog}. ${features.length ? `Feature folders so far: ${features.join(", ")}.` : "It has no feature folders yet."}
Before proposing, read one or two existing issues${example ? ` (e.g. ${example.path})` : ""} to follow this backlog's format: how dependencies, "${contract.acceptance}" and "${contract.comments}" are written.

How this chat works:
- You never change files. The factory writes the issues when the owner clicks Apply on a proposal.
- Keep replies short. Ask one question at a time. If the owner pasted an error or a log, find its cause in the code before proposing, and say what you found.
- Each issue must be small enough for one agent run and have a "${contract.acceptance}" section whose every line a check can prove.
- When you agree, end your reply with exactly one proposal block:

\`\`\`factory-intake
{
  "feature": "an-existing-or-new-kebab-case-folder",
  "newIssues": [{ "slug": "short-kebab-name", "title": "Title", "status": "${ready}", "body": "Markdown after the title and status line, in this backlog's format." }]
}
\`\`\`

Use "${ready}" only when an agent can build the issue without further decisions; otherwise ${human.map((s) => `"${s}"`).join(" or ")}. Use only these statuses: ${statuses.join(", ")}.
The factory adds the title and status lines, and numbers new issues after the highest number in the folder, in the order listed. Refer to earlier issues in the same proposal by those numbers.

The owner says:

${ownerText}`;
}

export type SendResult = { ok: true } | { ok: false; error: string };
export type ApplyResult = { ok: true; commit: string; files: string[] } | { ok: false; error: string };

export class ChatService {
  #live = new Map<string, { live: ChatLive; proc: AgentProcess | null; stopped: boolean }>();

  constructor(
    private deps: {
      store: ChatStore;
      executor: Executor;
      bus?: EventBus;
      timeoutMs?: number;
      today?: () => string;
      /** Where pasted images are kept. Without it, messages with images are refused. */
      imagesDir?: string;
      /** Gets the quota readings agents report mid-turn. */
      limits?: LimitsBoard;
    },
  ) {}

  get imagesDir(): string | undefined {
    return this.deps.imagesDir;
  }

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
  send(target: { name: string; path: string }, contract: TargetContract, issue: string, text: string, images: PastedImage[] = []): SendResult {
    const file = join(target.path, issue);
    if (!existsSync(file)) return { ok: false, error: `${issue} does not exist` };
    return this.#begin(target, agentFor(contract.chatAgent), issue, text, images, {
      first: (t) => firstPrompt(issue, contract, t),
      hash: () => hashText(readFileSync(file, "utf8")),
      changedNote: `[${issue} changed since your last reply (the owner may have applied a proposal). Re-read it before proposing.]`,
    });
  }

  /** Start a turn in an intake draft. The first turn tells the agent about the backlog it adds to. */
  sendIntake(
    target: { name: string; path: string },
    contract: TargetContract,
    issues: PlannedIssue[],
    draft: string,
    text: string,
    images: PastedImage[] = [],
  ): SendResult {
    return this.#begin(target, agentFor(contract.chatAgent), intakeKey(draft), text, images, { first: (t) => intakePrompt(contract, issues, t), hash: null, changedNote: "" });
  }

  #begin(
    target: { name: string; path: string },
    agent: AgentAdapter,
    chatKey: string,
    text: string,
    images: PastedImage[],
    prompts: { first: (text: string) => string; hash: (() => string) | null; changedNote: string },
  ): SendResult {
    const k = key(target.name, chatKey);
    if (this.#live.has(k)) return { ok: false, error: "the agent is still answering; wait or stop it" };
    const { imagesDir } = this.deps;
    if (images.length && !imagesDir) return { ok: false, error: "this server was started without a place for images" };

    // Taken before the first await, so two sends can't both start.
    const turn = { live: { startedAt: new Date().toISOString(), activity: [], text: "" } as ChatLive, proc: null as AgentProcess | null, stopped: false };
    this.#live.set(k, turn);
    const { store } = this.deps;
    const names = images.map((i) => `${randomUUID()}.${i.ext}`);
    if (names.length) {
      mkdirSync(imagesDir!, { recursive: true });
      images.forEach((i, n) => writeFileSync(join(imagesDir!, names[n]!), i.data));
    }
    store.add({ target: target.name, issue: chatKey, role: "owner", text, images: names, issueHash: null, usage: null, error: null, warning: null });
    this.#changed(target.name, chatKey);
    const paths = names.map((n) => join(imagesDir!, n));
    void this.#turn(target, agent, chatKey, withImages(text, paths), paths, prompts, turn).finally(() => {
      this.#live.delete(k);
      this.#changed(target.name, chatKey);
    });
    return { ok: true };
  }

  async #turn(
    target: { name: string; path: string },
    agent: AgentAdapter,
    issue: string,
    text: string,
    attachments: string[],
    prompts: { first: (text: string) => string; hash: (() => string) | null; changedNote: string },
    turn: { live: ChatLive; proc: AgentProcess | null; stopped: boolean },
  ) {
    const { store, executor, timeoutMs = 15 * 60_000 } = this.deps;
    const issueHash = prompts.hash ? prompts.hash() : null;
    // A session only continues in the agent that started it; another agent starts over with the first prompt.
    const saved = store.session(target.name, issue);
    const existing = saved?.agent === agent.name ? saved.sessionId : null;
    const sessionId = existing ?? randomUUID();
    let prompt = text;
    if (!existing) prompt = prompts.first(text);
    else if (issueHash && store.lastAgentReply(target.name, issue)?.issueHash !== issueHash) {
      prompt = `${prompts.changedNote}\n\n${text}`;
    }
    const before = await dirtyFiles(target.path);
    const changed = coalesce(() => this.#changed(target.name, issue), 150);
    let result: { text: string; usage: Usage | null; ok: boolean; subtype: string } | null = null;
    let started = false;
    // The images folder is readable in every turn, so the agent can look back at earlier screenshots.
    const flags = agent.chatFlags({ readDirs: this.deps.imagesDir ? [this.deps.imagesDir] : [] });
    const proc = executor.start({ agent, cwd: target.path, prompt, sessionId, resume: !!existing, flags, attachments, session: "chat" });
    const parse = agent.parser(sessionId);
    turn.proc = proc;
    const timer = setTimeout(() => {
      turn.stopped = true;
      proc.stop(2000);
    }, timeoutMs);
    timer.unref();

    for await (const line of proc.lines) {
      for (const e of parse(line)) {
        if (e.kind === "init" && !started) {
          started = true;
          // The session exists in the agent from here on; later turns resume it.
          if (!existing) store.saveSession(target.name, issue, sessionId, agent.name);
        } else if (e.kind === "tool_use") {
          turn.live.activity = [...turn.live.activity, `${e.name}: ${e.summary.split("\n")[0]}`].slice(-MAX_ACTIVITY);
        } else if (e.kind === "text") {
          turn.live.text = turn.live.text ? `${turn.live.text}\n\n${e.text}` : e.text;
        } else if (e.kind === "result") {
          result = { text: e.text, usage: addUsage(null, e.usage), ok: e.ok, subtype: e.subtype };
        } else if (e.kind === "limits") {
          this.deps.limits?.note(agent.name, e.reading);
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
      usage: r?.usage ?? null,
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

  /**
   * Write and commit the new issues an intake reply proposes, in `feature` when the owner chose
   * another folder. Only the new files are committed.
   */
  async applyIntake(
    target: { name: string; path: string },
    contract: TargetContract,
    draft: string,
    messageId: number,
    feature?: string,
  ): Promise<ApplyResult> {
    const { store, today = isoToday } = this.deps;
    const m = store.get(messageId);
    if (!m || m.target !== target.name || m.issue !== intakeKey(draft) || m.role !== "agent") return { ok: false, error: "no such reply in this draft" };
    const preview = intakePreviewOf(target.path, contract, m, today(), feature);
    if (!preview.ok) return { ok: false, error: preview.error };
    const r = await commitNewFiles(target.path, contract, preview.plan.files);
    if (!r.ok) return r;
    store.markApplied(m.id, r.commit);
    this.#changed(target.name, m.issue);
    return r;
  }

  /** Drop a draft's transcript and session. Refused while its agent is answering. */
  forgetIntake(target: string, draft: string): boolean {
    if (this.#live.has(key(target, intakeKey(draft)))) return false;
    const images = this.deps.store.forget(target, intakeKey(draft));
    const dir = this.deps.imagesDir;
    if (dir) for (const name of images) rmSync(join(dir, name), { force: true });
    this.#changed(target, intakeKey(draft));
    return true;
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

export type IntakePreview =
  | { ok: true; plan: Extract<NewIssuesPlan, { ok: true }>; feature: string }
  | { ok: false; error: string; feature?: string };

/** What applying an intake reply would write now, in `feature` or the folder the agent proposed. */
export function intakePreviewOf(targetPath: string, contract: TargetContract, m: ChatMessage, today: string, feature?: string): IntakePreview {
  const parsed = parseIntake(m.text, knownStatuses(contract));
  if (!parsed) return { ok: false, error: "this reply has no proposal" };
  if (!parsed.ok) return { ok: false, error: `the proposal can't be applied: ${parsed.errors.join("; ")}` };
  if (m.appliedCommit) return { ok: false, error: `already applied in ${m.appliedCommit}` };
  const chosen = feature ?? parsed.proposal.feature;
  return planInFolder(targetPath, contract, chosen, parsed.proposal.newIssues, today);
}

/** Plan new issues in a feature folder as it is on disk now. */
export function planInFolder(
  targetPath: string,
  contract: TargetContract,
  feature: string,
  newIssues: Parameters<typeof planNewIssues>[0]["newIssues"],
  today: string,
): IntakePreview {
  const folder = issueFolder(contract, feature);
  if (!folder.ok) return { ok: false, error: folder.error, feature };
  const dir = join(targetPath, folder.dir);
  const siblings = existsSync(dir) ? readdirSync(dir) : [];
  const plan = planNewIssues({ contract, feature, newIssues, today, siblings });
  if (!plan.ok) return { ok: false, error: `the issues can't be written: ${plan.errors.join("; ")}`, feature };
  return { ok: true, plan, feature };
}

/**
 * Write new issue files and commit only them as one backlog commit. Nothing is left behind when
 * the commit fails. Refuses to overwrite.
 */
export async function commitNewFiles(targetPath: string, contract: TargetContract, files: { path: string; text: string }[]): Promise<ApplyResult> {
  const taken = files.find((f) => existsSync(join(targetPath, f.path)));
  if (taken) return { ok: false, error: `${taken.path} already exists; try again` };
  const paths = files.map((f) => f.path);
  for (const f of files) {
    mkdirSync(dirname(join(targetPath, f.path)), { recursive: true });
    writeFileSync(join(targetPath, f.path), f.text);
  }
  const subject = paths.length === 1 ? `add ${paths[0]}` : `add ${paths.length} issues in ${dirname(paths[0]!)}`;
  const add = await git(targetPath, ["add", "--", ...paths]);
  const commit = add.ok ? await git(targetPath, ["commit", "-q", "-m", `${contract.backlogCommitPrefix} ${subject}`, "--", ...paths]) : add;
  if (!commit.ok) {
    await git(targetPath, ["reset", "-q", "--", ...paths]);
    for (const p of paths) rmSync(join(targetPath, p), { force: true });
    return { ok: false, error: `committing failed: ${commit.error}` };
  }
  const head = await git(targetPath, ["rev-parse", "--short", "HEAD"]);
  return { ok: true, commit: head.ok ? head.out.trim() : "", files: paths };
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
