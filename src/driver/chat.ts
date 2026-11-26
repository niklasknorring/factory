import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentFor } from "../agents/registry.ts";
import type { AgentAdapter } from "../agents/types.ts";
import type { EventBus } from "../server/events.ts";
import { coalesce } from "../server/events.ts";
import { knownStatuses, type TargetContract } from "../core/contract.ts";
import { parseProposal, planProposal } from "../core/triage-proposal.ts";
import { issueFolder, parseIntake, planNewIssues, type NewIssuesPlan } from "../core/new-issue.ts";
import { planFiling, type FiledPart, type FilingPart } from "../core/filing.ts";
import type { PlannedIssue } from "../core/backlog.ts";
import { imageType, storedName, withImages, type PastedImage } from "../core/chat-images.ts";
import type { ChatMessage, ChatStore } from "./chat-store.ts";
import type { AgentProcess, Executor } from "./executor.ts";
import { dirtyFiles, git } from "./git.ts";
import type { LimitsBoard } from "./limits.ts";
import { addUsage, type Usage } from "../core/usage.ts";
import type { Reference } from "../core/portfolio.ts";
import { PROJECT_CHAT_KEY } from "../core/chat-keys.ts";
import { skillInstruction, withSkillMark, type SkillRef } from "../core/skills.ts";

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

export function projectPrompt(ownerText: string): string {
  return `You are answering the owner's questions about this repository.
Read the relevant code, documentation or local Git history before answering. Be concise and point to the evidence, such as file paths or commits. If the answer is not in the repository or you are unsure, say so instead of guessing.
This is a read-only conversation: never change files, create issues, run deployment or other side-effecting commands, push, access secrets, or send repository contents to other services.

The owner asks:

${ownerText}`;
}

/** A target grouped with the draft's own: what the agent needs to know to file issues there. */
export type FilingTarget = { name: string; path: string; contract: TargetContract };
export type Peer = FilingTarget & { issues: PlannedIssue[] };

function peersPrompt(peers: Peer[]): string {
  const lines = peers.map((p) => {
    const features = [...new Set(p.issues.map((i) => i.feature).filter(Boolean))];
    const wait = p.contract.crossLink ? `can wait on other targets' issues (use "blockedBy")` : `has no cross-target convention, so its issues can't be blocked by another target's`;
    return `- ${p.name} (${p.path}): backlog ${p.contract.backlog}; ${features.length ? `feature folders ${features.join(", ")}` : "no feature folders yet"}; statuses ${knownStatuses(p.contract).join(", ")}; ${wait}.`;
  });
  return `
This repository is grouped with other targets that the same work often touches. You may read them too:
${lines.join("\n")}

When the work spans targets, file each target's part in the same proposal. Put this repository's issues in "feature" and "newIssues" as above (leave them out if everything belongs elsewhere), and add one part per other target:
  "also": [{ "target": "<name>", "feature": "<folder>", "newIssues": [...] }]
Each part follows that target's own backlog format and statuses; read one of its issues first. Slugs must be unique across the whole proposal.
When an issue can't start until an issue in another target is done, give it "blockedBy": [{ "target": "<name>", "slug": "<the other issue's slug>" }]. The factory then writes the status and the "blocked by" line in that target's own words, so don't write them yourself. Within one target, use "Depends on" as usual.
`;
}

export function intakePrompt(contract: TargetContract, issues: PlannedIssue[], ownerText: string, peers: Peer[] = []): string {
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
${peers.length ? peersPrompt(peers) : ""}
The owner says:

${ownerText}`;
}

/** How a chat talks to its agent: the first prompt, what to say when the subject changed, and extra folders it may read. */
type ChatPrompts = { first: (text: string) => string; hash: (() => string) | null; changedNote: string; readDirs?: string[] };

export type SendResult = { ok: true } | { ok: false; error: string };
/** `commit` and `files` are the draft's own target's, or the first target's when it files only elsewhere; `parts` has every target's. */
export type ApplyResult =
  | { ok: true; commit: string; files: string[]; parts?: { target: string; commit: string; files: string[] }[] }
  | { ok: false; error: string };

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
      /** Rebuilds and returns the digest of the owner's other projects; it is readable in every turn. */
      reference?: () => Reference;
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
    if (!t) return false;
    t.stopped = true;
    t.proc?.stop(2000);
    return true;
  }

  /** Start a turn. Returns once it has started; the reply arrives through the store and the bus. */
  send(target: { name: string; path: string }, contract: TargetContract, issue: string, text: string, images: PastedImage[] = [], skill: SkillRef | null = null): SendResult {
    const file = join(target.path, issue);
    if (!existsSync(file)) return { ok: false, error: `${issue} does not exist` };
    return this.#begin(target, agentFor(contract.chatAgent), issue, text, images, skill, {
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
    peers: Peer[] = [],
    skill: SkillRef | null = null,
  ): SendResult {
    return this.#begin(target, agentFor(contract.chatAgent), intakeKey(draft), text, images, skill, {
      first: (t) => intakePrompt(contract, issues, t, peers),
      // A draft started before its target was grouped (or the group changed) hears about it on its next turn.
      hash: peers.length ? () => hashText(peersPrompt(peers)) : null,
      changedNote: `[The targets grouped with this repository have changed since your last reply; this replaces what you were told before.]\n${peersPrompt(peers)}`,
      readDirs: peers.map((p) => p.path),
    });
  }

  /** One ongoing, read-only conversation about the project, independent of its backlog. */
  sendProject(target: { name: string; path: string }, contract: TargetContract, text: string, images: PastedImage[] = [], skill: SkillRef | null = null): SendResult {
    return this.#begin(target, agentFor(contract.chatAgent), PROJECT_CHAT_KEY, text, images, skill, {
      first: projectPrompt,
      hash: null,
      changedNote: "",
    });
  }

  /** The digest of the owner's other projects, rebuilt for this turn. A failure here never stops a turn. */
  #reference(): Reference | undefined {
    try {
      return this.deps.reference?.();
    } catch {
      return undefined;
    }
  }

  #begin(
    target: { name: string; path: string },
    agent: AgentAdapter,
    chatKey: string,
    text: string,
    images: PastedImage[],
    skill: SkillRef | null,
    prompts: ChatPrompts,
  ): SendResult {
    const k = key(target.name, chatKey);
    if (this.#live.has(k)) return { ok: false, error: "the agent is still answering; wait or stop it" };
    const { imagesDir } = this.deps;
    if (images.length && !imagesDir) return { ok: false, error: "this server was started without a place for images" };

    // Taken before the first await, so two sends can't both start.
    const turn = { live: { startedAt: new Date().toISOString(), activity: [], text: "" } as ChatLive, proc: null as AgentProcess | null, stopped: false };
    this.#live.set(k, turn);
    const { store } = this.deps;
    const names = images.map((i) => storedName(randomUUID(), i));
    if (names.length) {
      mkdirSync(imagesDir!, { recursive: true });
      images.forEach((i, n) => writeFileSync(join(imagesDir!, names[n]!), i.data));
    }
    // The owner sees "/skill-folder text"; the agent gets the same plus where to read the skill.
    store.add({ target: target.name, issue: chatKey, role: "owner", text: withSkillMark(skill, text), images: names, issueHash: null, usage: null, error: null, warning: null });
    this.#changed(target.name, chatKey);
    const paths = names.map((n) => join(imagesDir!, n));
    void this.#turn(target, agent, chatKey, withImages(skill ? `${skillInstruction(skill)}\n\n${text}`.trim() : text, paths), paths.filter((p) => imageType(p)), prompts, turn).finally(() => {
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
    prompts: ChatPrompts,
    turn: { live: ChatLive; proc: AgentProcess | null; stopped: boolean },
  ) {
    const { store, executor, timeoutMs = 15 * 60_000 } = this.deps;
    const issueHash = prompts.hash ? prompts.hash() : null;
    // A session only continues in the agent that started it; another agent starts over with the first prompt.
    const saved = store.session(target.name, issue);
    const existing = saved?.agent === agent.name ? saved.sessionId : null;
    const sessionId = existing ?? randomUUID();
    let prompt = text;
    const reference = this.#reference();
    // The note rides in the first prompt only; the session remembers it.
    if (!existing) prompt = reference ? `${reference.note}\n\n${prompts.first(text)}` : prompts.first(text);
    else if (issueHash && store.lastAgentReply(target.name, issue)?.issueHash !== issueHash) {
      prompt = `${prompts.changedNote}\n\n${text}`;
    }
    const before = await dirtyFiles(target.path);
    const changed = coalesce(() => this.#changed(target.name, issue), 150);
    let result: { text: string; usage: Usage | null; ok: boolean; subtype: string } | null = null;
    let started = false;
    // The images folder is readable in every turn, so the agent can look back at earlier screenshots.
    const flags = agent.chatFlags({
      readDirs: [...(this.deps.imagesDir ? [this.deps.imagesDir] : []), ...(prompts.readDirs ?? []), ...(reference ? [reference.dir] : [])],
    });
    const proc = executor.start({ agent, cwd: target.path, prompt, sessionId, resume: !!existing, flags, attachments, session: "chat" });
    const parse = agent.parser(sessionId);
    turn.proc = proc;
    if (turn.stopped) proc.stop(2000);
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
   * Write and commit the new issues an intake reply proposes, one backlog commit per target and
   * only the new files. `folders` maps a target to the feature folder the owner chose instead of
   * the agent's. If a later target's commit fails, the earlier ones are taken back, so a proposal
   * lands everywhere or nowhere.
   */
  async applyIntake(own: FilingTarget, peers: FilingTarget[], draft: string, messageId: number, folders: Record<string, string> = {}): Promise<ApplyResult> {
    const { store, today = isoToday } = this.deps;
    const m = store.get(messageId);
    if (!m || m.target !== own.name || m.issue !== intakeKey(draft) || m.role !== "agent") return { ok: false, error: "no such reply in this draft" };
    const preview = intakePreviewOf(own, peers, m, today(), folders);
    if (!preview.ok) return { ok: false, error: preview.error };
    const byName = new Map([own, ...peers].map((t) => [t.name, t]));

    const done: { target: FilingTarget; commit: string; files: string[] }[] = [];
    for (const part of preview.parts) {
      const t = byName.get(part.target)!;
      const r = await commitNewFiles(t.path, t.contract, part.files);
      if (r.ok) {
        done.push({ target: t, commit: r.commit, files: r.files });
        continue;
      }
      const failed = await Promise.all(done.map((d) => takeBackCommit(d.target.path, d.commit, d.files)));
      const stuck = done.filter((_, i) => !failed[i]).map((d) => `${d.target.name} (${d.commit})`);
      return {
        ok: false,
        error: `${preview.parts.length > 1 ? `${part.target}: ` : ""}${r.error}${
          done.length ? (stuck.length ? `. Could not take back the commit(s) already made in ${stuck.join(", ")}; remove them by hand` : ". Nothing was filed in the other targets") : ""
        }`,
      };
    }
    const first = done.find((d) => d.target.name === own.name) ?? done[0]!;
    const label = done.length === 1 ? first.commit : done.map((d) => `${d.target.name} ${d.commit}`).join(", ");
    store.markApplied(m.id, label);
    this.#changed(own.name, m.issue);
    return {
      ok: true,
      commit: first.commit,
      files: first.files,
      ...(done.length > 1 ? { parts: done.map((d) => ({ target: d.target.name, commit: d.commit, files: d.files })) } : {}),
    };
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

/** One target's share of an intake proposal, in the folder it would go to now. */
export type PreviewPart = FiledPart & { feature: string };
export type IntakePreview = { ok: true; parts: PreviewPart[] } | { ok: false; error: string };

/**
 * What applying an intake reply would write now: the draft's own target first, then the others in
 * the order the agent listed them. `folders` overrides a target's proposed feature folder.
 */
export function intakePreviewOf(own: FilingTarget, peers: FilingTarget[], m: ChatMessage, today: string, folders: Record<string, string> = {}): IntakePreview {
  const peer = new Map(peers.map((p) => [p.name, p]));
  const parsed = parseIntake(m.text, knownStatuses(own.contract), (t) => (peer.has(t) ? knownStatuses(peer.get(t)!.contract) : undefined));
  if (!parsed) return { ok: false, error: "this reply has no proposal" };
  if (!parsed.ok) return { ok: false, error: `the proposal can't be applied: ${parsed.errors.join("; ")}` };
  if (m.appliedCommit) return { ok: false, error: `already applied in ${m.appliedCommit}` };

  const { proposal } = parsed;
  const wanted = [
    ...(proposal.newIssues.length ? [{ name: own.name, target: own as FilingTarget | undefined, feature: proposal.feature, newIssues: proposal.newIssues }] : []),
    ...proposal.also.map((p) => ({ name: p.target, target: peer.get(p.target), feature: p.feature, newIssues: p.newIssues })),
  ];
  const parts: FilingPart[] = [];
  for (const w of wanted) {
    if (!w.target) {
      const why =
        w.name === own.name
          ? "put this target's issues in feature and newIssues, not in also"
          : `"${w.name}" is not grouped with ${own.name}${peers.length ? `; the grouped targets are ${peers.map((p) => p.name).join(", ")}` : ", which has no grouped targets"}`;
      return { ok: false, error: `the proposal can't be applied: ${why}` };
    }
    const feature = (folders[w.target.name] ?? w.feature).trim();
    const folder = issueFolder(w.target.contract, feature);
    if (!folder.ok) return { ok: false, error: `${wanted.length > 1 ? `${w.target.name}: ` : ""}${folder.error}` };
    const dir = join(w.target.path, folder.dir);
    parts.push({ target: w.target.name, root: w.target.path, contract: w.target.contract, feature, newIssues: w.newIssues, siblings: existsSync(dir) ? readdirSync(dir) : [] });
  }
  const plan = planFiling({ parts, today });
  if (!plan.ok) return { ok: false, error: `the issues can't be written: ${plan.errors.join("; ")}` };
  return { ok: true, parts: plan.parts.map((p, i) => ({ ...p, feature: parts[i]!.feature })) };
}

/** Plan new issues in a feature folder as it is on disk now. */
export function planInFolder(
  targetPath: string,
  contract: TargetContract,
  feature: string,
  newIssues: Parameters<typeof planNewIssues>[0]["newIssues"],
  today: string,
): { ok: true; plan: Extract<NewIssuesPlan, { ok: true }>; feature: string } | { ok: false; error: string; feature?: string } {
  const folder = issueFolder(contract, feature);
  if (!folder.ok) return { ok: false, error: folder.error, feature };
  const dir = join(targetPath, folder.dir);
  const siblings = existsSync(dir) ? readdirSync(dir) : [];
  const plan = planNewIssues({ contract, feature, newIssues, today, siblings });
  if (!plan.ok) return { ok: false, error: `the issues can't be written: ${plan.errors.join("; ")}`, feature };
  return { ok: true, plan, feature };
}

/**
 * Undo a commit `commitNewFiles` made, while it is still the tip: the commit goes, its files go,
 * anything else staged stays. False when it could not be undone (someone committed since).
 */
export async function takeBackCommit(targetPath: string, sha: string, paths: string[]): Promise<boolean> {
  const head = await git(targetPath, ["rev-parse", "--short", "HEAD"]);
  if (!head.ok || head.out.trim() !== sha) return false;
  const back = await git(targetPath, ["reset", "-q", "--soft", "HEAD~1"]);
  if (!back.ok) return false;
  await git(targetPath, ["reset", "-q", "--", ...paths]);
  removeNewFiles(targetPath, paths);
  return true;
}

/** Delete files the factory just made, and the folders they leave empty (git doesn't track those). */
function removeNewFiles(targetPath: string, paths: string[]) {
  for (const p of paths) {
    rmSync(join(targetPath, p), { force: true });
    for (let dir = dirname(p); dir && dir !== "."; dir = dirname(dir)) {
      try {
        rmdirSync(join(targetPath, dir));
      } catch {
        break;
      }
    }
  }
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
    removeNewFiles(targetPath, paths);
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
