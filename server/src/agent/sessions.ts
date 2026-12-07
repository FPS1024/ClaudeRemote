import { randomUUID } from "node:crypto";
import type { Store, SessionRecord } from "../database/db.js";
import type { ProjectManager } from "../projects/manager.js";
import type {
  ServerMessage,
  SessionHistoryMessage,
  SessionStatus,
  SessionSummary,
} from "../network/protocol.js";

export function summarizeSession(record: SessionRecord): SessionSummary {
  return {
    id: record.id,
    projectId: record.projectId,
    projectName: record.projectName,
    title: record.title,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastError: record.lastError,
  };
}

/** Session-level reads/writes shared by the router and agent runtime. */
export class SessionService {
  private readonly store: Store;
  private readonly projects: ProjectManager;
  private readonly maxHistoryEvents: number;

  constructor(store: Store, projects: ProjectManager, maxHistoryEvents: number) {
    this.store = store;
    this.projects = projects;
    this.maxHistoryEvents = maxHistoryEvents;
  }

  recoverAfterRestart(): number {
    return this.store.recoverInterruptedSessions();
  }

  list(): SessionSummary[] {
    return this.store.listSessions().map(summarizeSession);
  }

  get(id: string): SessionRecord | null {
    return this.store.getSession(id);
  }

  require(id: string): SessionRecord {
    return this.store.requireSession(id);
  }

  create(projectId: string, providedTitle?: string): SessionRecord {
    const project = this.projects.resolve(projectId);
    const explicitTitle = providedTitle?.trim();
    const now = Date.now();
    const record = this.store.createSession({
      id: randomUUID(),
      projectId: project.summary.id,
      projectName: project.summary.name,
      title: explicitTitle || project.summary.name,
      titleAuto: !explicitTitle,
      now,
    });
    return record;
  }

  history(id: string, requestedLimit?: number): SessionHistoryMessage {
    const record = this.require(id);
    const limit = Math.min(
      requestedLimit ?? this.maxHistoryEvents,
      this.maxHistoryEvents,
    );
    return {
      type: "session.history",
      sessionId: record.id,
      session: summarizeSession(record),
      events: this.store.getRecentEvents(record.id, limit),
    };
  }

  recordEvent(sessionId: string, message: ServerMessage): void {
    switch (message.type) {
      case "agent.user":
      case "agent.output":
      case "agent.tool":
      case "agent.tool_result":
      case "agent.result":
      case "approval.request":
      case "approval.response":
        this.store.recordEvent(sessionId, message);
        break;
      default:
        break;
    }
  }

  setStatus(
    id: string,
    status: SessionStatus,
    lastError: string | null = null,
  ): SessionRecord {
    return this.store.updateStatus(id, status, lastError);
  }

  setSdkSessionId(id: string, sdkSessionId: string): void {
    this.store.setSdkSessionId(id, sdkSessionId);
  }

  /**
   * Titles are auto-derived only once, from the first prompt. An explicit title
   * supplied at creation time is never overwritten.
   */
  autoTitleFromFirstPrompt(id: string, prompt: string): SessionRecord | null {
    const record = this.require(id);
    if (!record.titleAuto) return null;
    const title = prompt.replace(/\s+/g, " ").trim().slice(0, 72);
    if (!title) return null;
    return this.store.setTitle(id, title, false);
  }

  projectPath(record: SessionRecord): string {
    return this.projects.resolve(record.projectId).absolutePath;
  }
}
