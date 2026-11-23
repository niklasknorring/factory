/** Skills every target gets from onboarding: the issue loop leans on `tdd`, intake and triage on the rest. */
export const BUNDLED_SKILLS = ["tdd", "to-issues", "triage", "diagnose", "grill-me"];
/** The skill the run loop itself executes; it is not something to pick for a chat. */
export const LOOP_SKILL = "issue-loop";
/** Where installed skills go. Every agent the factory drives reads this folder. */
export const SKILLS_DIR = ".claude/skills";

export type SkillSource = { owner: string; repo: string; ref: string | null; subdir: string };

const NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * A GitHub repo, or a folder inside one, as the owner would paste it from the address bar:
 * `https://github.com/o/r`, `.../tree/<branch>/<folder>`, `.../blob/<branch>/<folder>/SKILL.md`, or `o/r`.
 * A branch name with a slash can't be told from a folder, so the first segment after `tree` is the branch.
 */
export function parseSkillSource(input: string): { ok: true; source: SkillSource } | { ok: false; error: string } {
  const bad = { ok: false as const, error: "Paste a GitHub link, like https://github.com/owner/repo, or owner/repo." };
  let text = input.trim();
  if (!text) return bad;
  text = text.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  if (/^github\.com\//i.test(text)) text = text.slice("github.com/".length);
  else if (/^[a-z0-9.-]+\.[a-z]{2,}\//i.test(text)) return { ok: false, error: "Only GitHub links work here. Download the skill and put it in .claude/skills/ by hand otherwise." };
  const parts = text.split(/[?#]/)[0]!.split("/").filter(Boolean);
  if (parts.length < 2) return bad;
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/, "");
  if (!NAME.test(owner) || !NAME.test(repo)) return bad;
  let ref: string | null = null;
  let rest: string[] = [];
  if (parts.length > 2) {
    if ((parts[2] !== "tree" && parts[2] !== "blob") || parts.length < 4) return bad;
    ref = parts[3]!;
    rest = parts.slice(4);
  }
  if (parts[2] === "blob" && /^SKILL\.md$/i.test(rest.at(-1) ?? "")) rest.pop();
  if (rest.some((s) => s === ".." || s === ".")) return bad;
  if (ref !== null && !/^[A-Za-z0-9_.\-]+$/.test(ref)) return bad;
  return { ok: true, source: { owner, repo, ref, subdir: rest.join("/") } };
}

export const sourceText = (s: SkillSource) => `${s.owner}/${s.repo}${s.ref ? `@${s.ref}` : ""}${s.subdir ? `/${s.subdir}` : ""}`;

/** A folder name that is safe to create under the skills folder. */
export const isSkillDirName = (s: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s);

/**
 * `name` and `description` from a SKILL.md's front matter. Handles plain, quoted and folded (`>-`) values
 * at the top level, which is all skills use; nested keys such as `hooks:` are ignored.
 */
export function parseSkillFrontmatter(text: string): { name: string | null; description: string | null } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.replace(/^﻿/, ""));
  const out: { name: string | null; description: string | null } = { name: null, description: null };
  if (!m) return out;
  const lines = m[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^(name|description):\s*(.*)$/.exec(lines[i]!);
    if (!kv) continue;
    const key = kv[1] as "name" | "description";
    let value = kv[2]!.trim();
    if (/^[>|][+-]?$/.test(value)) {
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]!) || lines[i + 1]!.trim() === "")) block.push(lines[++i]!.trim());
      value = block.filter(Boolean).join(" ");
    } else if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    out[key] = value || null;
  }
  return out;
}

export type SkillRef = { dir: string; name: string; path: string };

/** What a chat agent is told when the owner picks a skill for a message. */
export function skillInstruction(skill: SkillRef): string {
  return `[The owner chose the skill "${skill.name}" for this message. Read ${skill.path}/SKILL.md first and follow it where it applies, reading the files it points to as it says. This chat is read-only: don't run the skill's scripts or change files; use the skill for how to think about the work and what to propose.]`;
}

/** The owner's message as stored and shown: the skill's folder name as a slash command, then the text. */
export const withSkillMark = (skill: SkillRef | null, text: string) => (skill ? `/${skill.dir}${text ? ` ${text}` : ""}` : text);
