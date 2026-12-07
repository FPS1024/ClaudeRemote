import { randomUUID } from "node:crypto";
import type { AppConfig } from "../config.js";
import type { ApprovalManager } from "../approvals/manager.js";
import type { ProjectManager } from "../projects/manager.js";
import type {
  AgentUserMessage,
  ServerMessage,
  SessionStatus,
} from "../network/protocol.js";
import type { SessionService } from "./sessions.js";
import { AgentRunner } from "./runner.js";
import { summarizeSession } from "./sessions.js";

export interface AgentManagerDeps {
  config: AppConfig;
  sessions: SessionService;
  projects: ProjectManager;
  approvals: ApprovalManager;
  broadcast: (message: ServerMessage) => void;
  log: (message: string) => void;
}

/**
 * Owns one long-lived AgentRunner per remote session and translates remote
 * actions into prompt submissions / interrupts.
 */
export class AgentManager {
  private readonly deps: AgentManagerDeps;
  private readonly runners = new Map<string, AgentRunner>();
  private shuttingDown = false;

  constructor(deps: AgentManagerDeps) {
    this.deps = deps;
  }

  async start(
    sessionId: string,
    prompt: string,
    requestId?: string,
  ): Promise<void> {
    await this.dispatchPrompt(sessionId, prompt, requestId);
  }

  async message(
    sessionId: string,
    content: string,
    requestId?: string,
  ): Promise<void> {
    await this.dispatchPrompt(sessionId, content, requestId);
  }

  async stop(sessionId: string): Promise<void> {
    const record = this.deps.sessions.get(sessionId);
    if (!record) {
      this.fail(undefined, sessionId, "Session not found");
      return;
    }

    this.deps.approvals.denyAllForSession(
      sessionId,
      "The user pressed Stop. The pending request was denied.",
    );

    const runner = this.runners.get(sessionId);
    if (!runner || !runner.busy) {
      this.updateStatus(sessionId, "idle");
      return;
    }

    this.updateStatus(sessionId, "interrupting");
    try {
      const interrupted = await runner.interrupt();
      if (!interrupted) this.updateStatus(sessionId, "idle");
    } catch (error) {
      const message = (error as Error).message;
      this.fail(undefined, sessionId, `Unable to stop the agent: ${message}`);
    }
  }

  closeAll(): void {
    this.shuttingDown = true;
    for (const [sessionId, runner] of this.runners) {
      const record = this.deps.sessions.get(sessionId);
      if (
        record &&
        ["starting", "running", "awaiting_approval", "interrupting"].includes(
          record.status,
        )
      ) {
        this.deps.sessions.setStatus(
          sessionId,
          "interrupted",
          "Server shut down while this session was active",
        );
      }
      runner.close();
    }
    this.runners.clear();
  }

  get activeRunnerCount(): number {
    return this.runners.size;
  }

  private async dispatchPrompt(
    sessionId: string,
    text: string,
    requestId?: string,
  ): Promise<void> {
    if (this.shuttingDown) {
      this.fail(requestId, sessionId, "Server is shutting down");
      return;
    }

    if (!this.deps.config.agentConfigured) {
      const message =
        "Anthropic credentials are not configured on the server. Set ANTHROPIC_API_KEY, or enable ALLOW_PROVIDER_OVERRIDES with ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN in server/.env, then restart.";
      this.updateStatus(sessionId, "error", message);
      this.fail(requestId, sessionId, message, "agent_not_configured");
      return;
    }

    const record = this.deps.sessions.get(sessionId);
    if (!record) {
      this.fail(requestId, sessionId, "Session not found");
      return;
    }

    const titled = this.deps.sessions.autoTitleFromFirstPrompt(sessionId, text);
    if (titled) {
      this.deps.broadcast({
        type: "session.updated",
        session: summarizeSession(titled),
      });
    }

    const userMessage: AgentUserMessage = {
      type: "agent.user",
      sessionId,
      messageId: randomUUID(),
      text,
      createdAt: Date.now(),
      requestId,
    };
    this.deps.sessions.recordEvent(sessionId, userMessage);
    this.deps.broadcast(userMessage);

    try {
      const runner = this.getRunner(sessionId);
      runner.send(text);
      if (this.deps.approvals.countForSession(sessionId) === 0) {
        this.updateStatus(sessionId, "running");
      }
    } catch (error) {
      const message = (error as Error).message;
      this.updateStatus(sessionId, "error", message);
      this.fail(requestId, sessionId, `Unable to start the agent: ${message}`);
    }
  }

  private getRunner(sessionId: string): AgentRunner {
    const existing = this.runners.get(sessionId);
    if (existing) return existing;

    const record = this.deps.sessions.require(sessionId);
    const projectPath = this.deps.sessions.projectPath(record);

    const runner = new AgentRunner({
      sessionId,
      projectPath,
      initialSdkSessionId: record.sdkSessionId,
      config: this.deps.config,
      emit: (event, persist) => {
        if (persist) this.deps.sessions.recordEvent(sessionId, event);
        this.deps.broadcast(event);
      },
      setStatus: (status, detail) => {
        this.updateStatus(sessionId, status, detail);
      },
      saveSdkSessionId: (sdkSessionId) => {
        const current = this.deps.sessions.get(sessionId);
        if (current?.sdkSessionId === sdkSessionId) return;
        this.deps.sessions.setSdkSessionId(sessionId, sdkSessionId);
      },
      requestApproval: (input) => this.deps.approvals.request(input),
      log: this.deps.log,
    });

    this.runners.set(sessionId, runner);
    return runner;
  }

  private updateStatus(
    sessionId: string,
    status: SessionStatus,
    detail?: string,
  ): void {
    const lastError =
      status === "error" ? (detail?.trim() || "The agent reported an error") : null;
    const record = this.deps.sessions.get(sessionId);
    if (!record) return;
    this.deps.sessions.setStatus(sessionId, status, lastError);
    this.deps.broadcast({
      type: "agent.status",
      sessionId,
      status,
      detail,
    });
  }

  private fail(
    requestId: string | undefined,
    sessionId: string | undefined,
    message: string,
    code = "agent_error",
  ): void {
    this.deps.broadcast({
      type: "error",
      code,
      message,
      requestId,
      sessionId,
    });
  }
}
