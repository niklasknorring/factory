import { basename } from "node:path";
import { parseConfig } from "../server/config.ts";

export type RegisterResult =
  | { ok: true; text: string; name: string; changed: boolean }
  | { ok: false; error: string };

const DEFAULT_CONFIG = { host: "127.0.0.1", port: 4700, dataDir: "data", targets: [] as { name: string; path: string }[] };

/** A target name the config accepts, from a directory name. */
export function nameFor(path: string): string {
  const n = basename(path).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "");
  return n || "target";
}

/**
 * Add a target to factory.json's text (null when the file doesn't exist yet). Idempotent: the same
 * path again is a no-op. The same name for another path gets a numeric suffix. Other keys stay as written.
 */
export function registerTarget(current: string | null, path: string, wanted?: string): RegisterResult {
  let config: Record<string, any>;
  if (current === null) config = structuredClone(DEFAULT_CONFIG);
  else {
    try {
      config = JSON.parse(current);
    } catch (e) {
      return { ok: false, error: `factory.json is not valid JSON: ${(e as Error).message}` };
    }
    if (typeof config !== "object" || config === null || Array.isArray(config)) return { ok: false, error: "factory.json must be an object" };
    if (config.targets === undefined) config.targets = [];
    if (!Array.isArray(config.targets)) return { ok: false, error: "factory.json targets must be an array" };
  }

  const targets = config.targets as { name: string; path: string }[];
  const same = targets.find((t) => t.path === path);
  if (same) return { ok: true, text: current ?? "", name: same.name, changed: false };

  const base = wanted ?? nameFor(path);
  let name = base;
  for (let i = 2; targets.some((t) => t.name === name); i++) name = `${base}-${i}`;
  targets.push({ name, path });

  const text = JSON.stringify(config, null, 2) + "\n";
  const check = parseConfig(text, "/");
  if (!check.ok) return { ok: false, error: check.errors.join("; ") };
  return { ok: true, text, name, changed: true };
}
