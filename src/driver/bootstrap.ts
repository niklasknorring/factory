import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { agentFor, agentNames } from "../agents/registry.ts";
import type { LoopSpec } from "../core/contract.ts";
import { addUsage, type Usage } from "../core/usage.ts";
import { detect } from "../onboard/detect.ts";
import { allowedTools, DISALLOWED_TOOLS, toCopilot } from "../onboard/init.ts";
import { checkScaffold, repoAround, scaffoldProject, STACKS } from "../onboard/scaffold.ts";
import { verifyTarget, type Check } from "../onboard/verify.ts";
import { coalesce, type EventBus } from "../server/events.ts";
import type { AgentProcess, Executor } from "./executor.ts";
import type { LimitsBoard } from "./limits.ts";

/** "auto" lets the agent pick a stack from the brief; the others are scaffolded in code first. */
export const AUTO_STACK = "auto";

export type BootstrapRequest = { name: string; brief: string; stack: string; parent?: string; agent?: string };
export type StepId = "scaffold" | "checks" | "agent" | "verify";
export type StepState = "pending" | "running" | "done" | "failed" | "skipped";
export type BootstrapStep = { id: StepId; label: string; state: StepState; detail?: string };
export type BootstrapView = {
  id: string;
  name: string;
  path: string;
  brief: string;
  stack: string;
  agent: string;
  status: "running" | "done" | "failed" | "stopped";
  steps: BootstrapStep[];
  /** The agent's latest tool calls, newest last. */
  activity: string[];
  /** What the agent has said so far; its report, once finished. */
  text: string;
  error: string | null;
  /** The factory's own readiness checks, once the agent is done. */
  checks: Check[] | null;
  usage: Usage | null;
  startedAt: string;
  finishedAt: string | null;
};

export type BootstrapInfo = {
  /** Where a new project goes unless the form says otherwise. */
  parent: string;
  stacks: { id: string; label: string; description: string }[];
  agents: { name: string; unavailable: string | null }[];
};

export type Planned = { ok: true; name: string; path: string; brief: string; stack: string; agent: string } | { ok: false; errors: string[] };

const NAME = /^[a-z0-9][a-z0-9._-]*$/i;
const MAX_BRIEF = 4000;
const MAX_ACTIVITY = 30;

/**
 * Check a request before anything is created: a usable name, an absolute parent that exists, a path
 * that is free (missing or empty), and a stack and agent the factory knows. Collects every problem.
 */
export function planBootstrap(req: Partial<BootstrapRequest>, o: { defaultParent: string; existingNames: string[] }): Planned {
  const errors: string[] = [];
  const name = typeof req.name === "string" ? req.name.trim() : "";
  if (!NAME.test(name)) errors.push("Name the project with letters, digits, dots, dashes or underscores, starting with a letter or digit.");
  else if (o.existingNames.some((n) => n.toLowerCase() === name.toLowerCase())) errors.push(`The factory already has a target named "${name}".`);

  const brief = typeof req.brief === "string" ? req.brief.trim() : "";
  if (!brief) errors.push("Say in a sentence or two what the project is for; the backlog is built from it.");
  else if (brief.length > MAX_BRIEF) errors.push(`Keep the description under ${MAX_BRIEF} characters.`);

  const stack = req.stack ?? AUTO_STACK;
  if (stack !== AUTO_STACK && !STACKS.some((s) => s.id === stack)) errors.push(`Unknown starter "${stack}".`);

  const agent = req.agent ?? "claude";
  if (!agentNames().includes(agent)) errors.push(`Unknown agent "${agent}".`);

  const parent = typeof req.parent === "string" && req.parent.trim() ? req.parent.trim() : o.defaultParent;
  let path = "";
  if (!isAbsolute(parent)) errors.push("The location must be an absolute path.");
  else if (!isDir(parent)) errors.push(`The location ${parent} is not a folder that exists.`);
  else if (NAME.test(name)) {
    path = join(resolve(parent), name);
    const outer = repoAround(path);
    if (outer) errors.push(`${parent} is inside the git repo at ${outer}. Choose a location outside it, so the project gets its own repository.`);
    else if (existsSync(path)) {
      const f = detect(path);
      if (!f.empty) errors.push(`${path} already has files in it. Use /onboard for an existing project.`);
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, name, path, brief, stack, agent };
}

/** A skill's instructions without its frontmatter, for a prompt. */
export function skillText(root: string, skill: string): string {
  const text = readFileSync(join(root, ".agents/skills", skill, "SKILL.md"), "utf8");
  return text.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}

/** What the agent is told: where it is, what code already did, the brief, then the two skills it follows. */
export function bootstrapPrompt(o: { root: string; path: string; brief: string; stack: string; scaffolded: boolean }): string {
  const state = o.scaffolded
    ? `The folder, git repository and "${o.stack}" starter code already exist, and the starter's gate is green. Skip bootstrap §1 and §2 and begin at §3.`
    : `Nothing is scaffolded yet beyond an empty folder with a git repository. Choose the stack from the brief (bootstrap §1), run the scaffold (§2), then continue.`;
  return `You are bootstrapping a new project for the factory, headless: nobody is there to answer, so ask nothing. Decide, and write "Assumption:" where you guessed.

Factory root (FACTORY): ${o.root}
Project path: ${o.path} (your working directory)
${state}
Do not run the onboard step that registers the target in factory.json or its verify: the factory does both itself. Everything else in the onboard skill applies, including the commit.

The brief:

${o.brief}

---

# Skill: bootstrap

${skillText(o.root, "bootstrap")}

---

# Skill: onboard

${skillText(o.root, "onboard")}`;
}

/** The permissions a bootstrap run needs: the stack's usual tools, git commits, and the factory's own CLI. */
export function bootstrapLoop(agent: string, path: string, root: string): LoopSpec {
  const claude = agent === "claude";
  const cli = `npm --prefix ${root} run -s onboard`;
  const allow = [...allowedTools(detect(path)), `Bash(${cli}*)`, "Bash(realpath*)", "Bash(timeout*)"];
  return {
    agent,
    command: "",
    gate: "",
    timeoutSeconds: 1800,
    stallSeconds: 600,
    ...(claude ? { maxBudgetUsd: 8, model: "sonnet", permissionMode: "acceptEdits", settingSources: ["project", "local"] } : {}),
    allowedTools: claude ? allow : allow.map(toCopilot),
    disallowedTools: claude ? DISALLOWED_TOOLS : DISALLOWED_TOOLS.map(toCopilot),
  };
}

type Job = { view: BootstrapView; proc: AgentProcess | null; stopped: boolean };

/**
 * Starts a project from nothing: code makes the folder, git repo and starter and proves the gate,
 * an agent running the `bootstrap` and `onboard` skills writes the contract, instructions and
 * backlog, and code verifies the result before calling it done. Jobs live in memory; the project
 * itself is registered as soon as it exists, so it shows on the dashboard throughout.
 */
export class BootstrapService {
  #jobs = new Map<string, Job>();

  constructor(
    private deps: {
      executor: Executor;
      bus?: EventBus;
      limits?: LimitsBoard;
      /** The factory's checkout: where the skills and the onboard CLI live. */
      root: string;
      defaultParent: string;
      /** Names of the targets the factory already has. */
      targetNames: () => string[];
      /** Add the project to the factory's targets and start watching it. */
      register: (name: string, path: string) => { ok: true } | { ok: false; error: string };
      timeoutMs?: number;
      /** Installs and runs the starter's gate. Injected so tests don't hit the package registry. */
      check?: typeof checkScaffold;
    },
  ) {}

  info(): BootstrapInfo {
    const { executor } = this.deps;
    return {
      parent: this.deps.defaultParent,
      stacks: [{ id: AUTO_STACK, label: "Let the agent choose", description: "It reads your description and picks from the starters below." }, ...STACKS],
      agents: agentNames().map((name) => ({ name, unavailable: executor.unavailable?.(agentFor(name)) ?? null })),
    };
  }

  jobs(): BootstrapView[] {
    return [...this.#jobs.values()].map((j) => j.view).reverse();
  }

  get(id: string): BootstrapView | null {
    return this.#jobs.get(id)?.view ?? null;
  }

  /** Validate, then run in the background. Returns once the job exists. */
  start(req: Partial<BootstrapRequest>): { ok: true; job: BootstrapView } | { ok: false; errors: string[] } {
    const plan = planBootstrap(req, { defaultParent: this.deps.defaultParent, existingNames: [...this.deps.targetNames(), ...this.#active().map((j) => j.view.name)] });
    if (!plan.ok) return plan;
    const gone = this.deps.executor.unavailable?.(agentFor(plan.agent));
    if (gone) return { ok: false, errors: [gone] };
    if (this.#active().some((j) => j.view.path === plan.path)) return { ok: false, errors: [`${plan.path} is already being set up.`] };

    const auto = plan.stack === AUTO_STACK;
    const noStack = plan.stack === "none";
    const view: BootstrapView = {
      id: randomUUID(),
      name: plan.name,
      path: plan.path,
      brief: plan.brief,
      stack: plan.stack,
      agent: plan.agent,
      status: "running",
      steps: [
        { id: "scaffold", label: "Create the folder, git repo and starter code", state: "pending" },
        { id: "checks", label: "Install dependencies and run the starter's gate", state: auto || noStack ? "skipped" : "pending" },
        { id: "agent", label: "Agent writes the instructions, PRD and backlog", state: "pending" },
        { id: "verify", label: "Check the factory can run it", state: "pending" },
      ],
      activity: [],
      text: "",
      error: null,
      checks: null,
      usage: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    const job: Job = { view, proc: null, stopped: false };
    this.#jobs.set(view.id, job);
    void this.#run(job).catch((e: Error) => this.#fail(job, `The factory hit a bug: ${e.message}`)).finally(() => this.#changed(view.id));
    return { ok: true, job: view };
  }

  /** Stop the agent. Earlier steps are quick and not interruptible. */
  stop(id: string): boolean {
    const job = this.#jobs.get(id);
    if (!job?.proc || job.view.status !== "running") return false;
    job.stopped = true;
    job.proc.stop(2000);
    return true;
  }

  #active(): Job[] {
    return [...this.#jobs.values()].filter((j) => j.view.status === "running");
  }

  #changed(id: string) {
    this.deps.bus?.publish({ type: "bootstrap-changed", id });
  }

  #step(job: Job, id: StepId, state: StepState, detail?: string) {
    const s = job.view.steps.find((x) => x.id === id)!;
    s.state = state;
    if (detail !== undefined) s.detail = detail;
    this.#changed(job.view.id);
  }

  #fail(job: Job, error: string, step?: StepId) {
    if (step) this.#step(job, step, "failed");
    job.view.status = "failed";
    job.view.error = error;
    job.view.finishedAt = new Date().toISOString();
  }

  async #run(job: Job) {
    const { view } = job;
    const { root } = this.deps;
    const auto = view.stack === AUTO_STACK;

    this.#step(job, "scaffold", "running");
    const made = scaffoldProject(view.path, { stack: auto ? "none" : view.stack, name: view.name, description: view.brief });
    if (!made.ok) return this.#fail(job, made.error, "scaffold");
    this.#step(job, "scaffold", "done", auto ? "Empty folder with a git repo; the agent picks the stack." : `${made.written.length} files from the ${view.stack} starter.`);

    const reg = this.deps.register(view.name, view.path);
    if (!reg.ok) return this.#fail(job, `The project was created at ${view.path} but could not be added to the factory: ${reg.error}`, "scaffold");

    if (view.steps.find((s) => s.id === "checks")!.state === "pending") {
      this.#step(job, "checks", "running");
      const checked = await (this.deps.check ?? checkScaffold)(view.path);
      if (!checked.ok) {
        return this.#fail(job, `The starter's own check failed at "${checked.step}", so nothing was built on it. The folder is kept at ${view.path}.\n${checked.output}`, "checks");
      }
      this.#step(job, "checks", "done", made.gate ?? undefined);
    }

    this.#step(job, "agent", "running");
    const agent = agentFor(view.agent);
    const spec = bootstrapLoop(view.agent, view.path, root);
    const prompt = bootstrapPrompt({ root, path: view.path, brief: view.brief, stack: view.stack, scaffolded: !auto && view.stack !== "none" });
    const sessionId = randomUUID();
    const proc = this.deps.executor.start({ agent, cwd: view.path, prompt, sessionId, flags: agent.loopFlags(spec), session: "run" });
    job.proc = proc;
    const timer = setTimeout(() => {
      job.stopped = true;
      proc.stop(2000);
    }, this.deps.timeoutMs ?? spec.timeoutSeconds * 1000);
    timer.unref();

    const changed = coalesce(() => this.#changed(view.id), 150);
    const parse = agent.parser(sessionId);
    let result: { ok: boolean; subtype: string; text: string } | null = null;
    for await (const line of proc.lines) {
      for (const e of parse(line)) {
        if (e.kind === "tool_use") view.activity = [...view.activity, `${e.name}: ${e.summary.split("\n")[0]}`].slice(-MAX_ACTIVITY);
        else if (e.kind === "text") view.text = view.text ? `${view.text}\n\n${e.text}` : e.text;
        else if (e.kind === "result") {
          result = { ok: e.ok, subtype: e.subtype, text: e.text };
          view.usage = addUsage(view.usage, e.usage);
        } else if (e.kind === "limits") this.deps.limits?.note(agent.name, e.reading);
        changed();
      }
    }
    const exit = await proc.exited;
    clearTimeout(timer);
    changed.cancel();
    job.proc = null;

    if (job.stopped) {
      this.#step(job, "agent", "failed", "Stopped.");
      view.status = "stopped";
      view.error = `Stopped. The folder and anything the agent finished are kept at ${view.path}; run /onboard there to finish.`;
      view.finishedAt = new Date().toISOString();
      return;
    }
    if (!result || !result.ok) {
      const why = !result ? `The agent ended without a reply${exit.spawnError ? `: ${exit.spawnError}` : exit.stderr.trim() ? `: ${exit.stderr.trim().split("\n").at(-1)}` : ""}.` : `The agent ended with ${result.subtype}.`;
      return this.#fail(job, `${why} The folder is kept at ${view.path}; run /onboard there to finish.`, "agent");
    }
    if (result.text.trim()) view.text = result.text.trim();
    this.#step(job, "agent", "done");

    // Code disposes: the agent's report is a claim, the factory's own checks decide.
    this.#step(job, "verify", "running");
    const report = await verifyTarget(view.path, { registered: true });
    view.checks = report.checks;
    if (!report.ok) {
      const bad = report.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
      return this.#fail(job, `The agent finished, but the factory can't run the project yet:\n${bad.join("\n")}`, "verify");
    }
    this.#step(job, "verify", "done", `${report.ready} of ${report.total} issues can run`);
    view.status = "done";
    view.finishedAt = new Date().toISOString();
    this.deps.bus?.publish({ type: "targets-changed" });
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
