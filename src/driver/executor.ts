import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type StartOptions = {
  /** The target repo; the agent runs here so the target's skills, CLAUDE.md, settings and hooks load. */
  cwd: string;
  prompt: string;
  sessionId: string;
  maxBudgetUsd?: number;
};

export type Exit = { code: number | null; signal: string | null; stderr: string; spawnError?: string };

export type AgentProcess = {
  /** stream-json lines as they arrive. Ends when the process closes stdout. */
  lines: AsyncIterable<string>;
  exited: Promise<Exit>;
  stop(): void;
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
    start({ cwd, prompt, sessionId, maxBudgetUsd }) {
      const [bin, ...pre] = command;
      const args = [...pre, "-p", prompt, "--output-format", "stream-json", "--verbose", "--session-id", sessionId];
      if (maxBudgetUsd !== undefined) args.push("--max-budget-usd", String(maxBudgetUsd));

      // detached: the agent gets its own process group, so stop() can end its children too.
      const child = spawn(bin!, args, { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });

      let stderr = "";
      child.stderr.on("data", (d: Buffer) => {
        if (stderr.length < STDERR_CAP) stderr += d.toString();
      });

      const exited = new Promise<Exit>((resolve) => {
        child.on("error", (e) => resolve({ code: null, signal: null, stderr, spawnError: e.message }));
        child.on("close", (code, signal) => resolve({ code, signal, stderr }));
      });

      return {
        lines: createInterface({ input: child.stdout, crlfDelay: Infinity }),
        exited,
        stop() {
          if (child.pid === undefined || child.exitCode !== null) return;
          try {
            process.kill(-child.pid, "SIGTERM");
          } catch {
            child.kill("SIGTERM");
          }
        },
      };
    },
  };
}
