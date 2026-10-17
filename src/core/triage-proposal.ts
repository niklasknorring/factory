import type { TargetContract } from "./contract.ts";
import { appendComment, setStatus } from "./issue-writer.ts";

/**
 * The triage chat's proposal (agent proposes, code disposes): a reply may end with
 *
 *   ```factory-triage
 *   { "note": "...", "status": "ready-for-agent", "body": "...", "newIssues": [...] }
 *   ```
 *
 * Nothing in it is applied until the owner clicks Apply, and then only through `planProposal`,
 * which keeps the status line and the Comments section in the factory's hands.
 */
/** A new issue in another target of the same filing, named by that target and the issue's slug. */
export type BlockerRef = { target: string; slug: string };

export type NewIssue = {
  slug: string;
  title: string;
  status: string;
  body: string;
  /** Intake only: issues in other targets, filed in the same go, that must be done first. */
  blockedBy?: BlockerRef[];
};

export type Proposal = {
  /** What was decided, in a sentence or two. Becomes a dated comment on the issue. */
  note: string;
  status?: string;
  /** The issue's full new text above its Comments section. */
  body?: string;
  newIssues: NewIssue[];
};

export type ProposalResult = { ok: true; proposal: Proposal } | { ok: false; errors: string[] };

const BLOCK = /```factory-triage[ \t]*\r?\n([\s\S]*?)\r?\n```/g;
const ANY_BLOCK = /```factory-(?:triage|intake)[ \t]*\r?\n([\s\S]*?)\r?\n```/g;

/** The reply's text without its proposal blocks, for showing as prose. */
export function withoutProposal(text: string): string {
  return text.replace(ANY_BLOCK, "").trim();
}

const ISSUE_KEYS = ["slug", "title", "status", "body", "blockedBy"];

export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Validate a proposal's `newIssues` list; problems go into `errors`. Undefined is an empty list. */
export function parseNewIssues(list: unknown, statuses: string[], errors: string[]): NewIssue[] {
  const out: NewIssue[] = [];
  if (list !== undefined && !Array.isArray(list)) errors.push("newIssues must be a list");
  for (const [k, n] of (Array.isArray(list) ? list : []).entries()) {
    const where = `newIssues[${k}]`;
    const before = errors.length;
    // A key the factory doesn't know is a decision it would silently drop (a "repo" that files nowhere else).
    for (const key of typeof n === "object" && n !== null ? Object.keys(n) : []) {
      if (!ISSUE_KEYS.includes(key)) {
        errors.push(`${where} has an unknown key "${key}"; an issue for another target goes in an "also" part, not a key on the issue`);
      }
    }
    if (typeof n?.slug !== "string" || !SLUG.test(n.slug)) errors.push(`${where}.slug must be kebab-case`);
    if (typeof n?.title !== "string" || !n.title.trim() || n.title.includes("\n")) errors.push(`${where}.title must be one line`);
    if (typeof n?.status !== "string" || !statuses.includes(n.status)) errors.push(`${where}.status must be one of ${statuses.join(", ")}`);
    if (typeof n?.body !== "string") errors.push(`${where}.body must be markdown`);
    let blockedBy: BlockerRef[] | undefined;
    if (n?.blockedBy !== undefined) {
      const ok = Array.isArray(n.blockedBy) && n.blockedBy.every((b: any) => typeof b?.target === "string" && b.target !== "" && typeof b?.slug === "string" && SLUG.test(b.slug));
      if (ok) blockedBy = n.blockedBy.map((b: BlockerRef) => ({ target: b.target, slug: b.slug }));
      else errors.push(`${where}.blockedBy must be a list of { "target": "<name>", "slug": "<kebab-case>" }`);
    }
    if (errors.length === before) out.push({ slug: n.slug, title: n.title.trim(), status: n.status, body: n.body, ...(blockedBy?.length ? { blockedBy } : {}) });
  }
  return out;
}

/**
 * The files for new issues in folder `dir` (ending in "/" or ""), numbered after the highest number
 * among `siblings`. Each must have a status line the contract reads back; problems go into `errors`.
 */
export function newIssueFiles(o: {
  dir: string;
  contract: TargetContract;
  newIssues: NewIssue[];
  today: string;
  siblings: string[];
  errors: string[];
}): { path: string; text: string }[] {
  const { dir, contract, today } = o;
  let next = Math.max(0, ...o.siblings.map((f) => Number(/^(\d+)-/.exec(f)?.[1] ?? 0))) + 1;
  const files = o.newIssues.map((n) => {
    const name = `${String(next++).padStart(2, "0")}-${n.slug}.md`;
    const fmt = n.status === contract.status.done ? contract.status.format.dated : contract.status.format.plain;
    const line = fmt.replaceAll("{status}", n.status).replaceAll("{date}", today);
    return { path: `${dir}${name}`, text: `# ${n.title}\n\n${line}\n\n${n.body.trim()}\n`.replace(/\n{3,}$/, "\n") };
  });
  for (const f of files) {
    const header = f.text.slice(0, f.text.search(/^## /m) === -1 ? f.text.length : f.text.search(/^## /m));
    if (contract.status.pattern.exec(header)?.[1] === undefined) o.errors.push(`${f.path} would have no status line the contract can read`);
  }
  return files;
}

/** null when the reply has no proposal block. */
export function parseProposal(text: string, statuses: string[]): ProposalResult | null {
  const blocks = [...text.matchAll(BLOCK)];
  if (blocks.length === 0) return null;
  let raw: any;
  try {
    raw = JSON.parse(blocks.at(-1)![1]!);
  } catch (e) {
    return { ok: false, errors: [`the proposal is not valid JSON: ${(e as Error).message}`] };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, errors: ["the proposal must be a JSON object"] };

  const errors: string[] = [];
  const known = (s: unknown, where: string) => {
    if (typeof s !== "string" || !statuses.includes(s)) errors.push(`${where} must be one of ${statuses.join(", ")}`);
  };
  if (typeof raw.note !== "string" || !raw.note.trim()) errors.push("note must say what was decided");
  if (raw.status !== undefined) known(raw.status, "status");
  if (raw.body !== undefined && (typeof raw.body !== "string" || !raw.body.trim())) errors.push("body must be the issue's new text");
  const newIssues = parseNewIssues(raw.newIssues, statuses, errors);
  if (newIssues.some((n) => n.blockedBy)) errors.push("blockedBy is for intake proposals, which can file in several targets");
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    proposal: {
      note: raw.note.trim(),
      ...(raw.status !== undefined ? { status: raw.status } : {}),
      ...(raw.body !== undefined ? { body: raw.body } : {}),
      newIssues,
    },
  };
}

export type Plan = { ok: true; issueText: string; newFiles: { path: string; text: string }[] } | { ok: false; errors: string[] };

/**
 * What applying `proposal` would write. Pure; the caller writes and commits.
 * - A body replaces everything above Comments, but the current status line is kept (a status
 *   change only comes from `status`), and Comments are kept byte for byte.
 * - New issues go next to this one, numbered after the highest number in that folder.
 * - The note, and the names of new issues, become one dated comment.
 */
export function planProposal(o: {
  current: string;
  issuePath: string;
  contract: TargetContract;
  proposal: Proposal;
  today: string;
  /** File names in the issue's folder. */
  siblings: string[];
}): Plan {
  const { current, issuePath, contract, proposal, today } = o;
  const errors: string[] = [];
  let text = current;

  if (proposal.body !== undefined) {
    const { above, comments } = splitComments(current, contract);
    let body = proposal.body.replace(/\s+$/, "");
    if (splitComments(body, contract).comments) errors.push(`body must stop before "${contract.comments}"; comments are added by the factory`);
    const now = statusLine(above, contract);
    const proposed = statusLine(body, contract);
    if (!proposed) errors.push("body must keep the issue's status line");
    else if (now) body = body.slice(0, proposed.start) + now.line + body.slice(proposed.end);
    text = comments ? `${body}\n\n${comments}` : `${body}\n`;
  }
  if (errors.length) return { ok: false, errors };

  const dir = issuePath.includes("/") ? issuePath.slice(0, issuePath.lastIndexOf("/") + 1) : "";
  const newFiles = newIssueFiles({ dir, contract, newIssues: proposal.newIssues, today, siblings: o.siblings, errors });

  try {
    if (proposal.status) text = setStatus(text, contract, proposal.status, today);
    const made = newFiles.length ? `\n\nNew issues: ${newFiles.map((f) => f.path.slice(dir.length)).join(", ")}.` : "";
    text = appendComment(text, contract, `Triage chat: ${proposal.note}${made}`, today);
  } catch (e) {
    errors.push((e as Error).message);
  }
  return errors.length ? { ok: false, errors } : { ok: true, issueText: text, newFiles };
}

function splitComments(text: string, contract: TargetContract): { above: string; comments: string } {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => l.trim() === contract.comments);
  if (i === -1) return { above: text, comments: "" };
  return { above: lines.slice(0, i).join("\n"), comments: lines.slice(i).join("\n") };
}

function statusLine(text: string, contract: TargetContract): { line: string; start: number; end: number } | null {
  const h = text.search(/^## /m);
  const header = text.slice(0, h === -1 ? text.length : h);
  const m = new RegExp(contract.status.pattern.source, "md").exec(header);
  if (!m?.indices) return null;
  const [start, end] = m.indices[0]!;
  return { line: m[0], start, end };
}
