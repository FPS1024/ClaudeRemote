import Database from "better-sqlite3";
import type { ServerMessage, SessionStatus } from "../network/protocol.js";

export interface SessionRecord {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  titleAuto: boolean;
  status: SessionStatus;
  sdkSessionId: string | null;
  createdAt: number;
  updatedAt: number;
  lastError: string | null;
}

interface SessionRow {
  id: string;
  project_id: string;
  project_name: string;
  title: string;
  title_auto: number;
  status: string;
  sdk_session_id: string | null;
  created_at: number;
  updated_at: number;
  last_error: string | null;
}

function toRecord(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    title: row.title,
    titleAuto: row.title_auto === 1,
    status: row.status as SessionStatus,
    sdkSessionId: row.sdk_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastError: row.last_error,
  };
}

/**
 * SQLite persistence for remote sessions and replayable transcript events.
 * Streaming deltas are intentionally not stored; only durable transcript
 * milestones (user messages, final assistant text, tool calls/results,
 * approvals and turn results) are written.
 */
export class Store {
  private readonly db: Database.Database;

  constructor(databasePath: string) {
    this.db = new Database(databasePath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("synchronous = NORMAL");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        project_name TEXT NOT NULL,
        title TEXT NOT NULL,
        title_auto INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL,
        sdk_session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_error TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_updated
        ON sessions(updated_at DESC);

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_session
        ON events(session_id, seq);
    `);
  }

  close(): void {
    this.db.close();
  }

  createSession(input: {
    id: string;
    projectId: string;
    projectName: string;
    title: string;
    titleAuto: boolean;
    now: number;
  }): SessionRecord {
    const statement = this.db.prepare(`
      INSERT INTO sessions (
        id, project_id, project_name, title, title_auto, status,
        sdk_session_id, created_at, updated_at, last_error
      ) VALUES (?, ?, ?, ?, ?, 'idle', NULL, ?, ?, NULL)
    `);
    statement.run(
      input.id,
      input.projectId,
      input.projectName,
      input.title,
      input.titleAuto ? 1 : 0,
      input.now,
      input.now,
    );
    return this.requireSession(input.id);
  }

  getSession(id: string): SessionRecord | null {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE id = ?")
      .get(id) as SessionRow | undefined;
    return row ? toRecord(row) : null;
  }

  requireSession(id: string): SessionRecord {
    const session = this.getSession(id);
    if (!session) throw new Error(`Session not found: ${id}`);
    return session;
  }

  listSessions(limit = 100): SessionRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM sessions ORDER BY updated_at DESC LIMIT ?")
      .all(limit) as SessionRow[];
    return rows.map(toRecord);
  }

  updateStatus(
    id: string,
    status: SessionStatus,
    lastError: string | null = null,
  ): SessionRecord {
    const now = Date.now();
    this.db
      .prepare(
        "UPDATE sessions SET status = ?, last_error = ?, updated_at = ? WHERE id = ?",
      )
      .run(status, lastError, now, id);
    return this.requireSession(id);
  }

  setSdkSessionId(id: string, sdkSessionId: string): void {
    this.db
      .prepare(
        "UPDATE sessions SET sdk_session_id = ?, updated_at = ? WHERE id = ?",
      )
      .run(sdkSessionId, Date.now(), id);
  }

  setTitle(id: string, title: string, titleAuto: boolean): SessionRecord {
    this.db
      .prepare(
        "UPDATE sessions SET title = ?, title_auto = ?, updated_at = ? WHERE id = ?",
      )
      .run(title, titleAuto ? 1 : 0, Date.now(), id);
    return this.requireSession(id);
  }

  recordEvent(sessionId: string, message: ServerMessage): void {
    const now = Date.now();
    const payload = JSON.stringify(message);
    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO events (session_id, payload, created_at) VALUES (?, ?, ?)",
        )
        .run(sessionId, payload, now);
      this.db
        .prepare("UPDATE sessions SET updated_at = ? WHERE id = ?")
        .run(now, sessionId);
    });
    transaction();
  }

  getRecentEvents(sessionId: string, limit: number): ServerMessage[] {
    const rows = this.db
      .prepare(
        "SELECT payload FROM events WHERE session_id = ? ORDER BY seq DESC LIMIT ?",
      )
      .all(sessionId, limit) as Array<{ payload: string }>;

    const events: ServerMessage[] = [];
    for (const row of rows.reverse()) {
      try {
        events.push(JSON.parse(row.payload) as ServerMessage);
      } catch {
        // A corrupt row should not make the whole session unreadable.
      }
    }
    return events;
  }

  recoverInterruptedSessions(): number {
    const now = Date.now();
    const result = this.db
      .prepare(
        `UPDATE sessions
         SET status = 'interrupted',
             last_error = 'Server restarted while this session was active',
             updated_at = ?
         WHERE status IN ('starting', 'running', 'awaiting_approval', 'interrupting')`,
      )
      .run(now);
    return result.changes;
  }

  databasePath(): string {
    return this.db.name;
  }
}
