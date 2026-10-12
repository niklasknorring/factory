import type { DatabaseSync } from "node:sqlite";

export type ChatRole = "owner" | "agent";

export type ChatMessage = {
  id: number;
  target: string;
  issue: string;
  role: ChatRole;
  text: string;
  at: string;
  /** Agent replies: the issue's hash when the turn started; a proposal is stale once the file differs. */
  issueHash: string | null;
  costUsd: number | null;
  /** The turn failed or was stopped; `text` holds what arrived before that. */
  error: string | null;
  /** The agent changed files during the turn, which it must not do. */
  warning: string | null;
  /** The commit that applied this reply's proposal. */
  appliedCommit: string | null;
  /** Owner messages: file names of pasted images, in the chat images folder. */
  images: string[];
};

/** Triage chat transcripts and their Claude sessions, in the factory's SQLite database. One session per issue. */
export class ChatStore {
  constructor(
    private db: DatabaseSync,
    private now: () => Date = () => new Date(),
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_sessions (
        target TEXT NOT NULL, issue TEXT NOT NULL, session_id TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY (target, issue)
      );
      CREATE TABLE IF NOT EXISTS chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL, issue TEXT NOT NULL, role TEXT NOT NULL,
        text TEXT NOT NULL, at TEXT NOT NULL, issue_hash TEXT, cost_usd REAL, error TEXT, warning TEXT, applied_commit TEXT
      );
      CREATE INDEX IF NOT EXISTS chat_messages_issue ON chat_messages(target, issue, id);
    `);
    const columns = db.prepare(`PRAGMA table_info(chat_messages)`).all() as { name: string }[];
    if (!columns.some((c) => c.name === "images")) db.exec(`ALTER TABLE chat_messages ADD COLUMN images TEXT`);
  }

  /** The session id once a turn has started it in Claude Code; null before. */
  session(target: string, issue: string): string | null {
    const r = this.db.prepare(`SELECT session_id FROM chat_sessions WHERE target = ? AND issue = ?`).get(target, issue) as
      | { session_id: string }
      | undefined;
    return r?.session_id ?? null;
  }

  saveSession(target: string, issue: string, sessionId: string) {
    this.db
      .prepare(`INSERT OR IGNORE INTO chat_sessions (target, issue, session_id, created_at) VALUES (?, ?, ?, ?)`)
      .run(target, issue, sessionId, this.now().toISOString());
  }

  add(m: Omit<ChatMessage, "id" | "at" | "appliedCommit" | "images"> & { images?: string[] }): ChatMessage {
    const images = m.images?.length ? JSON.stringify(m.images) : null;
    const r = this.db
      .prepare(
        `INSERT INTO chat_messages (target, issue, role, text, at, issue_hash, cost_usd, error, warning, images) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(m.target, m.issue, m.role, m.text, this.now().toISOString(), m.issueHash, m.costUsd, m.error, m.warning, images);
    return this.get(Number(r.lastInsertRowid))!;
  }

  get(id: number): ChatMessage | null {
    const r = this.db.prepare(`SELECT * FROM chat_messages WHERE id = ?`).get(id);
    return r ? row(r) : null;
  }

  messages(target: string, issue: string): ChatMessage[] {
    return this.db.prepare(`SELECT * FROM chat_messages WHERE target = ? AND issue = ? ORDER BY id`).all(target, issue).map(row);
  }

  lastAgentReply(target: string, issue: string): ChatMessage | null {
    const r = this.db
      .prepare(`SELECT * FROM chat_messages WHERE target = ? AND issue = ? AND role = 'agent' ORDER BY id DESC LIMIT 1`)
      .get(target, issue);
    return r ? row(r) : null;
  }

  /** Intake drafts with at least one message, newest first: the first thing the owner said, and whether any reply was applied. */
  drafts(target: string, prefix: string): { key: string; firstText: string; at: string; appliedCommit: string | null }[] {
    return this.db
      .prepare(
        `SELECT issue AS key,
                (SELECT text FROM chat_messages f WHERE f.target = m.target AND f.issue = m.issue ORDER BY id LIMIT 1) AS first_text,
                MAX(at) AS at,
                MAX(applied_commit) AS applied_commit
           FROM chat_messages m WHERE target = ? AND substr(issue, 1, ?) = ?
          GROUP BY issue ORDER BY MAX(id) DESC`,
      )
      .all(target, prefix.length, prefix)
      .map((r: any) => ({ key: r.key, firstText: r.first_text, at: r.at, appliedCommit: r.applied_commit }));
  }

  /** Forget a conversation: its messages and its session. Returns the images its messages had, for the caller to delete. */
  forget(target: string, issue: string): string[] {
    const images = this.messages(target, issue).flatMap((m) => m.images);
    this.db.prepare(`DELETE FROM chat_messages WHERE target = ? AND issue = ?`).run(target, issue);
    this.db.prepare(`DELETE FROM chat_sessions WHERE target = ? AND issue = ?`).run(target, issue);
    return images;
  }

  markApplied(id: number, commit: string) {
    this.db.prepare(`UPDATE chat_messages SET applied_commit = ? WHERE id = ?`).run(commit, id);
  }
}

function row(r: any): ChatMessage {
  return {
    id: r.id,
    target: r.target,
    issue: r.issue,
    role: r.role,
    text: r.text,
    at: r.at,
    issueHash: r.issue_hash,
    costUsd: r.cost_usd,
    error: r.error,
    warning: r.warning,
    appliedCommit: r.applied_commit,
    images: r.images ? JSON.parse(r.images) : [],
  };
}
