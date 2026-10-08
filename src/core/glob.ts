import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export type GlobMatch = {
  /** Path relative to the root, with `/` separators. */
  path: string;
  /** What each `*` in a directory segment matched, in order. */
  dirCaptures: string[];
};

/**
 * Expand a relative glob where `*` matches within one path segment (no `**`).
 * Results are sorted by path so the backlog order never depends on the file system.
 */
export function expandGlob(root: string, pattern: string): GlobMatch[] {
  const segments = pattern.split("/").filter((s) => s !== "");
  const out: GlobMatch[] = [];

  const walk = (dir: string, rel: string[], i: number, caps: string[]) => {
    const seg = segments[i]!;
    const last = i === segments.length - 1;
    if (!seg.includes("*")) {
      const next = [...rel, seg];
      if (last) {
        if (isFile(join(dir, seg))) out.push({ path: next.join("/"), dirCaptures: caps });
      } else {
        walk(join(dir, seg), next, i + 1, caps);
      }
      return;
    }
    const re = segmentRegex(seg);
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!re.test(e.name) || e.name.startsWith(".")) continue;
      const next = [...rel, e.name];
      if (last) {
        if (e.isFile()) out.push({ path: next.join("/"), dirCaptures: caps });
      } else if (e.isDirectory()) {
        walk(join(dir, e.name), next, i + 1, [...caps, e.name]);
      }
    }
  };

  if (segments.length > 0) walk(root, [], 0, []);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** A glob segment as a regular expression; `*` matches within the segment. */
export function segmentRegex(seg: string): RegExp {
  const body = seg.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*");
  return new RegExp(`^${body}$`);
}

function isFile(p: string): boolean {
  return statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
}
