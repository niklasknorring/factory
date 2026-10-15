import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { agentFor, agentLabel, agentNames } from "../agents/registry.ts";
import type { LimitsReading } from "../core/limits.ts";
import type { Usage } from "../core/usage.ts";
import type { TraceStore } from "./trace.ts";

/** What the factory's own runs used inside one quota window. */
export type WindowSpend = { windowId: string; usage: Usage | null; runs: number };

/** One agent's quota as the rail shows it. */
export type AgentLimitsView = {
  agent: string;
  label: string;
  /** Where the reading came from, for people: "GitHub (gh api)". */
  source: string;
  reading: LimitsReading | null;
  /** When the reading was taken, ISO. */
  at: string | null;
  error: string | null;
  spend: WindowSpend[];
};

type Entry = { reading: LimitsReading; at: string };
type Fetched = { entry: Entry | null; error: string | null; fetchedAt: number };

export type RunCommand = (command: string[]) => Promise<string>;

/** How many recent runs `seed` looks through for a reading. */
const SEED_RUNS = 40;

/**
 * The latest quota reading per agent. Stream agents (Claude) report it inside every run and chat
 * turn, so the runner and the chat note each one; at start-up the newest raw run logs seed it.
 * Command agents (Copilot) are asked on demand, at most once per `cacheMs`.
 */
export class LimitsBoard {
  #latest = new Map<string, Entry>();
  #fetched = new Map<string, Fetched>();
  #pending = new Map<string, Promise<Fetched>>();

  constructor(
    private deps: { trace?: TraceStore; run?: RunCommand; now?: () => Date; cacheMs?: number } = {},
  ) {}

  #now = () => (this.deps.now ?? (() => new Date()))();

  /** A reading from an agent's output. An older one never replaces a newer one. */
  note(agent: string, reading: LimitsReading, at: string = this.#now().toISOString()) {
    const prev = this.#latest.get(agent);
    if (!prev || prev.at <= at) this.#latest.set(agent, { reading, at });
  }

  /** Fill in stream agents from the newest raw run logs, so the rail has a reading before the next run. */
  seed() {
    const { trace } = this.deps;
    if (!trace) return;
    for (const run of trace.recentRuns(SEED_RUNS)) {
      const adapter = agentFor(run.agent);
      if (adapter.limits.from !== "stream" || this.#latest.has(adapter.name)) continue;
      const file = trace.rawPath(run.id);
      if (!existsSync(file)) continue;
      const parse = adapter.parser(run.sessionId);
      const lines = readFileSync(file, "utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]!.includes("rate_limit")) continue;
        const ev = parse(lines[i]!).find((e) => e.kind === "limits");
        if (ev?.kind === "limits") {
          this.note(adapter.name, ev.reading, statSync(file).mtime.toISOString());
          break;
        }
      }
    }
  }

  async view(): Promise<AgentLimitsView[]> {
    return Promise.all(
      agentNames().map(async (name): Promise<AgentLimitsView> => {
        const adapter = agentFor(name);
        let entry: Entry | null = this.#latest.get(name) ?? null;
        let error: string | null = null;
        if (adapter.limits.from === "command") {
          const f = await this.#fetch(name, adapter.limits.command, adapter.limits.parse);
          entry = f.entry;
          error = f.error;
        }
        return {
          agent: name,
          label: agentLabel(name),
          source: adapter.limits.source,
          reading: entry?.reading ?? null,
          at: entry?.at ?? null,
          error,
          spend: entry ? this.#spend(name, entry.reading) : [],
        };
      }),
    );
  }

  #spend(agent: string, reading: LimitsReading): WindowSpend[] {
    const { trace } = this.deps;
    if (!trace) return [];
    return reading.windows.flatMap((w) => {
      if (!w.resetsAt || !w.lengthMs) return [];
      const since = new Date(Date.parse(w.resetsAt) - w.lengthMs).toISOString();
      return [{ windowId: w.id, ...trace.usageSince(agent, since) }];
    });
  }

  async #fetch(agent: string, command: string[], parse: (stdout: string) => LimitsReading | null): Promise<Fetched> {
    const cached = this.#fetched.get(agent);
    if (cached && Date.now() - cached.fetchedAt < (this.deps.cacheMs ?? 60_000)) return cached;
    let p = this.#pending.get(agent);
    if (!p) {
      p = (async (): Promise<Fetched> => {
        const fetchedAt = Date.now();
        try {
          const reading = parse(await (this.deps.run ?? runCommand)(command));
          return reading
            ? { entry: { reading, at: this.#now().toISOString() }, error: null, fetchedAt }
            : { entry: null, error: `${command.join(" ")} answered something the factory can't read.`, fetchedAt };
        } catch (err) {
          return { entry: null, error: commandError(command, err), fetchedAt };
        }
      })();
      this.#pending.set(agent, p);
    }
    const f = await p;
    this.#pending.delete(agent);
    this.#fetched.set(agent, f);
    return f;
  }
}

const runCommand: RunCommand = (command) =>
  new Promise((resolve, reject) => {
    execFile(command[0]!, command.slice(1), { timeout: 10_000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr: String(stderr) }));
      else resolve(String(stdout));
    });
  });

function commandError(command: string[], err: unknown): string {
  const e = err as { code?: unknown; stderr?: string; message?: string };
  if (e.code === "ENOENT") return `${command[0]} is not installed. Install it and log in to see this agent's limits.`;
  const detail = (e.stderr || e.message || String(err)).trim().split("\n")[0];
  return `${command.join(" ")} failed: ${detail}. Check that ${command[0]} is logged in.`;
}
