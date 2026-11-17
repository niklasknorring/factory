import type { LoopSpec } from "../core/contract.ts";
import type { Reference } from "../core/portfolio.ts";
import type { LimitsReading } from "../core/limits.ts";
import type { UsageUnit } from "../core/usage.ts";
import type { AgentEvent } from "./events.ts";

export type LaunchOptions = {
  prompt: string;
  sessionId: string;
  /** Continue `sessionId` (a correction, a later chat turn) instead of starting it. */
  resume: boolean;
  /** Image files for the prompt. Agents that read paths from the prompt text ignore these. */
  attachments?: string[];
};

export type AgentProfileOptions = {
  models: readonly { value: string; label: string }[];
  efforts: readonly string[];
  toolPresets: readonly {
    id: string;
    label: string;
    description: string;
    allowedTools: readonly string[];
    disallowedTools: readonly string[];
  }[];
};

/**
 * Everything the factory needs to know about one coding agent's CLI. The driver, gates, drain,
 * triage and UI only see these, never a CLI's own flags or output format.
 */
export interface AgentAdapter {
  /** As written in a loop's `agent` field and in factory.json's `agents`. */
  readonly name: string;
  /** For people: "Claude Code". */
  readonly label: string;
  /** The executable when factory.json doesn't name one. */
  readonly defaultCommand: string[];
  readonly usageUnit: UsageUnit;
  /** Choices shown when configuring this agent's per-loop profile. */
  readonly profileOptions: AgentProfileOptions;
  readonly capabilities: {
    /** Runs Stop hooks after its final result, so the time until exit is its own phase. */
    stopHook: boolean;
  };
  /** Arguments after the executable: prompt, output format, session. */
  args(o: LaunchOptions): string[];
  /**
   * A loop's options as flags, for every run of it (agent and corrections). With a `reference` the
   * agent may read that folder and is told what it is; agents that can't be told leave it out.
   */
  loopFlags(loop: LoopSpec, reference?: Reference): string[];
  /** Flags that make a chat turn read-only. `readDirs` are extra folders it may read (pasted images). */
  chatFlags(o: { readDirs: string[] }): string[];
  /** What is wrong with a loop for this agent; `at` names the loop in messages. */
  checkLoop(loop: LoopSpec, at: string): string[];
  /** A parser for one process's output, line by line. Fresh per process: some formats need state. */
  parser(sessionId: string): (line: string) => AgentEvent[];
  /**
   * Where the provider's quota (session, weekly, monthly limits) comes from: `limits` events in the
   * agent's own output, or a command the driver runs and whose stdout `parse` reads. Data only: the
   * UI bundles adapters, so they can't spawn anything themselves.
   */
  readonly limits:
    | { from: "stream"; source: string }
    | { from: "command"; source: string; command: string[]; parse(stdout: string): LimitsReading | null };
}
