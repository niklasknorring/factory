import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type StartOptions = {
  /** The target repo; the agent runs here so the target's skills, CLAUDE.md, settings and hooks load. */
  cwd: string;
  prompt: string;
  sessionId: string;
  /** Continue `sessionId` (a correction) instead of starting it. */
  resume?: boolean;
  /** Extra flags from the loop (budget, permissions, setting sources); see `agentFlags`. */
  flags?: string[];
  /**
   * What kind of session this is, exported as FACTORY_SESSION to the agent and its hooks, so the
   * target can decide what its hooks do in each (e.g. skip heavy Stop hooks in a read-only chat).
   */
  session: "run" | "chat";
};

export type Exit = { code: number | null; signal: string | null; stderr: string; spawnError?: string };

export type AgentProcess = {
  /** stream-json lines as they arrive. Ends when the process closes stdout. */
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
}

const STDERR_CAP = 20_000;

/**
 * Runs Claude Code headless on this machine. `command` is the executable plus any leading args,
 * so tests can pass `[node, fake-claude.mjs]`.
 */
export function localExecutor(command: string[] = ["claude"]): Executor {
  return {
    start({ cwd, prompt, sessionId, resume, flags = [], session }) {
      const [bin, ...pre] = command;
      const args = [...pre, "-p", prompt, "--output-format", "stream-json", "--verbose", resume ? "--resume" : "--session-id", sessionId, ...flags];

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
