/**
 * Claude Remote wire protocol, version 1.
 *
 * Every frame is a JSON object with a `type` discriminator. See
 * protocol/messages.md for the human-readable contract shared by the iOS
 * client and this server.
 */

export const MAX_PROMPT_CHARS = 100_000;
export const MAX_APPROVAL_REASON_CHARS = 2_000;

export type SessionStatus =
  | "idle"
  | "starting"
  | "running"
  | "awaiting_approval"
  | "interrupting"
  | "interrupted"
  | "error";

export type ApprovalDecision = "allow" | "deny";

export interface ProjectSummary {
  /** Single path segment, relative to PROJECT_ROOT. */
  id: string;
  name: string;
  isGit: boolean;
  modifiedAt: number;
}

export interface SessionSummary {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  status: SessionStatus;
  createdAt: number;
  updatedAt: number;
  lastError: string | null;
}

/* ------------------------------------------------------------------ */
/* Client -> server                                                    */
/* ------------------------------------------------------------------ */

export interface AuthMessage {
  type: "auth";
  token: string;
  protocolVersion?: number;
  deviceName?: string;
}

export interface PingMessage {
  type: "ping";
}

export interface ProjectListRequest {
  type: "project.list";
}

export interface SessionListRequest {
  type: "session.list";
}

export interface SessionCreateRequest {
  type: "session.create";
  projectId: string;
  title?: string;
  requestId?: string;
}

export interface SessionHistoryRequest {
  type: "session.history";
  sessionId: string;
  limit?: number;
}

export interface AgentStartRequest {
  type: "agent.start";
  sessionId: string;
  prompt: string;
  requestId?: string;
}

export interface AgentMessageRequest {
  type: "agent.message";
  sessionId: string;
  content: string;
  requestId?: string;
}

export interface AgentStopRequest {
  type: "agent.stop";
  sessionId: string;
}

export interface ApprovalResponseRequest {
  type: "approval.response";
  id: string;
  decision: ApprovalDecision;
  reason?: string;
}

export type ClientMessage =
  | AuthMessage
  | PingMessage
  | ProjectListRequest
  | SessionListRequest
  | SessionCreateRequest
  | SessionHistoryRequest
  | AgentStartRequest
  | AgentMessageRequest
  | AgentStopRequest
  | ApprovalResponseRequest;

/* ------------------------------------------------------------------ */
/* Server -> client                                                    */
/* ------------------------------------------------------------------ */

export interface AuthSuccessMessage {
  type: "auth.success";
  protocolVersion: number;
  server: string;
  version: string;
  model: string | null;
  agentConfigured: boolean;
}

export interface PongMessage {
  type: "pong";
  at: number;
}

export interface ErrorMessage {
  type: "error";
  code: string;
  message: string;
  requestId?: string;
  sessionId?: string;
}

export interface ProjectListMessage {
  type: "project.list";
  projects: ProjectSummary[];
}

export interface SessionListMessage {
  type: "session.list";
  sessions: SessionSummary[];
}

export interface SessionCreatedMessage {
  type: "session.created";
  session: SessionSummary;
  requestId?: string;
}

export interface SessionUpdatedMessage {
  type: "session.updated";
  session: SessionSummary;
}

export interface SessionHistoryMessage {
  type: "session.history";
  sessionId: string;
  session: SessionSummary;
  events: ServerMessage[];
}

export interface AgentUserMessage {
  type: "agent.user";
  sessionId: string;
  messageId: string;
  text: string;
  createdAt: number;
  requestId?: string;
}

export interface AgentOutputMessage {
  type: "agent.output";
  sessionId: string;
  messageId: string;
  text: string;
  delta: boolean;
  final?: boolean;
}

export interface AgentToolMessage {
  type: "agent.tool";
  sessionId: string;
  toolUseId: string;
  name: string;
  summary: string;
  input: Record<string, unknown>;
  at: number;
}

export interface AgentToolResultMessage {
  type: "agent.tool_result";
  sessionId: string;
  toolUseId: string;
  name: string | null;
  output: string;
  isError: boolean;
  truncated: boolean;
}

export interface AgentToolProgressMessage {
  type: "agent.tool_progress";
  sessionId: string;
  toolUseId: string;
  name: string;
  elapsedSeconds: number;
}

export interface AgentStatusMessage {
  type: "agent.status";
  sessionId: string;
  status: SessionStatus;
  detail?: string;
}

export interface AgentResultMessage {
  type: "agent.result";
  sessionId: string;
  subtype: string;
  text: string | null;
  durationMs: number;
  durationApiMs: number;
  numTurns: number;
  /** Cumulative cost for this streaming query, as reported by the SDK. */
  totalCostUsd: number;
  isError: boolean;
  interrupted: boolean;
  errors: string[];
  permissionDenials: number;
}

export interface AgentNoticeMessage {
  type: "agent.notice";
  sessionId: string;
  level: "info" | "warning" | "error";
  text: string;
}

export interface ApprovalRequestMessage {
  type: "approval.request";
  id: string;
  sessionId: string;
  toolUseId: string;
  tool: string;
  summary: string;
  title?: string;
  displayName?: string;
  description?: string;
  decisionReason?: string;
  input: Record<string, unknown>;
  requestedAt: number;
  expiresAt: number;
  agentId?: string;
}

export interface ApprovalResponseMessage {
  type: "approval.response";
  id: string;
  sessionId: string;
  decision: ApprovalDecision;
  reason?: string;
  automatic: boolean;
  decidedAt: number;
}

export type ServerMessage =
  | AuthSuccessMessage
  | PongMessage
  | ErrorMessage
  | ProjectListMessage
  | SessionListMessage
  | SessionCreatedMessage
  | SessionUpdatedMessage
  | SessionHistoryMessage
  | AgentUserMessage
  | AgentOutputMessage
  | AgentToolMessage
  | AgentToolResultMessage
  | AgentToolProgressMessage
  | AgentStatusMessage
  | AgentResultMessage
  | AgentNoticeMessage
  | ApprovalRequestMessage
  | ApprovalResponseMessage;

/* ------------------------------------------------------------------ */
/* Runtime validation                                                  */
/* ------------------------------------------------------------------ */

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(
  record: Record<string, unknown>,
  key: string,
  maxLength = 10_000,
): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new ProtocolError(`"${key}" must be a string`);
  }
  if (value.length > maxLength) {
    throw new ProtocolError(`"${key}" is too long`);
  }
  return value;
}

function requiredString(
  record: Record<string, unknown>,
  key: string,
  maxLength = 10_000,
): string {
  const value = optionalString(record, key, maxLength);
  if (!value || value.trim().length === 0) {
    throw new ProtocolError(`"${key}" is required`);
  }
  return value;
}

function optionalInteger(
  record: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new ProtocolError(`"${key}" must be an integer between ${min} and ${max}`);
  }
  return value as number;
}

/** Parses an untrusted JSON value into a validated client message. */
export function parseClientMessage(raw: unknown): ClientMessage {
  if (!isRecord(raw)) throw new ProtocolError("Message must be a JSON object");
  const type = raw.type;
  if (typeof type !== "string") throw new ProtocolError('"type" is required');

  switch (type) {
    case "auth": {
      return {
        type,
        token: requiredString(raw, "token", 512),
        protocolVersion: optionalInteger(raw, "protocolVersion", 1, 1_000),
        deviceName: optionalString(raw, "deviceName", 80),
      };
    }
    case "ping":
      return { type };
    case "project.list":
      return { type };
    case "session.list":
      return { type };
    case "session.create": {
      return {
        type,
        projectId: requiredString(raw, "projectId", 255),
        title: optionalString(raw, "title", 200),
        requestId: optionalString(raw, "requestId", 100),
      };
    }
    case "session.history": {
      return {
        type,
        sessionId: requiredString(raw, "sessionId", 128),
        limit: optionalInteger(raw, "limit", 1, 1_000),
      };
    }
    case "agent.start": {
      return {
        type,
        sessionId: requiredString(raw, "sessionId", 128),
        prompt: requiredString(raw, "prompt", MAX_PROMPT_CHARS),
        requestId: optionalString(raw, "requestId", 100),
      };
    }
    case "agent.message": {
      return {
        type,
        sessionId: requiredString(raw, "sessionId", 128),
        content: requiredString(raw, "content", MAX_PROMPT_CHARS),
        requestId: optionalString(raw, "requestId", 100),
      };
    }
    case "agent.stop": {
      return {
        type,
        sessionId: requiredString(raw, "sessionId", 128),
      };
    }
    case "approval.response": {
      const decision = raw.decision;
      if (decision !== "allow" && decision !== "deny") {
        throw new ProtocolError('"decision" must be "allow" or "deny"');
      }
      return {
        type,
        id: requiredString(raw, "id", 128),
        decision,
        reason: optionalString(raw, "reason", MAX_APPROVAL_REASON_CHARS),
      };
    }
    default:
      throw new ProtocolError(`Unsupported message type: ${type}`);
  }
}
