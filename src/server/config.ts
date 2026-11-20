import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { agentNames } from "../agents/registry.ts";

export type Target = { name: string; path: string };

/**
 * Targets that belong together (tree-cms and family-tree). An intake chat in one member can file
 * issues in the others. Membership is the machine's business, so it lives here, not in a contract.
 */
export type TargetGroup = { name: string; targets: string[] };

export type FactoryConfig = {
  host: string;
  port: number;
  /** Absolute; run history and raw agent streams live here. */
  dataDir: string;
  targets: Target[];
  /** Optional; none means no target can file into another. */
  groups?: TargetGroup[];
  /** Absolute; where "New project" puts a folder unless told otherwise. Unset: the folder holding the factory. */
  projectsDir?: string;
  /** Per agent, the executable plus leading args; agents not named here use their default (`claude`, `copilot`). */
  agents?: Partial<Record<string, string[]>>;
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

  const projectsDir = r.projectsDir;
  if (projectsDir !== undefined && (typeof projectsDir !== "string" || !isAbsolute(projectsDir))) {
    errors.push(`projectsDir must be an absolute path, got ${JSON.stringify(projectsDir)}`);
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

  const groups: TargetGroup[] = [];
  if (r.groups !== undefined) {
    if (!Array.isArray(r.groups)) {
      errors.push('groups must be an array, e.g. [{ "name": "tree", "targets": ["family-tree", "tree-cms"] }]');
    } else {
      const names = new Set(targets.map((t) => t.name));
      const seen = new Set<string>();
      r.groups.forEach((g, i) => {
        const at = `groups[${i}]`;
        const { name, targets: members } = (typeof g === "object" && g !== null ? g : {}) as Record<string, unknown>;
        if (typeof name !== "string" || name === "") errors.push(`${at}.name must be a non-empty string`);
        else if (seen.has(name)) errors.push(`${at}.name "${name}" is used twice`);
        else seen.add(name);
        if (!Array.isArray(members) || members.length < 2 || !members.every((m) => typeof m === "string")) {
          errors.push(`${at}.targets must list at least two target names`);
          return;
        }
        for (const m of members) if (!names.has(m)) errors.push(`${at}.targets: "${m}" is not a target`);
        if (new Set(members).size !== members.length) errors.push(`${at}.targets names a target twice`);
        if (typeof name === "string") groups.push({ name, targets: members as string[] });
      });
    }
  }

  const agents: FactoryConfig["agents"] = {};
  if (r.agents !== undefined) {
    if (typeof r.agents !== "object" || r.agents === null || Array.isArray(r.agents)) {
      errors.push("agents must be an object, e.g. { \"copilot\": { \"command\": [\"/usr/local/bin/copilot\"] } }");
    } else {
      for (const [name, a] of Object.entries(r.agents as Record<string, unknown>)) {
        if (!agentNames().includes(name)) {
          errors.push(`agents.${name}: unknown agent; known ones are ${agentNames().join(", ")}`);
          continue;
        }
        const command = (a as Record<string, unknown> | null)?.command;
        if (!Array.isArray(command) || command.length === 0 || !command.every((c) => typeof c === "string" && c !== "")) {
          errors.push(`agents.${name}.command must be a non-empty array of strings, e.g. ["${name}"]`);
          continue;
        }
        agents[name] = command as string[];
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    config: {
      host: host as string,
      port: port as number,
      dataDir: resolve(baseDir, dataDir as string),
      targets,
      groups,
      agents,
      ...(typeof projectsDir === "string" ? { projectsDir } : {}),
    },
  };
}

/** The other targets in any group `name` belongs to, in config order. */
export function peersOf(config: Pick<FactoryConfig, "targets" | "groups">, name: string): Target[] {
  const linked = new Set((config.groups ?? []).filter((g) => g.targets.includes(name)).flatMap((g) => g.targets));
  linked.delete(name);
  return config.targets.filter((t) => linked.has(t.name));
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
