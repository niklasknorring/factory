import { join, relative } from "node:path";
import type { TargetContract } from "./contract.ts";
import { planNewIssues } from "./new-issue.ts";
import type { NewIssue } from "./triage-proposal.ts";

/**
 * Filing new issues in several targets from one prompt. Pure: the caller reads each target's
 * folder, and writes and commits what comes back.
 *
 * Each target numbers and words its issues by its own contract. The only thing that crosses a
 * target boundary is `blockedBy`: an issue that waits on a new issue elsewhere is written with the
 * waiting target's own `crossLink` status and "blocked by" line, pointing at the blocker's real
 * path. A target without `crossLink` has no such convention, so the factory refuses to invent one.
 */
export type FilingPart = {
  target: string;
  /** Absolute path of the target's root; a blocker's path is written relative to it. */
  root: string;
  contract: TargetContract;
  feature: string;
  newIssues: NewIssue[];
  /** File names already in the feature folder. */
  siblings: string[];
};

export type FiledPart = { target: string; dir: string; files: { path: string; text: string }[] };
export type FilingPlan = { ok: true; parts: FiledPart[] } | { ok: false; errors: string[] };

export function planFiling(o: { parts: FilingPart[]; today: string }): FilingPlan {
  const { today } = o;
  const parts = o.parts.filter((p) => p.newIssues.length > 0);
  const errors: string[] = [];
  const say = (part: FilingPart, msg: string) => errors.push(parts.length > 1 ? `${part.target}: ${msg}` : msg);

  // Pass 1: where every new issue will land. Names depend on slugs and order only.
  const where = new Map<string, { part: FilingPart; path: string }>();
  for (const part of parts) {
    const first = planNewIssues({ contract: part.contract, feature: part.feature, newIssues: part.newIssues, today, siblings: part.siblings });
    if (!first.ok) {
      first.errors.forEach((e) => say(part, e));
      continue;
    }
    part.newIssues.forEach((n, i) => {
      const k = refKey(part.target, n.slug);
      if (where.has(k)) say(part, `slug "${n.slug}" is used twice; blockedBy could not tell them apart`);
      else where.set(k, { part, path: first.files[i]!.path });
    });
  }
  if (errors.length) return { ok: false, errors };

  // Resolve blockers into the waiting target's own words.
  const waits = new Map<string, string[]>();
  const rewritten = parts.map((part) =>
    part.newIssues.map((n): NewIssue => {
      if (!n.blockedBy?.length) return n;
      const link = part.contract.crossLink;
      if (!link) {
        say(part, `"${n.slug}" waits on another target, but this target's factory.config.json has no "crossLink", so it has no way to write that`);
        return n;
      }
      const lines: string[] = [];
      for (const b of n.blockedBy) {
        const blocker = where.get(refKey(b.target, b.slug));
        if (b.target === part.target) say(part, `"${n.slug}" is blocked by an issue in its own target; use "Depends on" for that`);
        else if (!blocker) say(part, `"${n.slug}" is blocked by ${b.target}/${b.slug}, which is not among the issues being filed`);
        else {
          lines.push(link.blockedByLine.replaceAll("{path}", relative(part.root, join(blocker.part.root, blocker.path))));
          waits.set(refKey(part.target, n.slug), [...(waits.get(refKey(part.target, n.slug)) ?? []), refKey(b.target, b.slug)]);
        }
      }
      return { ...n, status: link.blockedStatus, body: `${lines.join("\n")}\n\n${n.body.trim()}` };
    }),
  );
  const cycle = findCycle(waits);
  if (cycle) errors.push(`these issues wait on each other: ${cycle.join(" → ")}`);
  if (errors.length) return { ok: false, errors };

  // Pass 2: the files, with the blocked wording in place.
  const filed: FiledPart[] = [];
  parts.forEach((part, i) => {
    const p = planNewIssues({ contract: part.contract, feature: part.feature, newIssues: rewritten[i]!, today, siblings: part.siblings });
    if (p.ok) filed.push({ target: part.target, dir: p.dir, files: p.files });
    else p.errors.forEach((e) => say(part, e));
  });
  return errors.length ? { ok: false, errors } : { ok: true, parts: filed };
}

const refKey = (target: string, slug: string) => `${target}/${slug}`;

/** A loop in "waits on" edges, as the keys along it, or null. */
function findCycle(edges: Map<string, string[]>): string[] | null {
  const state = new Map<string, "open" | "done">();
  const walk = (k: string, path: string[]): string[] | null => {
    if (state.get(k) === "done") return null;
    if (state.get(k) === "open") return [...path.slice(path.indexOf(k)), k];
    state.set(k, "open");
    for (const next of edges.get(k) ?? []) {
      const c = walk(next, [...path, k]);
      if (c) return c;
    }
    state.set(k, "done");
    return null;
  };
  for (const k of edges.keys()) {
    const c = walk(k, []);
    if (c) return c;
  }
  return null;
}
