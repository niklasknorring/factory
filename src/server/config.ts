import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

export type Target = { name: string; path: string };

export type FactoryConfig = {
  host: string;
  port: number;
  /** Absolute; run history and raw agent streams live here. */
  dataDir: string;
  targets: Target[];
};

export type ConfigResult =
  | { ok: true; config: FactoryConfig }
  | { ok: false; errors: string[] };

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** The factory starts agents that write to disk; it must never listen beyond this machine. */
export function isLoopback(host: string): boolean {
  return LOOPBACK.has(host);
}

/** Parse and validate the factory's own config. Collects every problem rather than stopping at the first. */
export function parseConfig(text: string, baseDir: string): ConfigResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`not valid JSON: ${(e as Error).message}`] };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["top level must be an object"] };
  }
  const r = raw as Record<string, unknown>;
  const errors: string[] = [];

  const host = r.host ?? "127.0.0.1";
  if (typeof host !== "string" || !isLoopback(host)) {
    errors.push(`host must be a loopback address (127.0.0.1, ::1, localhost), got ${JSON.stringify(host)}`);
  }

  const port = r.port ?? 4700;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push(`port must be an integer 1–65535, got ${JSON.stringify(port)}`);
  }

  const dataDir = r.dataDir ?? "data";
  if (typeof dataDir !== "string" || dataDir === "") {
    errors.push("dataDir must be a non-empty string");
  }

  const targets: Target[] = [];
  if (!Array.isArray(r.targets)) {
    errors.push("targets must be an array");
  } else {
    const seen = new Set<string>();
    r.targets.forEach((t, i) => {
      const at = `targets[${i}]`;
      if (typeof t !== "object" || t === null) {
        errors.push(`${at} must be an object`);
        return;
      }
      const { name, path } = t as Record<string, unknown>;
      if (typeof name !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(name)) {
        errors.push(`${at}.name must be a simple identifier, got ${JSON.stringify(name)}`);
      } else if (seen.has(name)) {
        errors.push(`${at}.name "${name}" is used twice`);
      } else {
        seen.add(name);
      }
      if (typeof path !== "string" || !isAbsolute(path)) {
        errors.push(`${at}.path must be an absolute path, got ${JSON.stringify(path)}`);
      }
      if (typeof name === "string" && typeof path === "string") targets.push({ name, path });
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    config: {
      host: host as string,
      port: port as number,
      dataDir: resolve(baseDir, dataDir as string),
      targets,
    },
  };
}

export function loadConfig(file: string): ConfigResult {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { ok: false, errors: [`cannot read ${file}; copy factory.example.json to factory.json`] };
  }
  return parseConfig(text, resolve(file, ".."));
}
