import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PlannedIssue } from "../core/backlog.ts";
import { agentFor } from "../agents/registry.ts";
import type { AgentAdapter } from "../agents/types.ts";
import type { AgentEvent } from "../agents/events.ts";
import type { LoopSpec, TargetContract } from "../core/contract.ts";
import { addUsage, type Usage } from "../core/usage.ts";
import { appendComment, setStatus } from "../core/issue-writer.ts";
import type { Reference } from "../core/portfolio.ts";
import { correctionPrompt, nextStep, type GateResult } from "../core/runflow.ts";
import type { Target } from "../server/config.ts";
import { coalesce, type EventBus } from "../server/events.ts";
import type { AgentProcess, Executor } from "./executor.ts";
import { verify as realVerify, type Verification, type VerifyInput } from "./gates.ts";
import { commitsSince, git, stashAll } from "./git.ts";
import { preflight as realPreflight, type PreflightResult } from "./preflight.ts";
import type { LimitsBoard } from "./limits.ts";
import type { PhaseName, Run, TraceStore } from "./trace.ts";

export type StartRequest = { target: Target; contract: TargetContract; issue: PlannedIssue; loop?: string };

export type StartResult =
  | { ok: true; run: Run; finished: Promise<Run> }
  /** `run` is present when the refusal came from preflight (it is recorded); absent for a busy target. */
  | { ok: false; reasons: string[]; dirty?: string[]; run?: Run };

type Active = {
  runId: string;
  proc?: AgentProcess;
  stopping: boolean;
  timedOut: boolean;
  /** When the agent last printed anything; null outside agent work. */
  lastOutputAt: number | null;
  stalled: boolean;
};

/** What only the live runner knows about a run (not stored). */
export type LiveState = { lastOutputAt: string | null; stalled: boolean; stallSeconds: number };
type Result = Extract<AgentEvent, { kind: "result" }>;
type AgentOutcome = { result: Result | undefined; exit: { code: number | null; signal: string | null; stderr: string; spawnError?: string } };

export type RunnerDeps = {
  trace: TraceStore;
  executor: Executor;
  bus?: EventBus;
  preflight?: (targetPath: string, issuePath: string, branch: string) => Promise<PreflightResult>;
  verify?: (v: VerifyInput) => Promise<Verification>;
  /** How long a stopped agent gets between SIGTERM and SIGKILL. */
  stopGraceMs?: number;
  /** For dates written into issue files. */
  today?: () => string;
  /** How often to look for a stalled agent. */
  stallCheckMs?: number;
  /** Gets the quota readings agents report mid-run. */
  limits?: LimitsBoard;
  /** Rebuilds and returns the digest of the owner's other projects, for the agent to read. */
  reference?: () => Reference;
};

/**
 * One run per target: preflight → agent → verify → (correct → verify) → record, or escalate.
 * The agent's report is a claim; only the verifier's gates decide the outcome ("code disposes").
 */
export class Runner {
  #active = new Map<string, Active>();

  constructor(private deps: RunnerDeps) {}

  isActive(target: string): boolean {
    return this.#active.has(target);
  }

  async start(req: StartRequest): Promise<StartResult> {
    const { trace, bus } = this.deps;
    const loopName = req.loop ?? "issue";
    const loop = req.contract.loops[loopName];
    if (!loop) return { ok: false, reasons: [`the contract has no loop named "${loopName}"`] };
    // Take the lock before the first await, so two clicks can never both get through.
    if (this.#active.has(req.target.name)) return { ok: false, reasons: [`a run is already active on ${req.target.name}`] };

    const prompt = loop.command.replaceAll("{path}", req.issue.path);
    const agent = agentFor(loop.agent);
    const run = trace.createRun({
      id: randomUUID(),
      target: req.target.name,
      issue: req.issue.path,
      loop: loopName,
      agent: agent.name,
      prompt,
      sessionId: randomUUID(),
    });
    const active: Active = { runId: run.id, stopping: false, timedOut: false, lastOutputAt: null, stalled: false };
    this.#active.set(req.target.name, active);
    const changed = coalesce(() => bus?.publish({ type: "run-changed", runId: run.id, target: run.target }), 100);
    const release = () => {
      this.#active.delete(req.target.name);
      this.#stallSeconds.delete(run.id);
      changed.cancel();
      bus?.publish({ type: "run-changed", runId: run.id, target: run.target });
    };

    const pf = trace.startPhase(run.id, "preflight");
    changed();
    let check: PreflightResult;
    try {
      check = await (this.deps.preflight ?? realPreflight)(req.target.path, req.issue.path, req.contract.branch);
    } catch (e) {
      check = { ok: false, reasons: [`preflight crashed: ${(e as Error).message}`] };
    }
    const missing = this.deps.executor.unavailable?.(agent);
    if (missing) check = check.ok ? { ok: false, reasons: [missing] } : { ...check, reasons: [...check.reasons, missing] };
    if (!check.ok) {
      trace.endPhase(pf, "failed");
      trace.finishRun(run.id, { status: "failed", error: `preflight: ${check.reasons.join("; ")}` });
      release();
      return { ok: false, reasons: check.reasons, ...(check.dirty ? { dirty: check.dirty } : {}), run: trace.getRun(run.id)! };
    }
    trace.endPhase(pf, "done");
    trace.setHeadAtStart(run.id, check.head);

    const ctx: RunCtx = { req, run, loop, agent, head: check.head, active, changed, usage: null, turns: null };

    // The whole run, agent start to last check, gets loop.timeoutSeconds; then it is stopped like a manual stop.
    const timeout = setTimeout(() => {
      active.timedOut = true;
      this.stop(run.id);
    }, loop.timeoutSeconds * 1000);
    // Flag (never kill) an agent that has gone quiet; flip back when it speaks again.
    const stallWatch = setInterval(() => {
      const stalled = active.lastOutputAt !== null && Date.now() - active.lastOutputAt > loop.stallSeconds * 1000;
      if (stalled !== active.stalled) {
        active.stalled = stalled;
        changed();
      }
      // Look at least twice per stall window, at most every 5 s.
    }, this.deps.stallCheckMs ?? Math.min(5000, loop.stallSeconds * 500));

    const finished = this.#drive(ctx)
      .catch((e) => {
        trace.finishRun(run.id, { status: "failed", usage: ctx.usage, error: `driver error: ${(e as Error).message}` });
      })
      .finally(() => {
        clearTimeout(timeout);
        clearInterval(stallWatch);
        release();
      })
      .then(() => trace.getRun(run.id)!);

    return { ok: true, run: trace.getRun(run.id)!, finished };
  }

  liveState(runId: string): LiveState | null {
    for (const a of this.#active.values()) {
      if (a.runId !== runId) continue;
      return {
        lastOutputAt: a.lastOutputAt === null ? null : new Date(a.lastOutputAt).toISOString(),
        stalled: a.stalled,
        stallSeconds: this.#stallSeconds.get(runId) ?? 600,
      };
    }
    return null;
  }

  #stallSeconds = new Map<string, number>();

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

  async #drive(ctx: RunCtx): Promise<void> {
    const { trace } = this.deps;
    const { req, run } = ctx;

    let outcome = await this.#agentPhase(ctx, "agent", run.prompt, false);
    if (ctx.active.stopping) return this.#abort(ctx);
    if (!agentOk(outcome)) {
      trace.finishRun(run.id, { status: "failed", usage: ctx.usage, turns: ctx.turns, error: failureReason(outcome), commits: await commitsSince(req.target.path, ctx.head) });
      return;
    }

    for (let corrections = 0; ; ) {
      const v = await this.#verifyPhase(ctx, corrections, outcome.result?.text ?? "");
      // The timeout (or a stop) can land while the gate command runs.
      if (ctx.active.stopping) return this.#abort(ctx);
      const failed = v.results.filter((g) => !g.passed);
      const permissionBlocker =
        ctx.agent.name === "copilot" &&
        v.envelope?.issue === req.issue.path &&
        v.envelope.outcome === "escalated" &&
        (outcome.result?.permissionDenials ?? []).some((d) => d.tool === "create" || d.tool === "edit" || d.tool === "write") &&
        failed.some((g) => g.name === "status_is" || g.name === "question_written")
          ? v.envelope.question?.trim()
          : undefined;
      if (permissionBlocker) return this.#escalate(ctx, failed, permissionBlocker);
      const step = nextStep({ verified: v.results.every((g) => g.passed), outcome: v.envelope?.outcome ?? null, corrections });

      if (step.do === "record") {
        trace.finishRun(run.id, {
          status: step.status,
          usage: ctx.usage,
          turns: ctx.turns,
          error: step.status === "escalated" ? `escalated by the agent: ${v.envelope?.question ?? "see the issue's comments"}` : null,
          commits: await commitsSince(req.target.path, ctx.head),
        });
        return;
      }
      if (step.do === "escalate") return this.#escalate(ctx, failed);

      corrections++;
      outcome = await this.#agentPhase(ctx, "correct", correctionPrompt(req.issue.path, v.results.filter((g) => !g.passed)), true);
      if (ctx.active.stopping) return this.#abort(ctx);
      // A correction that crashes still gets verified: the gates will fail and the run escalates.
    }
  }

  /**
   * One agent session (or a correction of it). For agents that run Stop hooks, everything after the
   * final result until the process exits is the target's Stop hook, which can take long; it gets its own phase.
   */
  /** The digest of the owner's other projects, rebuilt for this phase. A failure here never stops a run. */
  #reference(): Reference | undefined {
    try {
      return this.deps.reference?.();
    } catch {
      return undefined;
    }
  }

  async #agentPhase(ctx: RunCtx, name: PhaseName, prompt: string, resume: boolean): Promise<AgentOutcome> {
    const { trace, executor } = this.deps;
    this.#stallSeconds.set(ctx.run.id, ctx.loop.stallSeconds);
    const agentPhase = trace.startPhase(ctx.run.id, name);
    let phase = agentPhase;
    let tailPhase: number | null = null;
    ctx.active.lastOutputAt = Date.now();
    ctx.changed();
    let result: Result | undefined;
    const proc = executor.start({
      agent: ctx.agent,
      cwd: ctx.req.target.path,
      prompt,
      sessionId: ctx.run.sessionId,
      resume,
      flags: ctx.agent.loopFlags(ctx.loop, this.#reference()),
      session: "run",
    });
    const parse = ctx.agent.parser(ctx.run.sessionId);
    ctx.active.proc = proc;
    if (ctx.active.stopping) proc.stop(this.deps.stopGraceMs);
    for await (const line of proc.lines) {
      if (!line.trim()) continue;
      if (tailPhase === null) ctx.active.lastOutputAt = Date.now();
      trace.appendRaw(ctx.run.id, line);
      for (const ev of parse(line)) {
        trace.addEvent(ctx.run.id, phase, ev);
        if (ev.kind === "limits") this.deps.limits?.note(ctx.agent.name, ev.reading);
        if (ev.kind === "result" && result === undefined) result = ev;
        if (ev.kind === "result" && tailPhase === null && ctx.agent.capabilities.stopHook) {
          trace.endPhase(agentPhase, ev.ok ? "done" : "failed");
          tailPhase = phase = trace.startPhase(ctx.run.id, "stop-hook");
          // A quiet Stop hook is expected, not a stall.
          ctx.active.lastOutputAt = null;
          ctx.active.stalled = false;
        }
      }
      ctx.changed();
    }
    const exit = await proc.exited;
    ctx.active.proc = undefined;
    ctx.active.lastOutputAt = null;
    ctx.active.stalled = false;
    // Usage and turns accumulate over the agent and its corrections.
    ctx.usage = addUsage(ctx.usage, result?.usage ?? null);
    if (result?.turns != null) ctx.turns = (ctx.turns ?? 0) + result.turns;
    const outcome = { result, exit };
    const ended = ctx.active.stopping ? "aborted" : agentOk(outcome) ? "done" : "failed";
    // Without a result the agent phase is still open; with one, the Stop hook phase is.
    trace.endPhase(tailPhase ?? agentPhase, ended);
    return outcome;
  }

  async #verifyPhase(ctx: RunCtx, attempt: number, finalText: string): Promise<Verification> {
    const { trace } = this.deps;
    const phase = trace.startPhase(ctx.run.id, "verify");
    ctx.changed();
    const v = await (this.deps.verify ?? realVerify)({
      targetPath: ctx.req.target.path,
      contract: ctx.req.contract,
      loop: ctx.loop,
      issuePath: ctx.req.issue.path,
      headAtStart: ctx.head,
      finalText,
    });
    for (const g of v.results) trace.addGateResult(ctx.run.id, phase, attempt, g);
    trace.endPhase(phase, v.results.every((g) => g.passed) ? "done" : "failed");
    ctx.changed();
    return v;
  }

  /** The factory escalates: park leftovers, mark the issue, say why, commit only that file. */
  async #escalate(ctx: RunCtx, failed: GateResult[], permissionBlocker?: string): Promise<void> {
    const { trace } = this.deps;
    const { req, run } = ctx;
    const phase = trace.startPhase(run.id, "escalate");
    ctx.changed();
    const cwd = req.target.path;
    const stash = await stashAll(cwd, `factory/${run.id}`);
    const today = (this.deps.today ?? isoDate)();
    const status = req.contract.status.escalated[0]!;
    const problems: string[] = [];
    try {
      const file = join(cwd, req.issue.path);
      let text = readFileSync(file, "utf8");
      text = setStatus(text, req.contract, status, today);
      text = appendComment(
        text,
        req.contract,
        [
          permissionBlocker
            ? `Escalated by the factory (run ${run.id}): the agent could not write its escalation after a permission denial.`
            : `Escalated by the factory (run ${run.id}): the agent's work did not pass verification after one correction.`,
          ...(permissionBlocker ? ["", `Agent's blocker: ${permissionBlocker}`] : []),
          "",
          ...failed.map((g) => `- ${g.name}: ${g.detail.split("\n")[0]}`),
          ...(stash.stashed ? ["", `Uncommitted work is in the stash "${stash.stashed}".`] : []),
        ].join("\n"),
        today,
      );
      writeFileSync(file, text);
      const add = await git(cwd, ["add", "--", req.issue.path]);
      const commit = add.ok
        ? await git(cwd, ["commit", "-q", "-m", `${req.contract.backlogCommitPrefix} escalate ${req.issue.path}`, "--", req.issue.path])
        : add;
      if (!commit.ok) problems.push(`committing the escalation failed: ${commit.error}`);
    } catch (e) {
      problems.push(`writing the escalation failed: ${(e as Error).message}`);
    }
    if (stash.error) problems.push(`stashing failed: ${stash.error}`);
    trace.endPhase(phase, problems.length ? "failed" : "done");
    trace.finishRun(run.id, {
      status: "escalated",
      usage: ctx.usage,
      turns: ctx.turns,
      error: [
        permissionBlocker
          ? "escalated by the factory: agent could not write after a permission denial; see the issue's comments"
          : `escalated by the factory: ${failed.map((g) => g.name).join(", ")} failed`,
        ...problems,
      ].join("; "),
      stash: stash.stashed,
      commits: await commitsSince(cwd, ctx.head),
    });
  }

  async #abort(ctx: RunCtx): Promise<void> {
    const { trace } = this.deps;
    // Leave the tree clean: park leftovers in a named stash, keep the agent's commits.
    const stash = await stashAll(ctx.req.target.path, `factory/${ctx.run.id}`);
    const why = ctx.active.timedOut ? `timed out after ${ctx.loop.timeoutSeconds} s` : "stopped by the owner";
    trace.finishRun(ctx.run.id, {
      status: ctx.active.timedOut ? "timed-out" : "aborted",
      usage: ctx.usage,
      turns: ctx.turns,
      error: stash.error ? `${why}; stashing failed: ${stash.error}` : why,
      stash: stash.stashed,
      commits: await commitsSince(ctx.req.target.path, ctx.head),
    });
  }
}

type RunCtx = {
  req: StartRequest;
  run: Run;
  loop: LoopSpec;
  agent: AgentAdapter;
  head: string;
  active: Active;
  changed: ReturnType<typeof coalesce>;
  usage: Usage | null;
  turns: number | null;
};

const agentOk = (o: AgentOutcome) => o.result?.ok === true && o.exit.code === 0;

function isoDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function failureReason({ result, exit }: AgentOutcome): string {
  if (exit.spawnError) return `could not start the agent: ${exit.spawnError}`;
  const tail = exit.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300);
  if (result && !result.ok) return `agent ended with ${result.subtype}${tail ? `: ${tail}` : ""}`;
  if (!result) return `agent exited (${exit.signal ?? `code ${exit.code}`}) without a result${tail ? `: ${tail}` : ""}`;
  return `agent exited with code ${exit.code}${tail ? `: ${tail}` : ""}`;
}
