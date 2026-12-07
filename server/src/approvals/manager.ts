import { randomUUID } from "node:crypto";
import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type {
  ApprovalDecision,
  ApprovalRequestMessage,
  ApprovalResponseMessage,
} from "../network/protocol.js";
import {
  sanitizeToolInput,
  summarizeToolCall,
} from "../agent/events.js";
import { PendingApprovals, type PendingApproval } from "./pending.js";

export interface ApprovalRequestInput {
  sessionId: string;
  toolName: string;
  input: Record<string, unknown>;
  signal: AbortSignal;
  toolUseId: string;
  title?: string;
  displayName?: string;
  description?: string;
  decisionReason?: string;
  agentId?: string;
}

export interface ApprovalHooks {
  /**
   * Persist/broadcast a request and move the session into the
   * waiting-for-approval state.
   */
  onRequested: (message: ApprovalRequestMessage) => void;
  /**
   * Persist/broadcast the decision. `remainingForSession` is the number of
   * other approvals still waiting for this session after this one settles.
   */
  onResolved: (
    message: ApprovalResponseMessage,
    remainingForSession: number,
  ) => void;
}

export interface ApprovalManagerOptions {
  timeoutMs: number;
  hasConnectedClients: () => boolean;
  hooks: ApprovalHooks;
  log?: (message: string) => void;
}

/**
 * Remote approval queue.
 *
 * Every tool call is bound to a server-generated approval id, a session id,
 * the SDK tool-use id and the original input. Approvals time out to DENY and
 * also deny when the controlling device disappears. Nothing here can
 * auto-approve a tool.
 */
export class ApprovalManager {
  private readonly pending = new PendingApprovals();
  private readonly timeoutMs: number;
  private readonly hasConnectedClients: () => boolean;
  private readonly hooks: ApprovalHooks;
  private readonly log: (message: string) => void;

  constructor(options: ApprovalManagerOptions) {
    this.timeoutMs = options.timeoutMs;
    this.hasConnectedClients = options.hasConnectedClients;
    this.hooks = options.hooks;
    this.log = options.log ?? ((message) => console.log(message));
  }

  async request(input: ApprovalRequestInput): Promise<PermissionResult> {
    if (input.signal.aborted) {
      return {
        behavior: "deny",
        message: "The tool request was cancelled before a decision was made.",
        toolUseID: input.toolUseId,
        decisionClassification: "config",
      };
    }

    const now = Date.now();
    const id = randomUUID();
    const expiresAt = now + this.timeoutMs;
    const safeInput = sanitizeToolInput(input.input);
    const summary = summarizeToolCall(
      input.toolName,
      input.input,
      input.title,
      input.description,
    );

    const requestMessage: ApprovalRequestMessage = {
      type: "approval.request",
      id,
      sessionId: input.sessionId,
      toolUseId: input.toolUseId,
      tool: input.toolName,
      summary,
      title: input.title,
      displayName: input.displayName,
      description: input.description,
      decisionReason: input.decisionReason,
      input: safeInput,
      requestedAt: now,
      expiresAt,
      agentId: input.agentId,
    };

    const promise = new Promise<PermissionResult>((resolve) => {
      const approval: PendingApproval = {
        id,
        sessionId: input.sessionId,
        toolUseId: input.toolUseId,
        toolName: input.toolName,
        input: input.input,
        requestMessage,
        createdAt: now,
        expiresAt,
        timer: null,
        signal: input.signal,
        abortListener: null,
        settled: false,
        resolve,
      };

      approval.abortListener = () => {
        this.respond(id, "deny", {
          automatic: true,
          reason: "The tool request was cancelled before a decision was made.",
        });
      };
      input.signal.addEventListener("abort", approval.abortListener, {
        once: true,
      });

      approval.timer = setTimeout(() => {
        this.respond(id, "deny", {
          automatic: true,
          reason: "Approval timed out. The request was denied automatically.",
        });
      }, this.timeoutMs);

      this.pending.add(approval);
      try {
        this.hooks.onRequested(requestMessage);
      } catch (error) {
        this.log(
          `[approval] failed to publish request: ${(error as Error).message}`,
        );
      }

      if (input.signal.aborted) {
        this.respond(id, "deny", {
          automatic: true,
          reason: "The tool request was cancelled before a decision was made.",
        });
        return;
      }

      if (!this.hasConnectedClients()) {
        this.respond(id, "deny", {
          automatic: true,
          reason: "No controlling device is connected. The request was denied automatically.",
        });
      }
    });

    return promise;
  }

  /** Settle a pending approval from a device response. */
  respondFromDevice(
    id: string,
    decision: ApprovalDecision,
    reason?: string,
  ): { ok: true } | { ok: false; error: string } {
    const approval = this.pending.get(id);
    if (!approval) {
      return {
        ok: false,
        error: "Approval is no longer pending (it may have timed out or been cancelled)",
      };
    }
    const responded = this.respond(id, decision, {
      automatic: false,
      reason,
    });
    return responded
      ? { ok: true }
      : { ok: false, error: "Approval is no longer pending" };
  }

  /** Deny every waiting request for a session (e.g. the user pressed Stop). */
  denyAllForSession(sessionId: string, reason: string): void {
    for (const approval of this.pending.listForSession(sessionId)) {
      this.respond(approval.id, "deny", { automatic: true, reason });
    }
  }

  /** Deny every waiting request (e.g. the last device disconnected). */
  denyAll(reason: string): void {
    for (const approval of this.pending.list()) {
      this.respond(approval.id, "deny", { automatic: true, reason });
    }
  }

  /** Replay pending approval requests to a reconnecting client. */
  pendingMessagesForSession(sessionId: string): ApprovalRequestMessage[] {
    return this.pending
      .listForSession(sessionId)
      .map((approval) => approval.requestMessage);
  }

  countForSession(sessionId: string): number {
    return this.pending.countForSession(sessionId);
  }

  get size(): number {
    return this.pending.size;
  }

  private respond(
    id: string,
    decision: ApprovalDecision,
    options: { automatic: boolean; reason?: string },
  ): boolean {
    const approval = this.pending.get(id);
    if (!approval || approval.settled) return false;

    approval.settled = true;
    if (approval.timer) {
      clearTimeout(approval.timer);
      approval.timer = null;
    }
    if (approval.abortListener) {
      approval.signal.removeEventListener("abort", approval.abortListener);
      approval.abortListener = null;
    }
    this.pending.remove(id);

    const reason =
      decision === "allow"
        ? undefined
        : options.reason?.trim() ||
          (options.automatic
            ? "The request was denied automatically."
            : "The user denied this action from Claude Remote.");

    const responseMessage: ApprovalResponseMessage = {
      type: "approval.response",
      id,
      sessionId: approval.sessionId,
      decision,
      reason,
      automatic: options.automatic,
      decidedAt: Date.now(),
    };
    approval.responseMessage = responseMessage;

    if (decision === "allow") {
      approval.resolve({
        behavior: "allow",
        updatedInput: approval.input,
        toolUseID: approval.toolUseId,
        decisionClassification: "user_temporary",
      });
    } else {
      approval.resolve({
        behavior: "deny",
        message: reason ?? "The user denied this action.",
        toolUseID: approval.toolUseId,
        decisionClassification: options.automatic ? "config" : "user_reject",
      });
    }

    const remaining = this.pending.countForSession(approval.sessionId);
    this.emitResolved(responseMessage, remaining);
    this.log(
      `[approval] ${decision}${options.automatic ? " (automatic)" : ""} ` +
        `session=${approval.sessionId} tool=${approval.toolName}`,
    );
    return true;
  }

  private emitResolved(
    responseMessage: ApprovalResponseMessage,
    remaining = 0,
  ): void {
    try {
      this.hooks.onResolved(responseMessage, remaining);
    } catch (error) {
      console.error("[approval] failed to publish resolution", error);
    }
  }
}
