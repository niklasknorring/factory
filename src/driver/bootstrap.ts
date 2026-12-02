import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { agentFor, agentNames } from "../agents/registry.ts";
import type { LoopSpec } from "../core/contract.ts";
import { addUsage, type Usage } from "../core/usage.ts";
import { detect } from "../onboard/detect.ts";
import { allowedTools, DISALLOWED_TOOLS, toCopilot } from "../onboard/init.ts";
import { checkScaffold, repoAround, scaffoldProject, STACKS } from "../onboard/scaffold.ts";
import { nameFor } from "../onboard/register.ts";
import { verifyTarget, type Check } from "../onboard/verify.ts";
import { coalesce, type EventBus } from "../server/events.ts";
import { cloneRepo, listSshKeys, parseRepoUrl, type SshKey } from "./clone.ts";
import type { AgentProcess, Executor } from "./executor.ts";
import type { LimitsBoard } from "./limits.ts";

/** "auto" lets the agent pick a stack from the brief; the others are scaffolded in code first. */
export const AUTO_STACK = "auto";

export type BootstrapRequest = { name: string; brief: string; stack: string; parent?: string; agent?: string };
export type OnboardRequest = { path: string; name?: string; brief?: string; agent?: string };
/** Onboard a repository that is not on this machine yet: clone `url` into `parent/name` first. */
export type CloneRequest = { url: string; name?: string; parent?: string; sshKey?: string; brief?: string; agent?: string };
export type StepId = "scaffold" | "checks" | "clone" | "inspect" | "agent" | "verify" | "register";
export type StepState = "pending" | "running" | "done" | "failed" | "skipped";
export type BootstrapStep = { id: StepId; label: string; state: StepState; detail?: string };
export type BootstrapView = {
  id: string;
  kind: "new" | "onboard";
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
  /** Private keys found in ~/.ssh, for cloning over SSH. The login they give is the machine's own. */
  sshKeys: { name: string }[];
  agents: { name: string; unavailable: string | null }[];
};

export type Planned = { ok: true; name: string; path: string; brief: string; stack: string; agent: string } | { ok: false; errors: string[] };
export type ClonePlan = { ok: true; url: string; name: string; path: string; brief: string; agent: string; key: SshKey | null } | { ok: false; errors: string[] };
export type OnboardPlan = { ok: true; name: string; path: string; brief: string; agent: string } | { ok: false; errors: string[] };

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

/** Only a clean, unregistered repository root can be handed to an onboarding agent. */
export function planOnboard(req: Partial<OnboardRequest>, o: { root: string; existingNames: string[]; existingPaths: string[] }): OnboardPlan {
  const errors: string[] = [];
  const input = typeof req.path === "string" ? req.path.trim() : "";
  const brief = typeof req.brief === "string" ? req.brief.trim() : "";
  const agent = req.agent ?? "claude";
  if (!agentNames().includes(agent)) errors.push(`Unknown agent "${agent}".`);
  if (brief.length > MAX_BRIEF) errors.push(`Keep the description under ${MAX_BRIEF} characters.`);
  if (!isAbsolute(input)) return { ok: false, errors: [...errors, "The repository path must be absolute."] };
  if (!isDir(input)) return { ok: false, errors: [...errors, "The repository path must be an existing folder."] };
  const path = realpathSync(input);
  const name = typeof req.name === "string" && req.name.trim() ? req.name.trim() : nameFor(path);
  if (!NAME.test(name)) errors.push("Name the target with letters, digits, dots, dashes or underscores, starting with a letter or digit.");
  else if (o.existingNames.some((n) => n.toLowerCase() === name.toLowerCase())) errors.push(`The factory already has a target named "${name}". Choose another name.`);
  if (path === realpathSync(o.root)) errors.push("The factory itself cannot be onboarded as a target.");
  if (o.existingPaths.some((p) => {
    try { return realpathSync(p) === path; } catch { return resolve(p) === path; }
  })) errors.push("This repository is already registered as a target.");

  const facts = detect(path);
  if (!facts.git.isRepo) errors.push(facts.git.insideRepoAt ? `Choose the repository root at ${facts.git.insideRepoAt}, not a folder inside it.` : "Choose the root of an existing Git repository.");
  else {
    if (!facts.git.branch) errors.push("Check out a branch before onboarding; detached HEAD is not supported.");
    try {
      const dirty = execFileSync("git", ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: path, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 });
      if (dirty) errors.push("The repository has uncommitted changes. Commit or stash them before onboarding so the agent cannot mix them with its own work.");
    } catch (error) {
      errors.push(`Cannot inspect the repository's working tree: ${(error as Error).message}`);
    }
    if (facts.empty && !brief) errors.push("This repository has no visible project files. Say what it is for so the agent can create a useful backlog.");
  }
  return errors.length ? { ok: false, errors } : { ok: true, name, path, brief, agent };
}

/**
 * Check a clone request before anything is fetched: an SSH or https URL, a name for the folder
 * (from the URL unless given), an existing absolute parent outside any git repo, a free destination
 * and, when a key is named, one that really is in the SSH folder. A key is picked by file name only,
 * so the form can never point git at some other file.
 */
export function planClone(req: Partial<CloneRequest>, o: { defaultParent: string; existingNames: string[]; keys: SshKey[] }): ClonePlan {
  const errors: string[] = [];
  const url = parseRepoUrl(req.url);
  if (!url.ok) errors.push(url.error);
  const given = typeof req.name === "string" ? req.name.trim() : "";
  const name = given || (url.ok ? url.name : "");
  if (name && !NAME.test(name)) errors.push(given ? "Name the target with letters, digits, dots, dashes or underscores, starting with a letter or digit." : `Name the target: "${name}" is not a usable folder name.`);
  else if (name && o.existingNames.some((n) => n.toLowerCase() === name.toLowerCase())) errors.push(`The factory already has a target named "${name}". Choose another name.`);

  const brief = typeof req.brief === "string" ? req.brief.trim() : "";
  if (brief.length > MAX_BRIEF) errors.push(`Keep the description under ${MAX_BRIEF} characters.`);
  const agent = req.agent ?? "claude";
  if (!agentNames().includes(agent)) errors.push(`Unknown agent "${agent}".`);

  let key: SshKey | null = null;
  const keyName = typeof req.sshKey === "string" ? req.sshKey.trim() : "";
  if (keyName) {
    key = o.keys.find((k) => k.name === keyName) ?? null;
    if (!key) errors.push(`There is no SSH key named "${keyName}" in ~/.ssh.`);
    else if (url.ok && url.transport !== "ssh") errors.push("An SSH key only applies to an SSH URL.");
  }

  const parent = typeof req.parent === "string" && req.parent.trim() ? req.parent.trim() : o.defaultParent;
  let path = "";
  if (!isAbsolute(parent)) errors.push("The location must be an absolute path.");
  else if (!isDir(parent)) errors.push(`The location ${parent} is not a folder that exists.`);
  else if (NAME.test(name)) {
    path = join(resolve(parent), name);
    const outer = repoAround(path);
    if (outer) errors.push(`${parent} is inside the git repo at ${outer}. Choose a location outside it.`);
    else if (existsSync(path) && !detect(path).empty) errors.push(`${path} already has files in it. Choose another name or location, or onboard that folder as an existing repository.`);
  }
  return errors.length || !url.ok ? { ok: false, errors } : { ok: true, url: url.url, name, path, brief, agent, key };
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
Run Git commands directly in the working directory, without cd or git -C. Run git add and git commit as separate commands so their permissions can be checked.

The brief:

${o.brief}

---

# Skill: bootstrap

${skillText(o.root, "bootstrap")}

---

# Skill: onboard

${skillText(o.root, "onboard")}`;
}

export function onboardPrompt(o: { root: string; path: string; brief: string }): string {
  return `Onboard this existing Git repository for the factory, headless. Follow the onboard skill below. Nobody is there to answer questions.

Factory root (FACTORY): ${o.root}
Project path: ${o.path} (your working directory)
The repository was clean at the start. Never overwrite existing files, stage unrelated changes, use git add -A or git add ., push, deploy, access secrets, or use remote APIs. If the working tree changes unexpectedly, stop and report it.
Do not run onboard register or onboard verify: the factory verifies and registers the target after you finish. Complete the rest of the skill, including committing only onboarding changes on the current branch.
Run Git commands directly in the working directory, without cd or git -C. Run git add and git commit as separate commands so their permissions can be checked.

Owner's optional description:
${o.brief || "(None; use evidence from the repository.)"}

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

type Job = { view: BootstrapView; proc: AgentProcess | null; stopped: boolean; clone?: { url: string; key: SshKey | null } };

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
      /** Paths already registered, for rejecting duplicates including symlinks. */
      targetPaths?: () => string[];
      /** Add the project to the factory's targets and start watching it. */
      register: (name: string, path: string) => { ok: true } | { ok: false; error: string };
      timeoutMs?: number;
      /** Installs and runs the starter's gate. Injected so tests don't hit the package registry. */
      check?: typeof checkScaffold;
      /** Fetches a repository. Injected so tests don't touch the network. */
      clone?: typeof cloneRepo;
      /** Where SSH keys are listed from; the user's ~/.ssh unless a test says otherwise. */
      sshDir?: string;
    },
  ) {}

  info(): BootstrapInfo {
    const { executor } = this.deps;
    return {
      parent: this.deps.defaultParent,
      stacks: [{ id: AUTO_STACK, label: "Let the agent choose", description: "It reads your description and picks from the starters below." }, ...STACKS],
      sshKeys: listSshKeys(this.deps.sshDir).map((k) => ({ name: k.name })),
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
      kind: "new",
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

  startOnboard(req: Partial<OnboardRequest>): { ok: true; job: BootstrapView } | { ok: false; errors: string[] } {
    const plan = planOnboard(req, {
      root: this.deps.root,
      existingNames: [...this.deps.targetNames(), ...this.#active().map((j) => j.view.name)],
      existingPaths: [...(this.deps.targetPaths?.() ?? []), ...this.#active().map((j) => j.view.path)],
    });
    if (!plan.ok) return plan;
    const gone = this.deps.executor.unavailable?.(agentFor(plan.agent));
    if (gone) return { ok: false, errors: [gone] };
    const view: BootstrapView = {
      id: randomUUID(), kind: "onboard", name: plan.name, path: plan.path, brief: plan.brief,
      stack: "", agent: plan.agent, status: "running",
      steps: [
        { id: "inspect", label: "Check the repository", state: "done", detail: "Clean Git repository." },
        { id: "agent", label: "Agent onboards the repository", state: "pending" },
        { id: "verify", label: "Check the factory can run it", state: "pending" },
        { id: "register", label: "Add the target to the factory", state: "pending" },
      ],
      activity: [], text: "", error: null, checks: null, usage: null,
      startedAt: new Date().toISOString(), finishedAt: null,
    };
    const job: Job = { view, proc: null, stopped: false };
    this.#jobs.set(view.id, job);
    void this.#run(job).catch((e: Error) => this.#fail(job, `The factory hit a bug: ${e.message}`)).finally(() => this.#changed(view.id));
    return { ok: true, job: view };
  }

  /** Clone a repository from a Git URL, then onboard it like any existing one. */
  startClone(req: Partial<CloneRequest>): { ok: true; job: BootstrapView } | { ok: false; errors: string[] } {
    const active = this.#active();
    const plan = planClone(req, {
      defaultParent: this.deps.defaultParent,
      existingNames: [...this.deps.targetNames(), ...active.map((j) => j.view.name)],
      keys: listSshKeys(this.deps.sshDir),
    });
    if (!plan.ok) return plan;
    const gone = this.deps.executor.unavailable?.(agentFor(plan.agent));
    if (gone) return { ok: false, errors: [gone] };
    if (active.some((j) => j.view.path === plan.path)) return { ok: false, errors: [`${plan.path} is already being set up.`] };
    const view: BootstrapView = {
      id: randomUUID(), kind: "onboard", name: plan.name, path: plan.path, brief: plan.brief,
      stack: "", agent: plan.agent, status: "running",
      steps: [
        { id: "clone", label: "Clone the repository", state: "pending" },
        { id: "inspect", label: "Check the repository", state: "pending" },
        { id: "agent", label: "Agent onboards the repository", state: "pending" },
        { id: "verify", label: "Check the factory can run it", state: "pending" },
        { id: "register", label: "Add the target to the factory", state: "pending" },
      ],
      activity: [], text: "", error: null, checks: null, usage: null,
      startedAt: new Date().toISOString(), finishedAt: null,
    };
    const job: Job = { view, proc: null, stopped: false, clone: { url: plan.url, key: plan.key } };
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

    if (view.kind === "new") {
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
    }

    if (job.clone) {
      this.#step(job, "clone", "running");
      const fetched = await (this.deps.clone ?? cloneRepo)(job.clone.url, view.path, { key: job.clone.key });
      if (!fetched.ok) return this.#fail(job, fetched.error, "clone");
      this.#step(job, "clone", "done", job.clone.key ? `Signed in with ~/.ssh/${job.clone.key.name}.` : undefined);

      // The same gate a folder on this machine passes: a clean repository root on a branch.
      this.#step(job, "inspect", "running");
      const others = this.#active().filter((j) => j.view.id !== view.id);
      const plan = planOnboard({ path: view.path, name: view.name, brief: view.brief, agent: view.agent }, {
        root,
        existingNames: [...this.deps.targetNames(), ...others.map((j) => j.view.name)],
        existingPaths: [...(this.deps.targetPaths?.() ?? []), ...others.map((j) => j.view.path)],
      });
      if (!plan.ok) return this.#fail(job, `The repository was cloned to ${view.path} but cannot be onboarded yet:\n${plan.errors.join("\n")}`, "inspect");
      view.path = plan.path;
      this.#step(job, "inspect", "done", "Clean Git repository.");
    }

    const agent = agentFor(view.agent);
    const spec = bootstrapLoop(view.agent, view.path, root);
    let prompt = view.kind === "onboard"
      ? onboardPrompt({ root, path: view.path, brief: view.brief })
      : bootstrapPrompt({ root, path: view.path, brief: view.brief, stack: view.stack, scaffolded: !auto && view.stack !== "none" });
    const sessionId = randomUUID();
    let gitDenied = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      this.#step(job, "agent", "running", attempt ? "Retrying the denied Git command." : undefined);
      const proc = this.deps.executor.start({ agent, cwd: view.path, prompt, sessionId, resume: attempt > 0, flags: agent.loopFlags(spec), session: "run" });
      job.proc = proc;
      const timer = setTimeout(() => {
        job.stopped = true;
        proc.stop(2000);
      }, this.deps.timeoutMs ?? spec.timeoutSeconds * 1000);
      timer.unref();

      const changed = coalesce(() => this.#changed(view.id), 150);
      const parse = agent.parser(sessionId);
      let result: { ok: boolean; subtype: string; text: string; permissionDenials: { tool: string; summary: string }[] } | null = null;
      for await (const line of proc.lines) {
        for (const e of parse(line)) {
          if (e.kind === "tool_use") view.activity = [...view.activity, `${e.name}: ${e.summary.split("\n")[0]}`].slice(-MAX_ACTIVITY);
          else if (e.kind === "text") view.text = view.text ? `${view.text}\n\n${e.text}` : e.text;
          else if (e.kind === "result") {
            result = { ok: e.ok, subtype: e.subtype, text: e.text, permissionDenials: e.permissionDenials };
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
      gitDenied ||= result.permissionDenials.some((d) => /^(bash|shell)$/i.test(d.tool) && /\bgit\b/.test(d.summary));
      this.#step(job, "agent", "done", attempt ? "Retried the denied Git command." : undefined);

      // Code disposes: the agent's report is a claim, the factory's own checks decide.
      this.#step(job, "verify", "running");
      const report = await verifyTarget(view.path, view.kind === "onboard" ? {} : { registered: true });
      if (view.kind === "onboard") {
        const required = ["AGENTS.md", "CLAUDE.md", "docs/agents/issue-tracker.md", "docs/agents/triage-labels.md"];
        const missing = required.filter((file) => !existsSync(join(view.path, file)));
        const hasPrd = detect(view.path).existing.features.some((feature) => existsSync(join(view.path, ".scratch", feature, "PRD.md")));
        if (!hasPrd) missing.push(".scratch/<feature>/PRD.md");
        report.checks.push({ name: "onboarding files", ok: missing.length === 0, detail: missing.length ? `missing: ${missing.join(", ")}` : "instructions, tracker docs and a PRD exist" });
        if (missing.length) report.ok = false;
      }
      view.checks = report.checks;
      if (!report.ok) {
        const dirty = report.checks.some((c) => c.name === "git state" && !c.ok && /uncommitted/.test(c.detail));
        if (view.kind === "onboard" && attempt === 0 && gitDenied && dirty) {
          this.#step(job, "verify", "pending", "A Git command was denied; retrying in the same session.");
          prompt = "Your Git command was denied and onboarding files are still uncommitted. Finish the onboarding commit using git add and git commit as separate commands, directly in the current working directory, without cd or git -C. Stage only the onboarding files you created or changed; never use git add -A or git add . and never stage unrelated work. If anything unexpected changed, stop and report it.";
          continue;
        }
        const bad = report.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
        const denied = gitDenied ? "\nA Git command was denied. Review the uncommitted files and commit only the onboarding changes before trying again." : "";
        return this.#fail(job, `The agent finished, but the factory can't run the project yet:\n${bad.join("\n")}${denied}`, "verify");
      }
      this.#step(job, "verify", "done", `${report.ready} of ${report.total} issues can run`);
      if (view.kind === "onboard") {
        this.#step(job, "register", "running");
        const reg = this.deps.register(view.name, view.path);
        if (!reg.ok) return this.#fail(job, `The repository was onboarded but could not be added to the factory: ${reg.error}`, "register");
        this.#step(job, "register", "done");
        view.checks.push({ name: "registered", ok: true, detail: "listed in factory.json" });
      }
      view.status = "done";
      view.finishedAt = new Date().toISOString();
      this.deps.bus?.publish({ type: "targets-changed" });
      return;
    }
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
