import { DatabaseSync } from "node:sqlite";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AgentEvent } from "../agents/events.ts";
import { addUsage, type Usage, type UsageUnit } from "../core/usage.ts";

export type RunStatus = "running" | "done" | "failed" | "aborted" | "escalated" | "timed-out";
export type PhaseName = "preflight" | "agent" | "stop-hook" | "verify" | "correct" | "escalate";
export type PhaseStatus = "running" | "done" | "failed" | "aborted";

export type Run = {
  id: string;
  target: string;
  issue: string;
  loop: string;
  /** The adapter that ran it, e.g. "claude" or "copilot". */
  agent: string;
  prompt: string;
  status: RunStatus;
  startedAt: string;
  endedAt: string | null;
  sessionId: string;
  /** Over the agent and its corrections, in the agent's unit. */
  usage: Usage | null;
  turns: number | null;
  error: string | null;
  /** HEAD when preflight passed; null if the run never got that far. */
  headAtStart: string | null;
  /** Where a stopped run's leftover changes went. */
  stash: string | null;
  /** Commits made during the run, "sha subject", oldest first. */
  commits: string[];
};

export type Phase = { id: number; runId: string; name: PhaseName; status: PhaseStatus; startedAt: string; endedAt: string | null };

export type StoredEvent = { id: number; runId: string; phaseId: number | null; at: string; event: AgentEvent };

/** A run as the history list shows it. */
export type RunSummary = Run & { corrections: number };

export type StoredGate = { id: number; runId: string; phaseId: number; attempt: number; name: string; passed: boolean; detail: string };

/**
 * Run history (SSSF-derived): SQLite is the index, one raw JSONL file per run is the permanent record.
 * Readers poll with a cursor (`id > ?`), so live view and history use the same query.
 */
export class TraceStore {
  readonly db: DatabaseSync;
  readonly rawDir: string;

  constructor(dataDir: string, now: () => Date = () => new Date()) {
    mkdirSync(dataDir, { recursive: true });
    this.rawDir = join(dataDir, "runs");
    mkdirSync(this.rawDir, { recursive: true });
    this.now = now;
    this.db = new DatabaseSync(join(dataDir, "factory.sqlite"));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, target TEXT NOT NULL, issue TEXT NOT NULL, loop TEXT NOT NULL, prompt TEXT NOT NULL,
        status TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, session_id TEXT NOT NULL,
        cost_usd REAL, turns INTEGER, error TEXT
      );
      CREATE TABLE IF NOT EXISTS phases (
        id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id), name TEXT NOT NULL,
        status TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id), phase_id INTEGER,
        at TEXT NOT NULL, event TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gate_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id), phase_id INTEGER NOT NULL,
        attempt INTEGER NOT NULL, name TEXT NOT NULL, passed INTEGER NOT NULL, detail TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_run ON events(run_id, id);
      CREATE INDEX IF NOT EXISTS runs_target ON runs(target, started_at);
    `);
    // Columns added after the first schema; add them to older databases.
    const have = new Set((this.db.prepare(`PRAGMA table_info(runs)`).all() as { name: string }[]).map((c) => c.name));
    // cost_usd holds the usage amount; usage_unit says in what (NULL: an older run, dollars). NULL agent: claude.
    for (const [col, type] of [["head_at_start", "TEXT"], ["stash", "TEXT"], ["commits", "TEXT"], ["agent", "TEXT"], ["usage_unit", "TEXT"]] as const) {
      if (!have.has(col)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${col} ${type}`);
    }
  }

  private now: () => Date;
  private ts = () => this.now().toISOString();

  createRun(r: Pick<Run, "id" | "target" | "issue" | "loop" | "prompt" | "sessionId"> & { agent?: string }): Run {
    this.db
      .prepare(`INSERT INTO runs (id, target, issue, loop, agent, prompt, status, started_at, session_id) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`)
      .run(r.id, r.target, r.issue, r.loop, r.agent ?? "claude", r.prompt, this.ts(), r.sessionId);
    return this.getRun(r.id)!;
  }

  finishRun(
    id: string,
    f: {
      status: Exclude<RunStatus, "running">;
      usage?: Usage | null;
      turns?: number | null;
      error?: string | null;
      stash?: string | null;
      commits?: string[];
    },
  ) {
    this.db
      .prepare(
        `UPDATE runs SET status = ?, ended_at = ?, cost_usd = COALESCE(?, cost_usd), usage_unit = COALESCE(?, usage_unit),
         turns = COALESCE(?, turns), error = ?, stash = COALESCE(?, stash), commits = COALESCE(?, commits) WHERE id = ?`,
      )
      .run(f.status, this.ts(), f.usage?.amount ?? null, f.usage?.unit ?? null, f.turns ?? null, f.error ?? null, f.stash ?? null, f.commits ? JSON.stringify(f.commits) : null, id);
  }

  setHeadAtStart(id: string, head: string) {
    this.db.prepare(`UPDATE runs SET head_at_start = ? WHERE id = ?`).run(head, id);
  }

  startPhase(runId: string, name: PhaseName): number {
    const r = this.db.prepare(`INSERT INTO phases (run_id, name, status, started_at) VALUES (?, ?, 'running', ?)`).run(runId, name, this.ts());
    return Number(r.lastInsertRowid);
  }

  endPhase(phaseId: number, status: Exclude<PhaseStatus, "running">) {
    this.db.prepare(`UPDATE phases SET status = ?, ended_at = ? WHERE id = ?`).run(status, this.ts(), phaseId);
  }

  addEvent(runId: string, phaseId: number | null, event: AgentEvent): number {
    const r = this.db.prepare(`INSERT INTO events (run_id, phase_id, at, event) VALUES (?, ?, ?, ?)`).run(runId, phaseId, this.ts(), JSON.stringify(event));
    return Number(r.lastInsertRowid);
  }

  addGateResult(runId: string, phaseId: number, attempt: number, g: { name: string; passed: boolean; detail: string }) {
    this.db
      .prepare(`INSERT INTO gate_results (run_id, phase_id, attempt, name, passed, detail) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(runId, phaseId, attempt, g.name, g.passed ? 1 : 0, g.detail);
  }

  gateResults(runId: string): StoredGate[] {
    return (this.db.prepare(`SELECT * FROM gate_results WHERE run_id = ? ORDER BY id`).all(runId) as Record<string, any>[]).map((g) => ({
      id: g.id,
      runId: g.run_id,
      phaseId: g.phase_id,
      attempt: g.attempt,
      name: g.name,
      passed: g.passed === 1,
      detail: g.detail,
    }));
  }

  /** The exact bytes the agent printed, one file per run. */
  appendRaw(runId: string, line: string) {
    appendFileSync(this.rawPath(runId), line.endsWith("\n") ? line : `${line}\n`);
  }

  rawPath(runId: string) {
    return join(this.rawDir, `${runId}.jsonl`);
  }

  /** The newest runs across all targets, newest first. */
  recentRuns(limit: number): Run[] {
    return (this.db.prepare(`SELECT * FROM runs ORDER BY started_at DESC LIMIT ?`).all(limit) as Record<string, any>[]).map(toRun);
  }

  /** What one agent's runs started since `since` (ISO) used, in that agent's unit, and how many there were. */
  usageSince(agent: string, since: string): { usage: Usage | null; runs: number } {
    const rows = this.db
      .prepare(`SELECT cost_usd, usage_unit FROM runs WHERE COALESCE(agent, 'claude') = ? AND started_at >= ?`)
      .all(agent, since) as { cost_usd: number | null; usage_unit: string | null }[];
    let usage: Usage | null = null;
    for (const r of rows) {
      if (r.cost_usd !== null) usage = addUsage(usage, { amount: r.cost_usd, unit: (r.usage_unit ?? "usd") as UsageUnit });
    }
    return { usage, runs: rows.length };
  }

  getRun(id: string): Run | null {
    const row = this.db.prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as Record<string, any> | undefined;
    return row ? toRun(row) : null;
  }

  activeRun(target: string): Run | null {
    const row = this.db.prepare(`SELECT * FROM runs WHERE target = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1`).get(target) as
      | Record<string, any>
      | undefined;
    return row ? toRun(row) : null;
  }

  /** Runs of a target, newest first; optionally of one issue. */
  listRuns(target: string, { issue, limit = 100 }: { issue?: string; limit?: number } = {}): RunSummary[] {
    const sql = `SELECT r.*, (SELECT COUNT(*) FROM phases p WHERE p.run_id = r.id AND p.name = 'correct') AS corrections
                 FROM runs r WHERE r.target = ? ${issue ? "AND r.issue = ?" : ""}
                 ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?`;
    const args = issue ? [target, issue, limit] : [target, limit];
    return (this.db.prepare(sql).all(...args) as Record<string, any>[]).map((r) => ({ ...toRun(r), corrections: Number(r.corrections) }));
  }

  /** When each issue's last done run ended, by issue path. Feeds "finished at" on the board. */
  lastDoneByIssue(target: string): Record<string, string> {
    const rows = this.db
      .prepare(`SELECT issue, MAX(ended_at) AS at FROM runs WHERE target = ? AND status = 'done' AND ended_at IS NOT NULL GROUP BY issue`)
      .all(target) as { issue: string; at: string }[];
    return Object.fromEntries(rows.map((r) => [r.issue, r.at]));
  }

  /** The newest run of an issue, optionally only with a given status. */
  lastRunForIssue(target: string, issue: string, status?: RunStatus): Run | null {
    const row = (
      status
        ? this.db.prepare(`SELECT * FROM runs WHERE target = ? AND issue = ? AND status = ? ORDER BY started_at DESC LIMIT 1`).get(target, issue, status)
        : this.db.prepare(`SELECT * FROM runs WHERE target = ? AND issue = ? ORDER BY started_at DESC LIMIT 1`).get(target, issue)
    ) as Record<string, any> | undefined;
    return row ? toRun(row) : null;
  }

  phases(runId: string): Phase[] {
    return (this.db.prepare(`SELECT * FROM phases WHERE run_id = ? ORDER BY id`).all(runId) as Record<string, any>[]).map((p) => ({
      id: p.id,
      runId: p.run_id,
      name: p.name,
      status: p.status,
      startedAt: p.started_at,
      endedAt: p.ended_at,
    }));
  }

  /** Cursor read: events after `afterId`, oldest first. */
  events(runId: string, afterId = 0, limit = 500): StoredEvent[] {
    return (
      this.db.prepare(`SELECT * FROM events WHERE run_id = ? AND id > ? ORDER BY id LIMIT ?`).all(runId, afterId, limit) as Record<string, any>[]
    ).map((e) => ({ id: e.id, runId: e.run_id, phaseId: e.phase_id, at: e.at, event: JSON.parse(e.event) }));
  }

  /** Runs a previous factory process left open can't be running any more. Returns how many were closed. */
  closeInterrupted(): number {
    const r = this.db
      .prepare(`UPDATE runs SET status = 'failed', ended_at = ?, error = 'interrupted: the factory stopped during the run' WHERE status = 'running'`)
      .run(this.ts());
    this.db.prepare(`UPDATE phases SET status = 'failed', ended_at = ? WHERE status = 'running'`).run(this.ts());
    return Number(r.changes);
  }

  close() {
    this.db.close();
  }
}

function toRun(r: Record<string, any>): Run {
  return {
    id: r.id,
    target: r.target,
    issue: r.issue,
    loop: r.loop,
    agent: r.agent ?? "claude",
    prompt: r.prompt,
    status: r.status,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    sessionId: r.session_id,
    usage: r.cost_usd === null || r.cost_usd === undefined ? null : { amount: r.cost_usd, unit: (r.usage_unit ?? "usd") as UsageUnit },
    turns: r.turns,
    error: r.error,
    headAtStart: r.head_at_start ?? null,
    stash: r.stash ?? null,
    commits: r.commits ? JSON.parse(r.commits) : [],
  };
}
