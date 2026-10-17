import type { TargetContract } from "./contract.ts";
import { segmentRegex } from "./glob.ts";
import { newIssueFiles, parseNewIssues, SLUG, type NewIssue } from "./triage-proposal.ts";

/**
 * New issues written from the UI: the intake chat's proposal and the quick form. Where they go is
 * read from the contract's backlog glob, never assumed: its one wildcard folder segment is the
 * feature, and the file name must match its last segment.
 *
 *   ```factory-intake
 *   { "feature": "ci-failures", "newIssues": [{ "slug": "...", "title": "...", "status": "...", "body": "..." }] }
 *   ```
 *
 * When the draft's target is grouped with others, the proposal may also file in them. `also` holds
 * one part per other target, and an issue there (or here) can name issues in other parts it waits on:
 *
 *   { "feature": "...", "newIssues": [...],
 *     "also": [{ "target": "tree-cms", "feature": "...", "newIssues": [{ ..., "blockedBy": [{ "target": "family-tree", "slug": "..." }] }] }] }
 *
 * `feature` and `newIssues` may be left out when all the work is in the other targets.
 */
export type IntakePart = { feature: string; newIssues: NewIssue[] };
export type OtherPart = IntakePart & { target: string };
export type IntakeProposal = IntakePart & { also: OtherPart[] };
export type IntakeResult = { ok: true; proposal: IntakeProposal } | { ok: false; errors: string[] };

const BLOCK = /```factory-intake[ \t]*\r?\n([\s\S]*?)\r?\n```/g;

/** null when the reply has no intake block. */
export function parseIntake(text: string, statuses: string[], statusesFor: (target: string) => string[] | undefined = () => undefined): IntakeResult | null {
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
  const newIssues = parseNewIssues(raw.newIssues, statuses, errors);
  const also: OtherPart[] = [];
  if (raw.also !== undefined && !Array.isArray(raw.also)) errors.push("also must be a list of parts, one per other target");
  const seen = new Set<string>();
  for (const [k, p] of (Array.isArray(raw.also) ? raw.also : []).entries()) {
    const where = `also[${k}]`;
    const before = errors.length;
    if (typeof p?.target !== "string" || !p.target) errors.push(`${where}.target must name a target`);
    else if (seen.has(p.target)) errors.push(`${where}.target "${p.target}" appears twice; put its issues in one part`);
    else seen.add(p.target);
    if (typeof p?.feature !== "string" || !SLUG.test(p.feature)) errors.push(`${where}.feature must be a kebab-case folder name`);
    const issues = parseNewIssues(p?.newIssues, statusesFor(p?.target) ?? statuses, errors);
    if (errors.length === before && issues.length === 0) errors.push(`${where}.newIssues must hold at least one issue`);
    if (errors.length === before) also.push({ target: p.target, feature: p.feature, newIssues: issues });
  }
  // The draft's own part may be empty when everything is filed elsewhere.
  const own = newIssues.length > 0 || also.length === 0;
  if (own && (typeof raw.feature !== "string" || !SLUG.test(raw.feature))) errors.push("feature must be a kebab-case folder name");
  if (!errors.length && newIssues.length === 0 && also.length === 0) errors.push("newIssues must hold at least one issue");
  return errors.length ? { ok: false, errors } : { ok: true, proposal: { feature: own ? raw.feature : "", newIssues, also } };
}

export type Folder = { ok: true; dir: string } | { ok: false; error: string };

/** The folder (relative, ending in "/") that issues of `feature` live in, from the backlog glob. */
export function issueFolder(contract: TargetContract, feature: string): Folder {
  const segments = contract.backlog.split("/").filter(Boolean);
  const dirs = segments.slice(0, -1);
  const wild = dirs.flatMap((s, i) => (s.includes("*") ? [i] : []));
  if (wild.length > 1) return { ok: false, error: `the backlog pattern "${contract.backlog}" has more than one wildcard folder, so a new issue's folder can't be chosen` };
  if (wild.length === 1) {
    const i = wild[0]!;
    if (!SLUG.test(feature)) return { ok: false, error: "the feature must be a kebab-case folder name" };
    if (!segmentRegex(dirs[i]!).test(feature)) return { ok: false, error: `"${feature}" doesn't match "${dirs[i]}" in the backlog pattern` };
    dirs[i] = feature;
  }
  return { ok: true, dir: dirs.length ? `${dirs.join("/")}/` : "" };
}

export type NewIssuesPlan = { ok: true; dir: string; files: { path: string; text: string }[] } | { ok: false; errors: string[] };

/** What creating `newIssues` in `feature` would write. Pure; `siblings` are the file names already in that folder. */
export function planNewIssues(o: {
  contract: TargetContract;
  feature: string;
  newIssues: NewIssue[];
  today: string;
  siblings: string[];
}): NewIssuesPlan {
  const folder = issueFolder(o.contract, o.feature);
  if (!folder.ok) return { ok: false, errors: [folder.error] };
  const errors: string[] = [];
  const files = newIssueFiles({ dir: folder.dir, contract: o.contract, newIssues: o.newIssues, today: o.today, siblings: o.siblings, errors });
  const last = segmentRegex(o.contract.backlog.split("/").filter(Boolean).at(-1)!);
  for (const f of files) {
    const name = f.path.slice(folder.dir.length);
    if (!last.test(name)) errors.push(`${name} doesn't match the backlog pattern "${o.contract.backlog}"`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, dir: folder.dir, files };
}

/** "Fix the CI's flaky combos test!" → "fix-the-ci-s-flaky-combos-test". */
export function slugOf(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}
