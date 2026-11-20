import { existsSync, mkdirSync, readlinkSync, realpathSync, symlinkSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONTRACT_FILE } from "../core/contract.ts";
import { detect } from "./detect.ts";

export type Candidate = {
  path: string;
  /** Why it can't be onboarded, or null when it can. */
  skip: "factory" | "missing" | "inside-other-repo" | "registered" | null;
  /** Already has a contract: onboarding only fills gaps. */
  hasContract: boolean;
};

/**
 * Which of the given folders (a VS Code workspace's folders, Claude's extra working directories)
 * are projects waiting to be onboarded. The factory itself, folders that don't exist, packages
 * inside someone else's repo and targets already in factory.json are skipped, with the reason.
 */
export function candidates(dirs: string[], factoryRoot: string, registeredPaths: string[]): Candidate[] {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const factory = real(factoryRoot);
  const registered = new Set(registeredPaths.map(real));
  return [...new Set(dirs.map(real))].map((path) => {
    const hasContract = existsSync(join(path, CONTRACT_FILE));
    if (path === factory) return { path, skip: "factory", hasContract };
    if (!existsSync(path)) return { path, skip: "missing", hasContract };
    if (registered.has(path)) return { path, skip: "registered", hasContract };
    if (detect(path).git.insideRepoAt) return { path, skip: "inside-other-repo", hasContract };
    return { path, skip: null, hasContract };
  });
}

export type InstallResult = { ok: true; link: string; changed: boolean } | { ok: false; error: string };

/** Skills a session can run from any folder once linked into the user's skills. */
export const GLOBAL_SKILLS = ["onboard", "bootstrap"];

/** Link a factory skill (default `onboard`) into the user's skills, so `/onboard` works from whichever folder a session starts in. */
export function installSkill(home: string, factoryRoot: string, skill = "onboard"): InstallResult {
  const source = join(factoryRoot, ".agents/skills", skill);
  const link = join(home, ".claude/skills", skill);
  if (lstatOrNull(link)) {
    try {
      if (realpathSync(link) === realpathSync(source)) return { ok: true, link, changed: false };
    } catch {
      /* dangling link: report below */
    }
    return { ok: false, error: `${link} already exists and is not the factory's ${skill} skill (${safeLink(link)}); remove it and retry` };
  }
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(source, link);
  return { ok: true, link, changed: true };
}

function lstatOrNull(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

function safeLink(p: string): string {
  try {
    return `-> ${readlinkSync(p)}`;
  } catch {
    return "not a link";
  }
}
