import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { EventBus } from "./events.ts";
import type { LiveState, Runner } from "../driver/runner.ts";
import type { BootstrapInfo, BootstrapService, BootstrapView } from "../driver/bootstrap.ts";
import type { Drainer, DrainView } from "../driver/drain.ts";
import type { AppLogs, AppRunner, AppView } from "../driver/app-runner.ts";
import type { AppState } from "../core/app-run.ts";
import { saveRun } from "../driver/run-config.ts";
import { devCommandOf } from "../onboard/detect.ts";
import type { Phase, Run, RunSummary, StoredEvent, StoredGate, TraceStore } from "../driver/trace.ts";
import { requestGuard } from "./guard.ts";
import { allowTool, commitContract, contractIsClean } from "../driver/allow.ts";
import { editIssue } from "../driver/issue-edit.ts";
import { lastComment } from "../core/issue-writer.ts";
import { lineDiff, type DiffLine } from "../core/line-diff.ts";
import { withoutProposal } from "../core/triage-proposal.ts";
import { commitNewFiles, intakeKey, intakePreviewOf, planInFolder, previewOf, type ChatLive, type ChatService, type FilingTarget, type Peer } from "../driver/chat.ts";
import { slugOf } from "../core/new-issue.ts";
import { attachmentLabel, imageType, isImageName, parseImages } from "../core/chat-images.ts";
import { branchesView, effectiveBranch, switchBranch, type BranchesView } from "../driver/branches.ts";
import { commitFiles, fetchRemote, pushBranch, pushState, type PushResult, type PushState } from "../driver/push.ts";
import { randomUUID } from "node:crypto";
import type { ChatMessage, ChatStore } from "../driver/chat-store.ts";
import type { AgentLimitsView, LimitsBoard } from "../driver/limits.ts";
import { peersOf, type FactoryConfig } from "./config.ts";
import { agentOptionsOf, knownStatuses, loadContract, parseContract, CONTRACT_FILE, type AgentOptions } from "../core/contract.ts";
import { agentNames } from "../agents/registry.ts";
import { planBacklog, readBacklog, type BacklogPlan, type PlannedIssue } from "../core/backlog.ts";
import type { DrainOptions } from "../core/drain.ts";
import type { Target } from "./config.ts";
import { autoPushOn, setAutoPush } from "./auto-push.ts";
import { readRailGroups, validateRailGroups, writeRailGroups, type RailGroup } from "./rail-groups.ts";
import { PROJECT_CHAT_KEY } from "../core/chat-keys.ts";
import { type SkillRef } from "../core/skills.ts";
import { listSkills, skillRefOf, SkillInstaller, type Inspected, type SkillView } from "../driver/skills.ts";

export type ContractView = { state: "valid" } | { state: "missing" } | { state: "invalid"; errors: string[] };

export type TargetView = {
  name: string;
  path: string;
  reachable: boolean;
  /** Absent when the folder itself is not reachable. */
  contract?: ContractView;
  /** The agent the `issue` loop runs on, when the contract is valid. */
  agent?: string;
  /** Per-agent settings for the primary run loop. */
  agentProfiles?: Record<string, AgentOptions>;
  activeRun?: { id: string; issue: string };
  /** The contract opts in to pushing from the factory. */
  pushable?: boolean;
  /** The contract allows work branches, so the UI offers creating and switching them. */
  workBranches?: boolean;
  /** A push is in progress. */
  pushing?: boolean;
  /** The running drain, or the last one since the server started. */
  drain?: DrainView;
  /** The contract can run the target's own app; where it stands. */
  app?: { state: AppState; url: string | null };
};

/** The Run tab: what the contract says, the app's state, and what to offer when it says nothing. */
export type AppPage = {
  /** The contract has a `run` block. */
  configured: boolean;
  run: { command: string; cwd: string; port: number | null; url: string | null; readyTimeoutSeconds: number } | null;
  /** A command the repo's own scripts point to, when nothing is configured. */
  suggestion: string | null;
  app: AppView;
  /** An agent run or drain is working in this target: its builds can clash with the app's. */
  agentActive: boolean;
};

export type RunView = { run: Run; phases: Phase[]; gates: StoredGate[]; live: LiveState | null };
export type RunEvents = { events: StoredEvent[] };

export type InboxItem = {
  issue: PlannedIssue;
  /** The newest comment, normally the question that escalated it. */
  question: string;
  run: { id: string; status: string; startedAt: string } | null;
};

export type LoopTools = { allowedTools: string[]; disallowedTools: string[] };

export type AppDeps = {
  bus?: EventBus;
  runner?: Runner;
  drainer?: Drainer;
  /** Starts and stops the targets' own apps. Without it the app routes answer 503. */
  apps?: AppRunner;
  trace?: TraceStore;
  chat?: { service: ChatService; store: ChatStore };
  limits?: LimitsBoard;
  /** Starts new projects from nothing. Without it the bootstrap routes answer 404. */
  bootstrap?: BootstrapService;
  /** Fetches skills from GitHub for the Skills tab; tests pass one with a fake download. */
  skills?: SkillInstaller;
  today?: () => string;
};

/** The Skills tab: what the target's agents can use now. */
export type SkillsView = { skills: SkillView[] };
/** A skill repo looked up, and what is already in the target. */
export type SkillLookup = Inspected;
export type SkillInstalled = { commit: string; installed: string[]; skills: SkillView[] };

/** The New project page: what the form offers, and the jobs so far, newest first. */
export type BootstrapPage = { info: BootstrapInfo; jobs: BootstrapView[] };

/** A reply's proposal as the page shows it: what Apply would change now, or why it can't. */
export type ProposalView =
  /**
   * `feature` is set on intake proposals: the folder the new issues go to. `newFiles` and `feature`
   * are the draft's own target's (empty when it files only elsewhere); `others` are the grouped
   * targets' parts. `runnable` is true when any part has an issue that can run.
   */
  | { state: "ready"; diff: DiffLine[]; newFiles: { path: string; text: string }[]; feature?: string; runnable?: boolean; others?: ProposalPart[] }
  | { state: "applied"; commit: string }
  | { state: "blocked"; reason: string };

export type ProposalPart = { target: string; feature: string; newFiles: { path: string; text: string }[]; runnable: boolean };

export type ChatMessageView = ChatMessage & { prose: string; proposal: ProposalView | null };
export type ChatView = { messages: ChatMessageView[]; live: ChatLive | null };

export type IntakeDraft = { id: string; firstText: string; at: string; appliedCommit: string | null };

/** What the New issue page needs: open drafts, and the contract's vocabulary for the form. */
export type IntakeInfo = {
  drafts: IntakeDraft[];
  statuses: string[];
  pickable: string[];
  /** Existing feature folders, for the folder field. */
  features: string[];
  /** Targets grouped with this one that an intake proposal can also file in, with their feature folders. */
  peers: { name: string; features: string[] }[];
  /** A starting body for the form, in the contract's headings. */
  template: string;
};

/** A new issue written from the UI, and the run started on it when one was asked for. */
export type CreatedView = {
  commit: string;
  files: string[];
  /** One entry per target, when the proposal filed in more than one. */
  parts?: { target: string; commit: string; files: string[] }[];
  /** `target` is set when the run is in a grouped target rather than the draft's own. */
  run?: { id: string; target?: string };
  runRefused?: string[];
};

/** The Push tab: where the branch stands, and the last push from this server, if any. */
export type PushView = PushState & { pushing: boolean; last: PushResult | null };

export type IssueDetail = {
  issue: PlannedIssue;
  markdown: string;
  /** The statuses the contract knows, for triage. */
  statuses: string[];
};

function isoToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** "main" or "main, feat/*": where a run or push may happen, for messages. */
function branchesText(c: { branch: string; workBranches?: string[] }): string {
  return [c.branch, ...(c.workBranches ?? [])].join(" or ");
}

/** The HTTP API. Kept free of listening/static concerns so tests can call it with app.request(). */
export function createApp(config: FactoryConfig, { bus, runner, drainer, apps, trace, chat, limits, bootstrap, skills = new SkillInstaller(), today = isoToday }: AppDeps = {}) {
  const app = new Hono();
  app.use("/api/*", requestGuard());

  // A push owns the working tree while it fetches, rebases and gates; nothing else may write then.
  const pushing = new Set<string>();
  const lastPush = new Map<string, PushResult>();
  // A skill install writes and commits in the tree for a moment; nothing else may then.
  const installing = new Set<string>();
  const busy = (name: string): boolean => !!runner?.isActive(name) || pushing.has(name) || installing.has(name) || !!drainer?.isActive(name);

  // Fetch, rebase, gate, push, with the target marked busy meanwhile. Shared by the Push tab and push-when-done.
  const runPush = async (name: string, path: string, contract: Parameters<typeof pushBranch>[1]): Promise<PushResult> => {
    pushing.add(name);
    bus?.publish({ type: "targets-changed" });
    try {
      const gateMs = (contract.loops.issue?.timeoutSeconds ?? 1800) * 1000;
      const r = await pushBranch(path, contract, { gateTimeoutMs: gateMs });
      lastPush.set(name, r);
      return r;
    } finally {
      pushing.delete(name);
      bus?.publish({ type: "targets-changed" });
      bus?.publish({ type: "backlog-changed", target: name });
    }
  };

  // Push-when-done: after a successful run or drain, push with the same checks as the Push tab. Never throws;
  // a refusal or failure is left in `lastPush` for the Push tab.
  const pushAfter = async (name: string): Promise<void> => {
    const fail = (detail: string, head: string | null = null) => {
      lastPush.set(name, { ok: false, steps: [{ name: "push", ok: false, detail }], pushed: [], head });
      bus?.publish({ type: "targets-changed" });
    };
    try {
      const t = pushTarget(name);
      if (!t.ok) return;
      const s = await pushState(t.target.path, t.contract);
      if (!s.onBranch) return fail(`not pushed after the run: the target is not on ${branchesText(t.contract)}`, s.head);
      if (s.dirty.length) return fail(`not pushed after the run: ${s.dirty.length} uncommitted file(s)`, s.head);
      if (!s.ahead.length && !s.behind.length) return;
      await runPush(name, t.target.path, t.contract);
    } catch (e) {
      fail(`push after the run crashed: ${(e as Error).message}`);
    }
  };

  app.get("/api/health", (c) => c.json({ ok: true }));

  // Each agent's provider quota (session, week, month) and what the factory's runs used of it.
  // New projects: the form's choices plus every job, one job's progress, and stopping its agent.
  app.get("/api/bootstrap", (c) => (bootstrap ? c.json({ info: bootstrap.info(), jobs: bootstrap.jobs() } satisfies BootstrapPage) : c.json({ errors: ["this server cannot start new projects"] }, 404)));

  app.post("/api/bootstrap", async (c) => {
    if (!bootstrap) return c.json({ errors: ["this server cannot start new projects"] }, 404);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return c.json({ errors: ['send {"name": "<project>", "brief": "<what it is>", "stack": "auto", "parent": "<absolute folder>", "agent": "claude"}'] }, 400);
    }
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    const r = bootstrap.start({ name: text(body.name) ?? "", brief: text(body.brief) ?? "", stack: text(body.stack), parent: text(body.parent), agent: text(body.agent) });
    return r.ok ? c.json(r.job, 202) : c.json({ errors: r.errors }, 400);
  });

  app.post("/api/onboard", async (c) => {
    if (!bootstrap) return c.json({ errors: ["this server cannot onboard projects"] }, 404);
    const body: unknown = await c.req.json().catch(() => null);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return c.json({ errors: ['send {"path": "<absolute repository path>" or "url": "<ssh or https Git URL>" (with optional "parent" and "sshKey"), "name": "<optional name>", "brief": "<optional description>", "agent": "claude"}'] }, 400);
    }
    const data = body as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    // A Git URL means clone first; a path means a folder that is already here.
    const r = text(data.url)?.trim()
      ? bootstrap.startClone({ url: text(data.url), name: text(data.name), parent: text(data.parent), sshKey: text(data.sshKey), brief: text(data.brief), agent: text(data.agent) })
      : bootstrap.startOnboard({ path: text(data.path), name: text(data.name), brief: text(data.brief), agent: text(data.agent) });
    return r.ok ? c.json(r.job, 202) : c.json({ errors: r.errors }, 400);
  });

  app.get("/api/bootstrap/:id", (c) => {
    const job = bootstrap?.get(c.req.param("id"));
    return job ? c.json(job satisfies BootstrapView) : c.json({ errors: ["no such project job"] }, 404);
  });

  app.post("/api/bootstrap/:id/stop", (c) =>
    bootstrap?.stop(c.req.param("id")) ? c.json({ stopping: true }, 202) : c.json({ errors: ["the agent is not running"] }, 409),
  );

  app.get("/api/agents/limits", async (c) => c.json<AgentLimitsView[]>(limits ? await limits.view() : []));

  app.get("/api/rail-groups", (c) => {
    try {
      return c.json(readRailGroups(config.dataDir));
    } catch (error) {
      return c.json({ errors: [`Cannot read project groups: ${(error as Error).message}`] }, 500);
    }
  });

  app.post("/api/rail-groups", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ errors: ["Send groups and the original groups."] }, 400);
    const { groups, original } = body as Record<string, unknown>;
    const errors = [...validateRailGroups(groups), ...validateRailGroups(original)];
    if (errors.length) return c.json({ errors }, 400);
    try {
      const current = readRailGroups(config.dataDir);
      if (JSON.stringify(current) !== JSON.stringify(original)) {
        return c.json({ errors: ["Project groups changed elsewhere. Cancel and reopen the editor to see the latest groups."] }, 409);
      }
      writeRailGroups(config.dataDir, groups as RailGroup[]);
      bus?.publish({ type: "targets-changed" });
      return c.json(groups);
    } catch (error) {
      return c.json({ errors: [`Cannot save project groups: ${(error as Error).message}`] }, 500);
    }
  });

  // Read on every request: the contract lives in another repo and may change at any time.
  app.get("/api/targets", (c) =>
    c.json(
      config.targets.map((t): TargetView => {
        const reachable = existsSync(t.path);
        if (!reachable) return { name: t.name, path: t.path, reachable };
        const s = loadContract(t.path);
        const contract: ContractView = s.state === "invalid" ? { state: "invalid", errors: s.errors } : { state: s.state };
        const active = trace?.activeRun(t.name);
        const drain = drainer?.view(t.name);
        const appView = s.state === "valid" && s.contract.run && apps ? apps.view(t.name) : null;
        const primaryLoop = s.state === "valid" ? (s.contract.loops.issue ?? Object.values(s.contract.loops)[0]!) : null;
        return {
          name: t.name,
          path: t.path,
          reachable,
          contract,
          ...(primaryLoop ? {
            agent: primaryLoop.agent,
            agentProfiles: {
              ...(primaryLoop.agentProfiles ?? {}),
              [primaryLoop.agent]: primaryLoop.agentProfiles?.[primaryLoop.agent] ?? agentOptionsOf(primaryLoop),
            },
          } : {}),
          ...(active ? { activeRun: { id: active.id, issue: active.issue } } : {}),
          ...(s.state === "valid" && s.contract.push ? { pushable: true } : {}),
          ...(s.state === "valid" && s.contract.workBranches ? { workBranches: true } : {}),
          ...(pushing.has(t.name) ? { pushing: true } : {}),
          ...(drain ? { drain } : {}),
          ...(appView ? { app: { state: appView.state, url: appView.url } } : {}),
        };
      }),
    ),
  );

  app.post("/api/targets/:name/agent", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { agent?: unknown; profile?: unknown } | null;
    if (typeof body?.agent !== "string" || !agentNames().includes(body.agent)) {
      return c.json({ errors: [`agent must be one of ${agentNames().join(", ")}`] }, 400);
    }
    if (typeof body.profile !== "object" || body.profile === null || Array.isArray(body.profile)) {
      return c.json({ errors: ["profile must be an object containing the selected agent's settings"] }, 400);
    }

    const name = c.req.param("name");
    const target = config.targets.find((t) => t.name === name);
    if (!target) return c.json({ errors: [`no target named "${name}"`] }, 404);
    if (!existsSync(target.path)) return c.json({ errors: [`folder not found: ${target.path}`] }, 409);
    if (busy(target.name)) return c.json({ errors: ["a run, drain or push is active on this target; change its agent when it is idle"] }, 409);

    const contractPath = join(target.path, CONTRACT_FILE);
    let source: string;
    try {
      source = readFileSync(contractPath, "utf8");
    } catch (e) {
      return c.json({ errors: [`cannot read ${CONTRACT_FILE}: ${(e as Error).message}`] }, 409);
    }
    const clean = await contractIsClean(target.path);
    if (!clean.ok) return c.json({ errors: [clean.error] }, 409);
    const current = parseContract(source);
    if (!current.ok) return c.json({ errors: current.errors }, 409);

    const raw = JSON.parse(source) as { loops: Record<string, Record<string, unknown>> };
    const loopName = "issue" in raw.loops ? "issue" : Object.keys(raw.loops)[0]!;
    const rawLoop = raw.loops[loopName]!;
    const currentLoop = current.contract.loops[loopName]!;
    let profiles: Record<string, unknown>;
    if (rawLoop.agentProfiles === undefined) {
      profiles = { [currentLoop.agent]: agentOptionsOf(currentLoop) };
      for (const field of ["maxBudgetUsd", "permissionMode", "allowedTools", "disallowedTools", "settingSources", "model", "effort"]) {
        delete rawLoop[field];
      }
    } else {
      profiles = rawLoop.agentProfiles as Record<string, unknown>;
    }
    profiles[body.agent] = body.profile;
    rawLoop.agentProfiles = profiles;
    rawLoop.agent = body.agent;

    const updated = `${JSON.stringify(raw, null, 2)}\n`;
    const checked = parseContract(updated);
    if (!checked.ok) return c.json({ errors: checked.errors }, 409);
    const updatedLoop = checked.contract.loops[loopName]!;
    const updatedProfiles = {
      ...(updatedLoop.agentProfiles ?? {}),
      [updatedLoop.agent]: updatedLoop.agentProfiles?.[updatedLoop.agent] ?? agentOptionsOf(updatedLoop),
    };

    const temporary = `${contractPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, updated, { flag: "wx", mode: statSync(contractPath).mode & 0o777 });
      renameSync(temporary, contractPath);
    } catch (e) {
      try {
        unlinkSync(temporary);
      } catch (cleanupError) {
        if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") throw cleanupError;
      }
      return c.json({ errors: [`cannot update ${CONTRACT_FILE}: ${(e as Error).message}`] }, 500);
    }

    // Commit the contract alone: an uncommitted edit would fail the next run's clean-tree preflight.
    const committed = await commitContract(target.path, `chore(factory): switch ${loopName} agent to ${body.agent}`);
    if (!committed.ok) {
      writeFileSync(contractPath, source);
      return c.json({ errors: [committed.error] }, 500);
    }

    bus?.publish({ type: "targets-changed" });
    bus?.publish({ type: "backlog-changed", target: target.name });
    return c.json({ agent: body.agent, profiles: updatedProfiles });
  });

  type Backlog = { ok: true; target: Target; plan: BacklogPlan } | { ok: false; status: 404 | 409; errors: string[] };

  /** Everything between a target name and a planned backlog, with the reason when there is none. */
  const backlogOf = (name: string): Backlog => {
    const target = config.targets.find((t) => t.name === name);
    if (!target) return { ok: false, status: 404, errors: [`no target named "${name}"`] };
    if (!existsSync(target.path)) return { ok: false, status: 409, errors: [`folder not found: ${target.path}`] };
    const s = loadContract(target.path);
    if (s.state === "missing") return { ok: false, status: 409, errors: [`no factory.config.json in ${target.path}`] };
    if (s.state === "invalid") return { ok: false, status: 409, errors: s.errors };
    const b = readBacklog(target.path, s.contract);
    if (!b.ok) return { ok: false, status: 409, errors: b.errors };
    return { ok: true, target, plan: planBacklog(b.issues, s.contract, trace?.lastDoneByIssue(target.name) ?? {}) };
  };

  app.get("/api/targets/:name/backlog", (c) => {
    const b = backlogOf(c.req.param("name"));
    return b.ok ? c.json(b.plan) : c.json({ errors: b.errors }, b.status);
  });

  app.post("/api/targets/:name/runs", async (c) => {
    if (!runner || !trace) return c.json({ errors: ["this server was started without a runner"] }, 503);
    const body = (await c.req.json().catch(() => null)) as { issue?: unknown; pushWhenDone?: unknown } | null;
    if (typeof body?.issue !== "string") return c.json({ errors: ['send {"issue": "<path>"}'] }, 400);
    if (body.pushWhenDone !== undefined && typeof body.pushWhenDone !== "boolean") return c.json({ errors: ["pushWhenDone must be true or false"] }, 400);
    const b = backlogOf(c.req.param("name"));
    if (!b.ok) return c.json({ errors: b.errors }, b.status);
    const issue = b.plan.issues.find((i) => i.path === body.issue);
    if (!issue) return c.json({ errors: [`"${body.issue}" is not an issue in ${b.target.name}'s backlog`] }, 404);
    if (issue.pick.state !== "pickable") return c.json({ errors: [`${issue.path} can't run now (${issue.pick.state})`] }, 409);
    if (pushing.has(b.target.name)) return c.json({ errors: ["a push is in progress on this target; run when it is over"] }, 409);
    if (installing.has(b.target.name)) return c.json({ errors: ["a skill is being installed on this target; run in a moment"] }, 409);
    if (drainer?.isActive(b.target.name)) return c.json({ errors: ["a drain is running on this target; pause it first"] }, 409);
    const contract = loadContract(b.target.path);
    if (contract.state !== "valid") return c.json({ errors: ["the contract changed and is no longer valid"] }, 409);
    const started = await runner.start({ target: b.target, contract: contract.contract, issue });
    if (!started.ok) return c.json({ errors: started.reasons, dirty: started.dirty, run: started.run }, 409);
    // An explicit flag in the request wins; otherwise the target's auto-push setting decides.
    if ((body.pushWhenDone ?? autoPushOn(config.dataDir, b.target.name)) && contract.contract.push) {
      void started.finished.then((run) => (run.status === "done" ? pushAfter(b.target.name) : undefined));
    }
    return c.json({ run: started.run }, 201);
  });

  // Drain: run pickable issues one after another, optionally only one feature's.
  app.post("/api/targets/:name/drain", async (c) => {
    if (!drainer) return c.json({ errors: ["this server was started without a drainer"] }, 503);
    const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const options = drainOptionsOf(body);
    if (!options.ok) return c.json({ errors: options.errors }, 400);
    if (body.pushWhenDone !== undefined && typeof body.pushWhenDone !== "boolean") return c.json({ errors: ["pushWhenDone must be true or false"] }, 400);
    const b = backlogOf(c.req.param("name"));
    if (!b.ok) return c.json({ errors: b.errors }, b.status);
    const { feature } = options.options;
    if (feature !== null && !b.plan.issues.some((i) => i.feature === feature)) {
      return c.json({ errors: [`"${feature}" is not a feature in ${b.target.name}'s backlog`] }, 404);
    }
    if (pushing.has(b.target.name)) return c.json({ errors: ["a push is in progress on this target; drain when it is over"] }, 409);
    const started = drainer.start(b.target, options.options);
    if (!started.ok) return c.json({ errors: started.reasons }, 409);
    // Only a drain where every run ended done counts as success; anything else leaves its commits for the owner to look at.
    const contract = loadContract(b.target.path);
    if ((body.pushWhenDone ?? autoPushOn(config.dataDir, b.target.name)) && contract.state === "valid" && contract.contract.push) {
      void started.finished.then((d) => (d.runs.length > 0 && d.runs.every((r) => r.status === "done") ? pushAfter(b.target.name) : undefined));
    }
    return c.json({ drain: started.drain }, 201);
  });

  app.post("/api/targets/:name/drain/pause", (c) => {
    if (!drainer?.pause(c.req.param("name"))) return c.json({ errors: ["no drain is running on this target"] }, 409);
    return c.json({ drain: drainer.view(c.req.param("name")) });
  });

  // The target's own app (its dev server): state, start, stop, restart, and its log.
  const appTarget = (name: string) => {
    if (!apps) return { ok: false as const, status: 503 as const, errors: ["this server was started without an app runner"] };
    const target = config.targets.find((t) => t.name === name);
    if (!target) return { ok: false as const, status: 404 as const, errors: [`no target named "${name}"`] };
    if (!existsSync(target.path)) return { ok: false as const, status: 409 as const, errors: [`${target.path} does not exist`] };
    return { ok: true as const, target, apps };
  };
  // The command comes from the contract as it is now, so a change to it applies at the next start.
  const appSpec = (path: string) => {
    const s = loadContract(path);
    if (s.state !== "valid") return { ok: false as const, errors: [`the contract is ${s.state}`] };
    if (!s.contract.run) return { ok: false as const, errors: ["this target's contract has no run command; set one on the Run tab"] };
    return { ok: true as const, run: s.contract.run };
  };

  app.get("/api/targets/:name/app", (c) => {
    const t = appTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const s = loadContract(t.target.path);
    const run = s.state === "valid" ? (s.contract.run ?? null) : null;
    return c.json({
      configured: !!run,
      run: run ? { command: run.command, cwd: run.cwd, port: run.port ?? null, url: run.url ?? null, readyTimeoutSeconds: run.readyTimeoutSeconds } : null,
      suggestion: run ? null : devCommandOf(t.target.path),
      app: t.apps.view(t.target.name),
      agentActive: !!runner?.isActive(t.target.name) || !!drainer?.isActive(t.target.name),
    } satisfies AppPage);
  });

  app.get("/api/targets/:name/app/logs", (c) => {
    const t = appTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const after = Number(c.req.query("after") ?? "0");
    return c.json(t.apps.logs(t.target.name, Number.isInteger(after) && after >= 0 ? after : 0) satisfies AppLogs);
  });

  app.post("/api/targets/:name/app/start", (c) => {
    const t = appTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const spec = appSpec(t.target.path);
    if (!spec.ok) return c.json({ errors: spec.errors }, 409);
    const r = t.apps.start(t.target, spec.run);
    return r.ok ? c.json({ app: r.view }, 201) : c.json({ errors: [r.reason] }, 409);
  });

  app.post("/api/targets/:name/app/stop", async (c) => {
    const t = appTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    return c.json({ app: await t.apps.stop(t.target.name) });
  });

  app.post("/api/targets/:name/app/restart", async (c) => {
    const t = appTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const spec = appSpec(t.target.path);
    if (!spec.ok) return c.json({ errors: spec.errors }, 409);
    const r = await t.apps.restart(t.target, spec.run);
    return r.ok ? c.json({ app: r.view }) : c.json({ errors: [r.reason] }, 409);
  });

  // Set what the Run tab starts: edits the contract and commits only that file.
  app.put("/api/targets/:name/app/config", async (c) => {
    const t = appTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (typeof body?.command !== "string" || body.command.trim() === "") return c.json({ errors: ['send {"command": "npm run dev"}'] }, 400);
    const input = {
      command: body.command,
      ...(typeof body.cwd === "string" && body.cwd !== "" && body.cwd !== "." ? { cwd: body.cwd } : {}),
      ...(typeof body.port === "number" ? { port: body.port } : {}),
      ...(typeof body.url === "string" && body.url !== "" ? { url: body.url } : {}),
    };
    // A run or drain owns the tree and the commit; wait for it.
    if (busy(t.target.name)) return c.json({ errors: ["a run is active on this target; set the command when the run is over"] }, 409);
    const r = await saveRun(t.target.path, input);
    if (!r.ok) return c.json({ errors: [r.error] }, 409);
    bus?.publish({ type: "targets-changed" });
    return c.json(r);
  });

  // What a loop may do without asking, for the run page's Allow buttons.
  app.get("/api/targets/:name/loops/:loop/tools", (c) => {
    const target = config.targets.find((t) => t.name === c.req.param("name"));
    if (!target) return c.json({ errors: [`no target named "${c.req.param("name")}"`] }, 404);
    const s = loadContract(target.path);
    if (s.state !== "valid") return c.json({ errors: ["the contract is missing or invalid"] }, 409);
    const loop = s.contract.loops[c.req.param("loop")];
    if (!loop) return c.json({ errors: [`no loop named "${c.req.param("loop")}"`] }, 404);
    return c.json({ allowedTools: loop.allowedTools ?? [], disallowedTools: loop.disallowedTools ?? [] } satisfies LoopTools);
  });

  app.post("/api/targets/:name/allow", async (c) => {
    const target = config.targets.find((t) => t.name === c.req.param("name"));
    if (!target) return c.json({ errors: [`no target named "${c.req.param("name")}"`] }, 404);
    const body = (await c.req.json().catch(() => null)) as { pattern?: unknown; loop?: unknown } | null;
    if (typeof body?.pattern !== "string" || typeof body?.loop !== "string") {
      return c.json({ errors: ['send {"pattern": "Bash(npm run *)", "loop": "issue"}'] }, 400);
    }
    // A run owns the working tree while it runs; don't commit under it.
    if (busy(target.name)) return c.json({ errors: ["a run is active on this target; allow it when the run is over"] }, 409);
    const r = await allowTool(target.path, body.loop, body.pattern.trim());
    return r.ok ? c.json(r) : c.json({ errors: [r.error] }, 409);
  });

  app.get("/api/targets/:name/inbox", (c) => {
    const b = backlogOf(c.req.param("name"));
    if (!b.ok) return c.json({ errors: b.errors }, b.status);
    const contract = loadContract(b.target.path);
    if (contract.state !== "valid") return c.json({ errors: ["the contract is invalid"] }, 409);
    const items = b.plan.inbox.map((path): InboxItem => {
      const issue = b.plan.issues.find((i) => i.path === path)!;
      const r = trace?.lastRunForIssue(b.target.name, path);
      return {
        issue,
        question: lastComment(readFileSync(join(b.target.path, path), "utf8"), contract.contract),
        run: r ? { id: r.id, status: r.status, startedAt: r.startedAt } : null,
      };
    });
    return c.json(items);
  });

  // Answer an escalation: add the owner's answer and, if asked, send the issue back to the agent.
  app.post("/api/targets/:name/answer", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { issue?: unknown; answer?: unknown; requeue?: unknown } | null;
    if (typeof body?.issue !== "string" || typeof body?.answer !== "string" || !body.answer.trim()) {
      return c.json({ errors: ['send {"issue": "<path>", "answer": "<text>", "requeue": true}'] }, 400);
    }
    const b = backlogOf(c.req.param("name"));
    if (!b.ok) return c.json({ errors: b.errors }, b.status);
    if (!b.plan.inbox.includes(body.issue)) return c.json({ errors: [`${body.issue} is not waiting on an answer`] }, 409);
    if (busy(b.target.name)) return c.json({ errors: ["a run is active on this target; answer when it is over"] }, 409);
    const contract = loadContract(b.target.path);
    if (contract.state !== "valid") return c.json({ errors: ["the contract is invalid"] }, 409);
    const requeue = body.requeue !== false;
    const r = await editIssue(
      b.target.path,
      contract.contract,
      body.issue,
      {
        comment: `Answer from the owner:\n\n${body.answer.trim()}`,
        ...(requeue ? { status: contract.contract.status.pickable[0]! } : {}),
      },
      today(),
      `answer ${body.issue}`,
    );
    return r.ok ? c.json(r) : c.json({ errors: [r.error] }, 409);
  });

  // Triage: set an issue's status and/or add a note, committed as one backlog commit.
  app.post("/api/targets/:name/triage", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { issue?: unknown; status?: unknown; note?: unknown } | null;
    const status = typeof body?.status === "string" && body.status ? body.status : undefined;
    const note = typeof body?.note === "string" && body.note.trim() ? body.note.trim() : undefined;
    if (typeof body?.issue !== "string" || (!status && !note)) {
      return c.json({ errors: ['send {"issue": "<path>", "status": "<status>", "note": "<text>"} with a status, a note or both'] }, 400);
    }
    const b = backlogOf(c.req.param("name"));
    if (!b.ok) return c.json({ errors: b.errors }, b.status);
    const issue = b.plan.issues.find((i) => i.path === body.issue);
    if (!issue) return c.json({ errors: [`"${body.issue}" is not an issue in ${b.target.name}'s backlog`] }, 404);
    if (busy(b.target.name)) return c.json({ errors: ["a run is active on this target; change issues when it is over"] }, 409);
    const contract = loadContract(b.target.path);
    if (contract.state !== "valid") return c.json({ errors: ["the contract is invalid"] }, 409);
    if (status && !knownStatuses(contract.contract).includes(status)) {
      return c.json({ errors: [`"${status}" is not a status the contract knows`] }, 400);
    }
    const changes = status && status !== issue.status ? status : undefined;
    if (!changes && !note) return c.json({ errors: [`${issue.path} is already ${status}`] }, 409);
    const r = await editIssue(
      b.target.path,
      contract.contract,
      issue.path,
      { ...(changes ? { status: changes } : {}), ...(note ? { comment: `Triage note:\n\n${note}` } : {}) },
      today(),
      changes ? `set ${issue.path} to ${changes}` : `note on ${issue.path}`,
    );
    return r.ok ? c.json(r) : c.json({ errors: [r.error] }, 409);
  });

  /** A chat message from the owner: text, pasted images, or both. `error` is unset when the shape itself is wrong. */
  const messageOf = (body: { text?: unknown; images?: unknown; skill?: unknown } | null) => {
    if (body?.text !== undefined && typeof body.text !== "string") return { ok: false as const };
    if (body?.skill !== undefined && body.skill !== null && typeof body.skill !== "string") return { ok: false as const, error: '"skill" must be a skill folder name' };
    const parsed = parseImages(body?.images);
    if (!parsed.ok) return { ok: false as const, error: parsed.error };
    const text = ((body?.text as string | undefined) ?? "").trim();
    if (!text && !parsed.images.length) return { ok: false as const };
    return { ok: true as const, text, images: parsed.images, skill: (body?.skill as string | null | undefined) || null };
  };

  /** The skill the owner picked for a message, if the target really has it. */
  const pickSkill = (targetPath: string, dir: string | null): { ok: true; skill: SkillRef | null } | { ok: false; error: string } => {
    if (!dir) return { ok: true, skill: null };
    const found = listSkills(targetPath).find((s) => s.dir === dir && s.origin !== "loop");
    return found ? { ok: true, skill: skillRefOf(found) } : { ok: false, error: `this project has no skill "${dir}"` };
  };

  // Images pasted into chats. Names are random ids, so a name is the only way to one.
  app.get("/api/chat-images/:file", (c) => {
    const file = c.req.param("file");
    const dir = chat?.service.imagesDir;
    const path = dir && isImageName(file) ? join(dir, file) : null;
    if (!path || !existsSync(path)) return c.json({ errors: ["no such image"] }, 404);
    const type = imageType(file) ?? (file.endsWith(".pdf") ? "application/pdf" : null);
    // Only pictures and PDFs open in the browser; any other file is downloaded, never run from this origin.
    return c.body(readFileSync(path), 200, {
      "content-type": type ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
      ...(type ? {} : { "content-disposition": `attachment; filename="${attachmentLabel(file)}"` }),
      "cache-control": "private, max-age=31536000, immutable",
    });
  });

  const projectChatTarget = (name: string) => {
    if (!chat) return { ok: false as const, status: 503 as const, errors: ["this server was started without chat"] };
    const target = config.targets.find((t) => t.name === name);
    if (!target) return { ok: false as const, status: 404 as const, errors: [`no target named "${name}"`] };
    if (!existsSync(target.path)) return { ok: false as const, status: 409 as const, errors: [`folder not found: ${target.path}`] };
    const contract = loadContract(target.path);
    if (contract.state !== "valid") return { ok: false as const, status: 409 as const, errors: ["the target contract is missing or invalid"] };
    return { ok: true as const, target, contract: contract.contract, chat };
  };

  app.get("/api/targets/:name/project-chat", (c) => {
    const t = projectChatTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const messages = t.chat.store.messages(t.target.name, PROJECT_CHAT_KEY).map((m): ChatMessageView => ({ ...m, prose: m.text, proposal: null }));
    return c.json({ messages, live: t.chat.service.live(t.target.name, PROJECT_CHAT_KEY) } satisfies ChatView);
  });

  app.post("/api/targets/:name/project-chat", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { text?: unknown; images?: unknown; skill?: unknown } | null;
    const said = messageOf(body);
    if (!said.ok) return c.json({ errors: [said.error ?? 'send {"text": "<message>", "images": ["<data URL>"]}'] }, 400);
    const t = projectChatTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const skill = pickSkill(t.target.path, said.skill);
    if (!skill.ok) return c.json({ errors: [skill.error] }, 400);
    const result = t.chat.service.sendProject(t.target, t.contract, said.text, said.images, skill.skill);
    return result.ok ? c.json({ sent: true }, 202) : c.json({ errors: [result.error] }, 409);
  });

  app.post("/api/targets/:name/project-chat/stop", (c) => {
    const t = projectChatTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    return t.chat.service.stop(t.target.name, PROJECT_CHAT_KEY) ? c.json({ stopping: true }, 202) : c.json({ errors: ["the agent is not answering"] }, 409);
  });

  // Skills: what a target's agents can use, and installing more from GitHub without a CLI.
  const skillsTarget = (name: string) => {
    const target = config.targets.find((t) => t.name === name);
    if (!target) return { ok: false as const, status: 404 as const, errors: [`no target named "${name}"`] };
    if (!existsSync(target.path)) return { ok: false as const, status: 409 as const, errors: [`folder not found: ${target.path}`] };
    return { ok: true as const, target };
  };

  app.get("/api/targets/:name/skills", (c) => {
    const t = skillsTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    return c.json({ skills: listSkills(t.target.path) } satisfies SkillsView);
  });

  // Fetches the repo and says which skills are in it. Nothing is written to the target yet.
  app.post("/api/targets/:name/skills/lookup", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { url?: unknown } | null;
    if (typeof body?.url !== "string") return c.json({ errors: ['send {"url": "<GitHub link>"}'] }, 400);
    const t = skillsTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const r = await skills.inspect(t.target.path, body.url);
    return r.ok ? c.json(r.inspected satisfies SkillLookup) : c.json({ errors: [r.error] }, 422);
  });

  app.post("/api/targets/:name/skills/install", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { stage?: unknown; skills?: unknown; replace?: unknown } | null;
    if (typeof body?.stage !== "string" || !Array.isArray(body.skills) || !body.skills.every((d) => typeof d === "string")) {
      return c.json({ errors: ['send {"stage": "<lookup id>", "skills": ["<folder>"], "replace": false}'] }, 400);
    }
    const t = skillsTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    if (!existsSync(join(t.target.path, ".git"))) return c.json({ errors: ["the target is not a git repository, so the skill can't be committed"] }, 409);
    if (busy(t.target.name)) return c.json({ errors: ["a run, drain or push is active on this target; install when it is over"] }, 409);
    installing.add(t.target.name);
    try {
      const r = await skills.install(t.target.path, body.stage, body.skills as string[], body.replace === true);
      if (!r.ok) return c.json({ errors: [r.error] }, 409);
      return c.json({ commit: r.commit, installed: r.installed, skills: listSkills(t.target.path) } satisfies SkillInstalled);
    } finally {
      installing.delete(t.target.name);
    }
  });

  // Triage chat: one kept agent session per issue. The agent reads; Apply writes.
  const chatTarget = (name: string, issue: unknown) => {
    if (!chat) return { ok: false as const, status: 503 as const, errors: ["this server was started without the triage chat"] };
    const b = backlogOf(name);
    if (!b.ok) return b;
    if (typeof issue !== "string" || !b.plan.issues.some((i) => i.path === issue)) {
      return { ok: false as const, status: 404 as const, errors: [`"${String(issue)}" is not an issue in ${b.target.name}'s backlog`] };
    }
    const contract = loadContract(b.target.path);
    if (contract.state !== "valid") return { ok: false as const, status: 409 as const, errors: ["the contract is invalid"] };
    return { ok: true as const, target: b.target, contract: contract.contract, issue, chat };
  };

  app.get("/api/targets/:name/chat", (c) => {
    const t = chatTarget(c.req.param("name"), c.req.query("issue"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const messages = t.chat.store.messages(t.target.name, t.issue).map((m): ChatMessageView => {
      if (m.role !== "agent") return { ...m, prose: m.text, proposal: null };
      const prose = withoutProposal(m.text);
      if (m.appliedCommit) return { ...m, prose, proposal: { state: "applied", commit: m.appliedCommit } };
      const p = previewOf(t.target.path, t.contract, m, today());
      if (p.ok) {
        return { ...m, prose, proposal: { state: "ready", diff: lineDiff(p.current, p.plan.issueText), newFiles: p.plan.newFiles } };
      }
      return { ...m, prose, proposal: p.error === "this reply has no proposal" ? null : { state: "blocked", reason: p.error } };
    });
    return c.json({ messages, live: t.chat.service.live(t.target.name, t.issue) } satisfies ChatView);
  });

  app.post("/api/targets/:name/chat", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { issue?: unknown; text?: unknown; images?: unknown; skill?: unknown } | null;
    const said = messageOf(body);
    if (!said.ok) return c.json({ errors: [said.error ?? 'send {"issue": "<path>", "text": "<message>", "images": ["<data URL>"]}'] }, 400);
    const t = chatTarget(c.req.param("name"), body!.issue);
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const skill = pickSkill(t.target.path, said.skill);
    if (!skill.ok) return c.json({ errors: [skill.error] }, 400);
    const r = t.chat.service.send(t.target, t.contract, t.issue, said.text, said.images, skill.skill);
    return r.ok ? c.json({ sent: true }, 202) : c.json({ errors: [r.error] }, 409);
  });

  app.post("/api/targets/:name/chat/stop", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { issue?: unknown } | null;
    const t = chatTarget(c.req.param("name"), body?.issue);
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    return t.chat.service.stop(t.target.name, t.issue) ? c.json({ stopping: true }, 202) : c.json({ errors: ["the agent is not answering"] }, 409);
  });

  app.post("/api/targets/:name/chat/apply", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { issue?: unknown; message?: unknown } | null;
    if (typeof body?.message !== "number") return c.json({ errors: ['send {"issue": "<path>", "message": <reply id>}'] }, 400);
    const t = chatTarget(c.req.param("name"), body.issue);
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    if (busy(t.target.name)) return c.json({ errors: ["a run is active on this target; apply when it is over"] }, 409);
    if (t.chat.service.isActive(t.target.name, t.issue)) return c.json({ errors: ["the agent is still answering; apply when it is done"] }, 409);
    const r = await t.chat.service.apply(t.target, t.contract, t.issue, body.message);
    return r.ok ? c.json(r) : c.json({ errors: [r.error] }, 409);
  });

  // New issues from the UI: an intake chat per draft, and the quick form. Both write only new
  // files, commit only them, and can start a run on the first new issue that can run.
  const intakeTarget = (name: string) => {
    if (!chat) return { ok: false as const, status: 503 as const, errors: ["this server was started without the triage chat"] };
    const b = backlogOf(name);
    if (!b.ok) return b;
    const contract = loadContract(b.target.path);
    if (contract.state !== "valid") return { ok: false as const, status: 409 as const, errors: ["the contract is invalid"] };
    const own: FilingTarget = { name: b.target.name, path: b.target.path, contract: contract.contract };
    // A grouped target that can't be read right now is left out: nothing can be filed there.
    const peers = peersOf(config, b.target.name).flatMap((p): Peer[] => {
      const pb = backlogOf(p.name);
      const pc = loadContract(p.path);
      return pb.ok && pc.state === "valid" ? [{ name: p.name, path: p.path, contract: pc.contract, issues: pb.plan.issues }] : [];
    });
    return { ok: true as const, target: b.target, plan: b.plan, contract: contract.contract, chat, own, peers };
  };
  const featuresOf = (issues: PlannedIssue[]) => [...new Set(issues.map((i) => i.feature).filter((f): f is string => !!f))];
  const draftOf = (v: unknown) => (typeof v === "string" && /^[a-z0-9-]{8,64}$/.test(v) ? v : null);

  /** After new issues are committed: start a run on the first that can run, if asked. */
  const runFirst = async (name: string, files: string[]): Promise<Pick<CreatedView, "run" | "runRefused">> => {
    if (!runner) return { runRefused: ["this server was started without a runner"] };
    if (pushing.has(name)) return { runRefused: ["a push is in progress on this target"] };
    if (drainer?.isActive(name)) return { runRefused: ["a drain is running on this target"] };
    const b = backlogOf(name);
    if (!b.ok) return { runRefused: b.errors };
    const issue = files.map((f) => b.plan.issues.find((i) => i.path === f)).find((i) => i?.pick.state === "pickable");
    if (!issue) return { runRefused: ["none of the new issues can run yet (check their status and dependencies)"] };
    const contract = loadContract(b.target.path);
    if (contract.state !== "valid") return { runRefused: ["the contract is invalid"] };
    const started = await runner.start({ target: b.target, contract: contract.contract, issue });
    if (!started.ok) return { runRefused: started.reasons };
    if (contract.contract.push && autoPushOn(config.dataDir, name)) {
      void started.finished.then((run) => (run.status === "done" ? pushAfter(name) : undefined));
    }
    return { run: { id: started.run.id } };
  };

  /** The same across a filing's targets: the first run that starts, in the order the targets were filed. */
  const runFirstOf = async (own: string, created: { target: string; files: string[] }[]): Promise<Pick<CreatedView, "run" | "runRefused">> => {
    const refused: string[] = [];
    for (const part of created) {
      const r = await runFirst(part.target, part.files);
      if (r.run) return { run: part.target === own ? r.run : { ...r.run, target: part.target } };
      refused.push(...(r.runRefused ?? []).map((why) => (created.length > 1 ? `${part.target}: ${why}` : why)));
    }
    return { runRefused: refused };
  };

  app.get("/api/targets/:name/intake/info", (c) => {
    const t = intakeTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const prefix = intakeKey("");
    const drafts = t.chat.store
      .drafts(t.target.name, prefix)
      .map((d): IntakeDraft => ({ id: d.key.slice(prefix.length), firstText: d.firstText, at: d.at, appliedCommit: d.appliedCommit }));
    return c.json({
      drafts,
      statuses: knownStatuses(t.contract),
      pickable: t.contract.status.pickable,
      features: featuresOf(t.plan.issues),
      peers: t.peers.map((p) => ({ name: p.name, features: featuresOf(p.issues) })),
      template: `## What\n\n\n\n${t.contract.acceptance}\n\n- \n\n${t.contract.comments}\n`,
    } satisfies IntakeInfo);
  });

  app.get("/api/targets/:name/intake", (c) => {
    const t = intakeTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const draft = draftOf(c.req.query("draft"));
    if (!draft) return c.json({ errors: ["send ?draft=<id>"] }, 400);
    const k = intakeKey(draft);
    const messages = t.chat.store.messages(t.target.name, k).map((m): ChatMessageView => {
      if (m.role !== "agent") return { ...m, prose: m.text, proposal: null };
      const prose = withoutProposal(m.text);
      if (m.appliedCommit) return { ...m, prose, proposal: { state: "applied", commit: m.appliedCommit } };
      const p = intakePreviewOf(t.own, t.peers, m, today());
      if (p.ok) {
        const contracts = new Map([t.own, ...t.peers].map((x) => [x.name, x.contract]));
        const parts = p.parts.map((part): ProposalPart => {
          const c = contracts.get(part.target)!;
          const runnable = part.files.some((f) => c.status.pickable.includes(c.status.pattern.exec(f.text)?.[1] ?? ""));
          return { target: part.target, feature: part.feature, newFiles: part.files, runnable };
        });
        const mine = parts.find((x) => x.target === t.own.name);
        const others = parts.filter((x) => x !== mine);
        return {
          ...m,
          prose,
          proposal: {
            state: "ready",
            diff: [],
            newFiles: mine?.newFiles ?? [],
            feature: mine?.feature ?? "",
            runnable: parts.some((x) => x.runnable),
            ...(others.length ? { others } : {}),
          },
        };
      }
      return { ...m, prose, proposal: p.error === "this reply has no proposal" ? null : { state: "blocked", reason: p.error } };
    });
    return c.json({ messages, live: t.chat.service.live(t.target.name, k) } satisfies ChatView);
  });

  app.post("/api/targets/:name/intake", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { draft?: unknown; text?: unknown; images?: unknown; skill?: unknown } | null;
    const said = messageOf(body);
    if (!said.ok) return c.json({ errors: [said.error ?? 'send {"text": "<message>", "images": ["<data URL>"], "draft": "<id, after the first>"}'] }, 400);
    const t = intakeTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const draft = body!.draft === undefined ? randomUUID() : draftOf(body!.draft);
    if (!draft) return c.json({ errors: ["that is not a draft id"] }, 400);
    const skill = pickSkill(t.target.path, said.skill);
    if (!skill.ok) return c.json({ errors: [skill.error] }, 400);
    const r = t.chat.service.sendIntake(t.target, t.contract, t.plan.issues, draft, said.text, said.images, t.peers, skill.skill);
    return r.ok ? c.json({ draft }, 202) : c.json({ errors: [r.error] }, 409);
  });

  app.post("/api/targets/:name/intake/stop", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { draft?: unknown } | null;
    const t = intakeTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const draft = draftOf(body?.draft);
    if (!draft) return c.json({ errors: ['send {"draft": "<id>"}'] }, 400);
    return t.chat.service.stop(t.target.name, intakeKey(draft)) ? c.json({ stopping: true }, 202) : c.json({ errors: ["the agent is not answering"] }, 409);
  });

  app.post("/api/targets/:name/intake/discard", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { draft?: unknown } | null;
    const t = intakeTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const draft = draftOf(body?.draft);
    if (!draft) return c.json({ errors: ['send {"draft": "<id>"}'] }, 400);
    return t.chat.service.forgetIntake(t.target.name, draft) ? c.json({ discarded: true }) : c.json({ errors: ["the agent is still answering; stop it first"] }, 409);
  });

  app.post("/api/targets/:name/intake/apply", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { draft?: unknown; message?: unknown; feature?: unknown; folders?: unknown; run?: unknown } | null;
    const draft = draftOf(body?.draft);
    if (!draft || typeof body?.message !== "number") return c.json({ errors: ['send {"draft": "<id>", "message": <reply id>, "feature": "<folder>", "folders": {"<other target>": "<folder>"}, "run": true}'] }, 400);
    if (body.feature !== undefined && typeof body.feature !== "string") return c.json({ errors: ["feature must be a folder name"] }, 400);
    const folders: Record<string, string> = {};
    if (body.folders !== undefined) {
      const f = body.folders;
      if (typeof f !== "object" || f === null || Array.isArray(f) || !Object.values(f).every((v) => typeof v === "string")) {
        return c.json({ errors: ["folders must map a target name to a folder name"] }, 400);
      }
      Object.assign(folders, f);
    }
    const t = intakeTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const own = (body.feature as string | undefined)?.trim();
    if (own) folders[t.own.name] = own;
    if (t.chat.service.isActive(t.target.name, intakeKey(draft))) return c.json({ errors: ["the agent is still answering; apply when it is done"] }, 409);
    // Every target the proposal files in must be idle, not only this one.
    const reply = t.chat.store.get(body.message);
    const preview = reply ? intakePreviewOf(t.own, t.peers, reply, today(), folders) : null;
    const involved = preview?.ok ? preview.parts.map((p) => p.target) : [t.target.name];
    const busyOne = involved.find((n) => busy(n));
    if (busyOne) return c.json({ errors: [`a run is active on ${busyOne}; apply when it is over`] }, 409);
    const r = await t.chat.service.applyIntake(t.own, t.peers, draft, body.message, folders);
    if (!r.ok) return c.json({ errors: [r.error] }, 409);
    const created = r.parts ?? [{ target: t.target.name, files: r.files }];
    const started = body.run === true ? await runFirstOf(t.target.name, created) : {};
    return c.json({ commit: r.commit, files: r.files, ...(r.parts ? { parts: r.parts } : {}), ...started } satisfies CreatedView);
  });

  app.post("/api/targets/:name/issues", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { feature?: unknown; title?: unknown; status?: unknown; body?: unknown; run?: unknown } | null;
    const title = typeof body?.title === "string" ? body.title.trim() : "";
    if (typeof body?.feature !== "string" || !title || title.includes("\n") || typeof body?.status !== "string" || typeof body?.body !== "string") {
      return c.json({ errors: ['send {"feature": "<folder>", "title": "<one line>", "status": "<status>", "body": "<markdown>", "run": false}'] }, 400);
    }
    const t = intakeTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    if (!knownStatuses(t.contract).includes(body.status)) return c.json({ errors: [`"${body.status}" is not a status the contract knows`] }, 400);
    const slug = slugOf(title);
    if (!slug) return c.json({ errors: ["the title needs at least one letter or digit for the file name"] }, 400);
    if (busy(t.target.name)) return c.json({ errors: ["a run is active on this target; add issues when it is over"] }, 409);
    const p = planInFolder(t.target.path, t.contract, body.feature.trim(), [{ slug, title, status: body.status, body: body.body }], today());
    if (!p.ok) return c.json({ errors: [p.error] }, 400);
    const r = await commitNewFiles(t.target.path, t.contract, p.plan.files);
    if (!r.ok) return c.json({ errors: [r.error] }, 409);
    const started = body.run === true ? await runFirst(t.target.name, r.files) : {};
    return c.json({ commit: r.commit, files: r.files, ...started } satisfies CreatedView, 201);
  });

  // Work branches: the contract opts in with `workBranches`. Listing is local and instant; switching
  // needs a clean tree and an idle target, since the backlog on disk changes with the branch.
  const branchTarget = (name: string) => {
    const target = config.targets.find((t) => t.name === name);
    if (!target) return { ok: false as const, status: 404 as const, errors: [`no target named "${name}"`] };
    if (!existsSync(target.path)) return { ok: false as const, status: 409 as const, errors: [`folder not found: ${target.path}`] };
    const s = loadContract(target.path);
    if (s.state !== "valid") return { ok: false as const, status: 409 as const, errors: ["the contract is missing or invalid"] };
    if (!s.contract.workBranches) return { ok: false as const, status: 404 as const, errors: [`${name}'s factory.config.json has no "workBranches", so the factory stays on ${s.contract.branch}`] };
    return { ok: true as const, target, contract: s.contract };
  };

  app.get("/api/targets/:name/branches", async (c) => {
    const t = branchTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    return c.json(await branchesView(t.target.path, t.contract) satisfies BranchesView);
  });

  app.post("/api/targets/:name/branch", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { name?: unknown; create?: unknown } | null;
    if (typeof body?.name !== "string") return c.json({ errors: ['send {"name": "<branch>", "create": true|false}'] }, 400);
    const t = branchTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    if (busy(t.target.name)) return c.json({ errors: ["a run or a push is active on this target; switch branches when it is over"] }, 409);
    const r = await switchBranch(t.target.path, t.contract, body.name.trim(), body.create === true);
    if (!r.ok) return c.json({ errors: [r.error] }, 409);
    bus?.publish({ type: "targets-changed" });
    bus?.publish({ type: "backlog-changed", target: t.target.name });
    return c.json({ ...(await branchesView(t.target.path, t.contract)), created: r.created } satisfies BranchesView & { created: boolean });
  });

  // Push: the contract opts in with `push`. Never forced; see driver/push.ts.
  const pushTarget = (name: string) => {
    const target = config.targets.find((t) => t.name === name);
    if (!target) return { ok: false as const, status: 404 as const, errors: [`no target named "${name}"`] };
    if (!existsSync(target.path)) return { ok: false as const, status: 409 as const, errors: [`folder not found: ${target.path}`] };
    const s = loadContract(target.path);
    if (s.state !== "valid") return { ok: false as const, status: 409 as const, errors: ["the contract is missing or invalid"] };
    const push = s.contract.push;
    if (!push) return { ok: false as const, status: 404 as const, errors: [`${name}'s factory.config.json has no "push" section, so the factory doesn't push it`] };
    return { ok: true as const, target, contract: { ...s.contract, push } };
  };

  // ?fetch=1 asks the remote first (network); without it the answer is local and instant.
  app.get("/api/targets/:name/push", async (c) => {
    const t = pushTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const fetchError = c.req.query("fetch") && !pushing.has(t.target.name) ? await fetchRemote(t.target.path, t.contract.push, await effectiveBranch(t.target.path, t.contract)) : null;
    const state = await pushState(t.target.path, t.contract, fetchError);
    return c.json({ ...state, pushing: pushing.has(t.target.name), last: lastPush.get(t.target.name) ?? null } satisfies PushView);
  });

  // Whether runs and drains push by themselves when they end done. Off until the owner turns it on.
  app.get("/api/targets/:name/push/auto", (c) => {
    const t = pushTarget(c.req.param("name"));
    return t.ok ? c.json({ on: autoPushOn(config.dataDir, t.target.name) }) : c.json({ errors: t.errors }, t.status);
  });
  app.put("/api/targets/:name/push/auto", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { on?: unknown } | null;
    if (typeof body?.on !== "boolean") return c.json({ errors: ['send {"on": true} or {"on": false}'] }, 400);
    const t = pushTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    setAutoPush(config.dataDir, t.target.name, body.on);
    return c.json({ on: body.on });
  });

  app.post("/api/targets/:name/push/commit", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { files?: unknown; message?: unknown } | null;
    const files = Array.isArray(body?.files) && body.files.every((f) => typeof f === "string") ? (body.files as string[]) : null;
    if (!files || typeof body?.message !== "string" || !body.message.trim()) {
      return c.json({ errors: ['send {"files": ["<path>", ...], "message": "<commit message>"}'] }, 400);
    }
    const t = pushTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    if (busy(t.target.name)) return c.json({ errors: ["a run or a push is active on this target; commit when it is over"] }, 409);
    const r = await commitFiles(t.target.path, files, body.message.trim());
    return r.ok ? c.json(r) : c.json({ errors: [r.error] }, 409);
  });

  app.post("/api/targets/:name/push", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { head?: unknown } | null;
    if (typeof body?.head !== "string") return c.json({ errors: ['send {"head": "<the commit you saw>"}'] }, 400);
    const t = pushTarget(c.req.param("name"));
    if (!t.ok) return c.json({ errors: t.errors }, t.status);
    const name = t.target.name;
    if (busy(name)) return c.json({ errors: ["a run or a push is active on this target; push when it is over"] }, 409);
    const s = await pushState(t.target.path, t.contract);
    const reasons = [
      ...(s.onBranch ? [] : [`the target is not on ${branchesText(t.contract)}`]),
      ...(s.dirty.length ? [`${s.dirty.length} uncommitted file(s); commit or discard them first`] : []),
      ...(s.head !== body.head ? ["new commits arrived since you looked; review them and push again"] : []),
    ];
    if (reasons.length) return c.json({ errors: reasons }, 409);
    const r = await runPush(name, t.target.path, t.contract);
    return c.json(r, r.ok ? 200 : 409);
  });

  app.post("/api/runs/:id/stop", (c) => {
    if (!runner) return c.json({ errors: ["this server was started without a runner"] }, 503);
    if (!runner.stop(c.req.param("id"))) return c.json({ errors: ["that run is not running"] }, 409);
    return c.json({ stopping: true }, 202);
  });

  app.get("/api/targets/:name/runs", (c) => {
    const target = config.targets.find((t) => t.name === c.req.param("name"));
    if (!target) return c.json({ errors: [`no target named "${c.req.param("name")}"`] }, 404);
    const limit = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? 100) || 100));
    const issue = c.req.query("issue") || undefined;
    return c.json((trace?.listRuns(target.name, { ...(issue ? { issue } : {}), limit }) ?? []) satisfies RunSummary[]);
  });

  app.get("/api/runs/:id", (c) => {
    const run = trace?.getRun(c.req.param("id"));
    if (!run) return c.json({ errors: [`no run ${c.req.param("id")}`] }, 404);
    return c.json({ run, phases: trace!.phases(run.id), gates: trace!.gateResults(run.id), live: runner?.liveState(run.id) ?? null } satisfies RunView);
  });

  app.get("/api/runs/:id/events", (c) => {
    const run = trace?.getRun(c.req.param("id"));
    if (!run) return c.json({ errors: [`no run ${c.req.param("id")}`] }, 404);
    const after = Number(c.req.query("after") ?? 0) || 0;
    return c.json({ events: trace!.events(run.id, after) } satisfies RunEvents);
  });

  // Only paths the backlog glob matched are served, so this cannot read arbitrary files.
  app.get("/api/targets/:name/issue", (c) => {
    const b = backlogOf(c.req.param("name"));
    if (!b.ok) return c.json({ errors: b.errors }, b.status);
    const path = c.req.query("path") ?? "";
    const issue = b.plan.issues.find((i) => i.path === path);
    if (!issue) return c.json({ errors: [`"${path}" is not an issue in ${b.target.name}'s backlog`] }, 404);
    const markdown = readFileSync(join(b.target.path, issue.path), "utf8");
    const contract = loadContract(b.target.path);
    const statuses = contract.state === "valid" ? knownStatuses(contract.contract) : [];
    return c.json({ issue, markdown, statuses } satisfies IssueDetail);
  });

  // One stream for all live updates. A ping every 15 s keeps proxies from closing it.
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const queue: string[] = [];
      let wake: (() => void) | undefined;
      let timer: NodeJS.Timeout | undefined;
      const unsubscribe = bus?.subscribe((e) => {
        queue.push(JSON.stringify(e));
        wake?.();
      });
      // Closing the stream must also clear the ping timer, or every closed tab leaves one behind.
      stream.onAbort(() => {
        unsubscribe?.();
        clearTimeout(timer);
        wake?.();
      });
      await stream.writeSSE({ event: "hello", data: "{}" });
      for (;;) {
        while (queue.length && !stream.aborted) await stream.writeSSE({ event: "factory", data: queue.shift()! });
        // The abort can land while a write is in flight; check before arming a new timer.
        if (stream.aborted) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
          timer = setTimeout(resolve, 15_000);
        });
        clearTimeout(timer);
        if (stream.aborted) break;
        if (!queue.length) await stream.writeSSE({ event: "ping", data: "{}" });
      }
    }),
  );

  return app;
}

type DrainOptionsResult = { ok: true; options: DrainOptions } | { ok: false; errors: string[] };

/** A drain request's body: every field optional; limits are positive numbers or absent/null for none. */
function drainOptionsOf(body: Record<string, unknown>): DrainOptionsResult {
  const errors: string[] = [];
  const limit = (key: string): number | null => {
    const v = body[key];
    if (v === undefined || v === null) return null;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      errors.push(`${key} must be a positive number, or null for no limit`);
      return null;
    }
    return v;
  };
  const feature = body.feature ?? null;
  if (feature !== null && (typeof feature !== "string" || feature === "")) errors.push("feature must be a folder name, or null for all");
  const stop = body.stopOnEscalation ?? true;
  if (typeof stop !== "boolean") errors.push("stopOnEscalation must be true or false");
  const options: DrainOptions = {
    feature: typeof feature === "string" ? feature : null,
    maxIssues: limit("maxIssues"),
    maxCostUsd: limit("maxCostUsd"),
    maxPremiumRequests: limit("maxPremiumRequests"),
    maxMinutes: limit("maxMinutes"),
    stopOnEscalation: stop !== false,
  };
  return errors.length ? { ok: false, errors } : { ok: true, options };
}
