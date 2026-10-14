import { planBacklog, readBacklog } from "../core/backlog.ts";
import { loadContract } from "../core/contract.ts";
import { drainRemaining, drainUsage, nextDrainStep, type DrainedRun, type DrainOptions } from "../core/drain.ts";
import type { Usage } from "../core/usage.ts";
import type { Target } from "../server/config.ts";
import type { EventBus } from "../server/events.ts";
import type { Runner } from "./runner.ts";

export type DrainView = {
  target: string;
  options: DrainOptions;
  state: "running" | "pausing" | "stopped";
  startedAt: string;
  endedAt: string | null;
  runs: DrainedRun[];
  /** One total per unit (dollars, premium requests). */
  usage: Usage[];
  /** The run working now, if any. */
  currentRun: string | null;
  /** Ready issues in scope, as of the last look at the backlog. */
  remaining: number;
  stopReason: string | null;
};

export type DrainStart = { ok: true; drain: DrainView; finished: Promise<DrainView> } | { ok: false; reasons: string[] };

type Drain = {
  target: Target;
  options: DrainOptions;
  startedAt: number;
  endedAt: number | null;
  runs: DrainedRun[];
  currentRun: string | null;
  remaining: number;
  pauseRequested: boolean;
  stopReason: string | null;
};

export type DrainerDeps = { runner: Runner; bus?: EventBus; now?: () => number };

/**
 * Runs a target's pickable issues one after another through the Runner. The backlog is read
 * from disk before every pick, so each finished issue can unblock the next. One drain per target;
 * the last one stays readable after it stops. Not kept across a server restart.
 */
export class Drainer {
  #drains = new Map<string, Drain>();

  constructor(private deps: DrainerDeps) {}

  isActive(target: string): boolean {
    const d = this.#drains.get(target);
    return !!d && d.endedAt === null;
  }

  view(target: string): DrainView | null {
    const d = this.#drains.get(target);
    if (!d) return null;
    return {
      target,
      options: d.options,
      state: d.endedAt !== null ? "stopped" : d.pauseRequested ? "pausing" : "running",
      startedAt: new Date(d.startedAt).toISOString(),
      endedAt: d.endedAt === null ? null : new Date(d.endedAt).toISOString(),
      runs: d.runs,
      usage: drainUsage(d.runs),
      currentRun: d.currentRun,
      remaining: d.remaining,
      stopReason: d.stopReason,
    };
  }

  start(target: Target, options: DrainOptions): DrainStart {
    if (this.isActive(target.name)) return { ok: false, reasons: [`a drain is already running on ${target.name}`] };
    if (this.deps.runner.isActive(target.name)) return { ok: false, reasons: [`a run is already active on ${target.name}`] };
    const d: Drain = {
      target,
      options,
      startedAt: this.#now(),
      endedAt: null,
      runs: [],
      currentRun: null,
      remaining: 0,
      pauseRequested: false,
      stopReason: null,
    };
    this.#drains.set(target.name, d);
    const finished = this.#loop(d)
      .catch((e) => {
        d.stopReason = `drain error: ${(e as Error).message}`;
      })
      .then(() => {
        d.endedAt = this.#now();
        d.currentRun = null;
        this.#changed(d);
        return this.view(target.name)!;
      });
    this.#changed(d);
    return { ok: true, drain: this.view(target.name)!, finished };
  }

  /** Let the current run finish, then stop. */
  pause(target: string): boolean {
    const d = this.#drains.get(target);
    if (!d || d.endedAt !== null) return false;
    d.pauseRequested = true;
    this.#changed(d);
    return true;
  }

  async #loop(d: Drain): Promise<void> {
    for (;;) {
      const s = loadContract(d.target.path);
      if (s.state !== "valid") return this.#stop(d, `the contract is ${s.state}`);
      const b = readBacklog(d.target.path, s.contract);
      if (!b.ok) return this.#stop(d, b.errors.join("; "));
      const plan = planBacklog(b.issues, s.contract);
      d.remaining = drainRemaining(plan, d.options.feature);

      const step = nextDrainStep(plan, d.options, d, this.#now());
      if (step.do === "stop") return this.#stop(d, step.reason);

      const issue = plan.issues.find((i) => i.path === step.issue)!;
      const started = await this.deps.runner.start({ target: d.target, contract: s.contract, issue });
      if (!started.ok) {
        // A preflight refusal is recorded as a failed run; keep it in the tally so the page can link to it.
        if (started.run) d.runs.push({ issue: issue.path, runId: started.run.id, status: started.run.status, usage: null });
        return this.#stop(d, `${issue.path} was not started: ${started.reasons.join("; ")}`);
      }
      d.currentRun = started.run.id;
      this.#changed(d);
      const run = await started.finished;
      d.currentRun = null;
      d.runs.push({ issue: issue.path, runId: run.id, status: run.status, usage: run.usage });
      this.#changed(d);
    }
  }

  #stop(d: Drain, reason: string): void {
    d.stopReason = reason;
  }

  #now(): number {
    return (this.deps.now ?? Date.now)();
  }

  #changed(d: Drain): void {
    this.deps.bus?.publish({ type: "drain-changed", target: d.target.name });
  }
}
