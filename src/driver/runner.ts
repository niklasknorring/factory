import { randomUUID } from "node:crypto";
import type { PlannedIssue } from "../core/backlog.ts";
import type { TargetContract } from "../core/contract.ts";
import type { Target } from "../server/config.ts";
import { coalesce, type EventBus } from "../server/events.ts";
import type { AgentProcess, Executor } from "./executor.ts";
import { commitsSince, stashAll } from "./git.ts";
import { preflight as realPreflight, type PreflightResult } from "./preflight.ts";
import { parseStreamLine, type AgentEvent } from "./stream.ts";
import type { Run, TraceStore } from "./trace.ts";

export type StartRequest = { target: Target; contract: TargetContract; issue: PlannedIssue; loop?: string };

export type StartResult =
  | { ok: true; run: Run; finished: Promise<Run> }
  /** `run` is present when the refusal came from preflight (it is recorded); absent for a busy target. */
  | { ok: false; reasons: string[]; dirty?: string[]; run?: Run };

type Active = { runId: string; proc?: AgentProcess; stopping: boolean };

export type RunnerDeps = {
  trace: TraceStore;
  executor: Executor;
  bus?: EventBus;
  preflight?: (targetPath: string, issuePath: string, branch: string) => Promise<PreflightResult>;
  /** How long a stopped agent gets between SIGTERM and SIGKILL. */
  stopGraceMs?: number;
};

/**
 * Drives one agent run per target: preflight, then the agent, closing the run from the agent's
 * result and exit code, or cleaning up after a stop. Later issues add verify, correction and escalation.
 */
export class Runner {
  #active = new Map<string, Active>();

  constructor(private deps: RunnerDeps) {}

  isActive(target: string): boolean {
    return this.#active.has(target);
  }

  async start(req: StartRequest): Promise<StartResult> {
    const { trace, executor, bus } = this.deps;
    const loopName = req.loop ?? "issue";
    const loop = req.contract.loops[loopName];
    if (!loop) return { ok: false, reasons: [`the contract has no loop named "${loopName}"`] };
    // Take the lock before the first await, so two clicks can never both get through.
    if (this.#active.has(req.target.name)) return { ok: false, reasons: [`a run is already active on ${req.target.name}`] };

    const prompt = loop.command.replaceAll("{path}", req.issue.path);
    const run = trace.createRun({
      id: randomUUID(),
      target: req.target.name,
      issue: req.issue.path,
      loop: loopName,
      prompt,
      sessionId: randomUUID(),
    });
    const active: Active = { runId: run.id, stopping: false };
    this.#active.set(req.target.name, active);
    const changed = coalesce(() => bus?.publish({ type: "run-changed", runId: run.id, target: run.target }), 100);
    const release = () => {
      this.#active.delete(req.target.name);
      changed.cancel();
      bus?.publish({ type: "run-changed", runId: run.id, target: run.target });
    };

    // Preflight.
    const pf = trace.startPhase(run.id, "preflight");
    changed();
    let check: PreflightResult;
    try {
      check = await (this.deps.preflight ?? realPreflight)(req.target.path, req.issue.path, req.contract.branch);
    } catch (e) {
      check = { ok: false, reasons: [`preflight crashed: ${(e as Error).message}`] };
    }
    if (!check.ok) {
      trace.endPhase(pf, "failed");
      trace.finishRun(run.id, { status: "failed", error: `preflight: ${check.reasons.join("; ")}` });
      release();
      return { ok: false, reasons: check.reasons, ...(check.dirty ? { dirty: check.dirty } : {}), run: trace.getRun(run.id)! };
    }
    trace.endPhase(pf, "done");
    trace.setHeadAtStart(run.id, check.head);
    const head = check.head;

    // Agent.
    const finished = (async (): Promise<Run> => {
      const phase = trace.startPhase(run.id, "agent");
      changed();
      let result: Extract<AgentEvent, { kind: "result" }> | undefined;
      try {
        const proc = executor.start({
          cwd: req.target.path,
          prompt,
          sessionId: run.sessionId,
          ...(loop.maxBudgetUsd !== undefined ? { maxBudgetUsd: loop.maxBudgetUsd } : {}),
        });
        active.proc = proc;
        if (active.stopping) proc.stop(this.deps.stopGraceMs);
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

        if (active.stopping) {
          // Leave the tree clean: park leftovers in a named stash, keep the agent's commits.
          const stash = await stashAll(req.target.path, `factory/${run.id}`);
          const commits = await commitsSince(req.target.path, head);
          trace.endPhase(phase, "aborted");
          trace.finishRun(run.id, {
            status: "aborted",
            costUsd: result?.costUsd ?? null,
            turns: result?.turns ?? null,
            error: stash.error ? `stopped by the owner; stashing failed: ${stash.error}` : "stopped by the owner",
            stash: stash.stashed,
            commits,
          });
        } else {
          const ok = result?.ok === true && exit.code === 0;
          trace.endPhase(phase, ok ? "done" : "failed");
          trace.finishRun(run.id, {
            status: ok ? "done" : "failed",
            costUsd: result?.costUsd ?? null,
            turns: result?.turns ?? null,
            error: ok ? null : failureReason(result, exit),
            commits: await commitsSince(req.target.path, head),
          });
        }
      } catch (e) {
        trace.endPhase(phase, "failed");
        trace.finishRun(run.id, { status: "failed", costUsd: result?.costUsd ?? null, error: `driver error: ${(e as Error).message}` });
      } finally {
        release();
      }
      return trace.getRun(run.id)!;
    })();

    return { ok: true, run: trace.getRun(run.id)!, finished };
  }

  /** Ask a running run to stop. Cleanup happens when the agent's process has exited. */
  stop(runId: string): boolean {
    for (const a of this.#active.values()) {
      if (a.runId !== runId) continue;
      a.stopping = true;
      a.proc?.stop(this.deps.stopGraceMs);
      return true;
    }
    return false;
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
