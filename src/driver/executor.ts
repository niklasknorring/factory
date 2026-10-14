import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import type { AgentAdapter } from "../agents/types.ts";

export type StartOptions = {
  /** Which CLI to start; it builds the arguments. */
  agent: AgentAdapter;
  /** The target repo; the agent runs here so the target's skills, instructions, settings and hooks load. */
  cwd: string;
  prompt: string;
  sessionId: string;
  /** Continue `sessionId` (a correction) instead of starting it. */
  resume?: boolean;
  /** Extra flags: the loop's options or a chat's read-only set, from the adapter. */
  flags?: string[];
  /** Image files for the prompt; see `LaunchOptions.attachments`. */
  attachments?: string[];
  /**
   * What kind of session this is, exported as FACTORY_SESSION to the agent and its hooks, so the
   * target can decide what its hooks do in each (e.g. skip heavy Stop hooks in a read-only chat).
   */
  session: "run" | "chat";
};

export type Exit = { code: number | null; signal: string | null; stderr: string; spawnError?: string };

export type AgentProcess = {
  /** Output lines as they arrive, in the agent's own format. Ends when the process closes stdout. */
  lines: AsyncIterable<string>;
  exited: Promise<Exit>;
  /** The agent's process (and process-group) id. */
  pid: number | undefined;
  /** SIGTERM to the whole process group, SIGKILL after `graceMs` if anything is still alive. */
  stop(graceMs?: number): void;
};

/** Where an agent runs. Only `local` exists; a cloud executor must fit the same shape (issues 17–18). */
export interface Executor {
  start(o: StartOptions): AgentProcess;
  /** Why `agent` can't be started here, or null when its program is there. Optional: fakes skip it. */
  unavailable?(agent: AgentAdapter): string | null;
}

const STDERR_CAP = 20_000;

/** Per agent name, the executable plus any leading args. */
export type AgentCommands = Partial<Record<string, string[]>>;

/**
 * Runs a coding agent headless on this machine. `commands` names each agent's executable (plus any
 * leading args); an agent without one uses its default. A single array is used for every agent,
 * so tests can pass `[node, fake-claude.mjs]`.
 */
export function localExecutor(commands: string[] | AgentCommands = {}): Executor {
  const commandFor = (agent: AgentAdapter) => (Array.isArray(commands) ? commands : (commands[agent.name] ?? agent.defaultCommand));
  return {
    unavailable(agent) {
      const bin = commandFor(agent)[0]!;
      if (findExecutable(bin)) return null;
      return `${agent.label} is not installed: "${bin}" is not on PATH. Install it, or set agents.${agent.name}.command in factory.json`;
    },
    start({ agent, cwd, prompt, sessionId, resume = false, flags = [], attachments, session }) {
      const command = commandFor(agent);
      const [bin, ...pre] = command;
      const args = [...pre, ...agent.args({ prompt, sessionId, resume, ...(attachments ? { attachments } : {}) }), ...flags];

      // detached: the agent gets its own process group, so stop() can end its children too.
      const child = spawn(bin!, args, {
        cwd,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, FACTORY_SESSION: session },
      });

      let stderr = "";
      child.stderr.on("data", (d: Buffer) => {
        if (stderr.length < STDERR_CAP) stderr += d.toString();
      });

      const exited = new Promise<Exit>((resolve) => {
        child.on("error", (e) => resolve({ code: null, signal: null, stderr, spawnError: e.message }));
        child.on("close", (code, signal) => resolve({ code, signal, stderr }));
      });

      const signalGroup = (sig: NodeJS.Signals) => {
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, sig);
        } catch {
          // Group already gone.
        }
      };

      return {
        lines: createInterface({ input: child.stdout, crlfDelay: Infinity }),
        exited,
        pid: child.pid,
        stop(graceMs = 5000) {
          signalGroup("SIGTERM");
          // Children (a dev server, a test run) may outlive the agent; the group kill gets them too.
          const t = setTimeout(() => signalGroup("SIGKILL"), graceMs);
          t.unref();
        },
      };
    },
  };
}

/** The executable `bin` names (a path, or a name looked up on PATH), without running it. */
export function findExecutable(bin: string, path = process.env.PATH ?? ""): string | null {
  const candidates = bin.includes("/") ? [bin] : path.split(delimiter).filter(Boolean).map((d) => join(d, bin));
  for (const c of candidates) {
    if (bin.includes("/") && !isAbsolute(c)) continue;
    try {
      if (!statSync(c).isFile()) continue;
      accessSync(c, constants.X_OK);
      return c;
    } catch {
      // Not here.
    }
  }
  return null;
}
