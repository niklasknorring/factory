import { randomUUID } from "node:crypto";
import type { PlannedIssue } from "../core/backlog.ts";
import type { TargetContract } from "../core/contract.ts";
import type { Target } from "../server/config.ts";
import { coalesce, type EventBus } from "../server/events.ts";
import type { Executor } from "./executor.ts";
import { parseStreamLine, type AgentEvent } from "./stream.ts";
import type { Run, TraceStore } from "./trace.ts";

export type StartRequest = { target: Target; contract: TargetContract; issue: PlannedIssue; loop?: string };

/**
 * Drives one agent run: record it, stream every event into the trace, and close the run from the
 * agent's result and exit code. Later issues add preflight, verify, correction and escalation phases.
 */
export class Runner {
  #active = new Map<string, Promise<Run>>();

  constructor(
    private deps: { trace: TraceStore; executor: Executor; bus?: EventBus },
  ) {}

  isActive(target: string): boolean {
    return this.#active.has(target);
  }

  /** Starts a run and returns it at once; `finished` settles when the agent is done. */
  start(req: StartRequest): { run: Run; finished: Promise<Run> } {
    const { trace, executor, bus } = this.deps;
    const loopName = req.loop ?? "issue";
    const loop = req.contract.loops[loopName];
    if (!loop) throw new Error(`the contract has no loop named "${loopName}"`);
    if (this.#active.has(req.target.name)) throw new Error(`a run is already active on ${req.target.name}`);

    const prompt = loop.command.replaceAll("{path}", req.issue.path);
    const run = trace.createRun({
      id: randomUUID(),
      target: req.target.name,
      issue: req.issue.path,
      loop: loopName,
      prompt,
      sessionId: randomUUID(),
    });
    const changed = coalesce(() => bus?.publish({ type: "run-changed", runId: run.id, target: run.target }), 100);
    changed();

    const finished = (async (): Promise<Run> => {
      const phase = trace.startPhase(run.id, "agent");
      let result: Extract<AgentEvent, { kind: "result" }> | undefined;
      try {
        const proc = executor.start({
          cwd: req.target.path,
          prompt,
          sessionId: run.sessionId,
          ...(loop.maxBudgetUsd !== undefined ? { maxBudgetUsd: loop.maxBudgetUsd } : {}),
        });
        for await (const line of proc.lines) {
          if (!line.trim()) continue;
          trace.appendRaw(run.id, line);
          for (const ev of parseStreamLine(line)) {
            trace.addEvent(run.id, phase, ev);
            if (ev.kind === "result") result = ev;
          }
          changed();
        }
        const exit = await proc.exited;
        const ok = result?.ok === true && exit.code === 0;
        trace.endPhase(phase, ok ? "done" : "failed");
        trace.finishRun(run.id, {
          status: ok ? "done" : "failed",
          costUsd: result?.costUsd ?? null,
          turns: result?.turns ?? null,
          error: ok ? null : failureReason(result, exit),
        });
      } catch (e) {
        trace.endPhase(phase, "failed");
        trace.finishRun(run.id, { status: "failed", costUsd: result?.costUsd ?? null, error: `driver error: ${(e as Error).message}` });
      } finally {
        this.#active.delete(req.target.name);
        changed.cancel();
        bus?.publish({ type: "run-changed", runId: run.id, target: run.target });
      }
      return trace.getRun(run.id)!;
    })();

    this.#active.set(req.target.name, finished);
    return { run, finished };
  }
}

function failureReason(
  result: Extract<AgentEvent, { kind: "result" }> | undefined,
  exit: { code: number | null; signal: string | null; stderr: string; spawnError?: string },
): string {
  if (exit.spawnError) return `could not start the agent: ${exit.spawnError}`;
  const tail = exit.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300);
  if (result && !result.ok) return `agent ended with ${result.subtype}${tail ? `: ${tail}` : ""}`;
  if (!result) return `agent exited (${exit.signal ?? `code ${exit.code}`}) without a result${tail ? `: ${tail}` : ""}`;
  return `agent exited with code ${exit.code}${tail ? `: ${tail}` : ""}`;
}
