import { randomUUID } from "node:crypto";
import {
  query,
  type Options,
  type PermissionResult,
  type Query,
  type SDKAssistantMessage,
  type SDKMessage,
  type SDKPartialAssistantMessage,
  type SDKResultMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { AppConfig } from "../config.js";
import { buildAgentEnv } from "../config.js";
import type { ApprovalRequestInput } from "../approvals/manager.js";
import type {
  ServerMessage,
  SessionStatus,
} from "../network/protocol.js";
import {
  errorsToString,
  extractToolResults,
  parseAssistantMessage,
  RESULT_TEXT_PREVIEW_CHARS,
  STREAM_TEXT_PREVIEW_CHARS,
  sanitizeToolInput,
  stderrExcerpt,
  stripAnsi,
  summarizeToolCall,
  truncateText,
  type UserMessageLike,
} from "./events.js";

export interface AgentRunnerDeps {
  sessionId: string;
  projectPath: string;
  initialSdkSessionId: string | null;
  config: AppConfig;
  emit: (event: ServerMessage, persist: boolean) => void;
  setStatus: (status: SessionStatus, detail?: string) => void;
  saveSdkSessionId: (sdkSessionId: string) => void;
  requestApproval: (input: ApprovalRequestInput) => Promise<PermissionResult>;
  log: (message: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A never-ending async input stream that keeps one streaming query alive. */
class AsyncInputQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  push(value: T): void {
    if (this.closed) throw new Error("Input queue is closed");
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value, done: false });
    } else {
      this.values.push(value);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.values.length = 0;
    for (const waiter of this.waiters.splice(0)) {
      waiter({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.values.length > 0) {
          return Promise.resolve({ value: this.values.shift() as T, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      },
    };
  }
}

/**
 * One long-lived Claude Agent SDK session.
 *
 * The SDK query stays open for the lifetime of the remote session; every
 * prompt is pushed through the async input stream. A single `result` message
 * marks the end of each turn, while stream events and tool messages are
 * translated to the wire protocol in real time.
 */
export class AgentRunner {
  private readonly deps: AgentRunnerDeps;
  private queryInstance: Query | null = null;
  private input: AsyncInputQueue<SDKUserMessage> | null = null;
  private closed = false;
  private interruptRequested = false;
  private turnActive = false;
  private sdkSessionId: string | null;
  private lastStderr = "";

  private currentStreamId: string | null = null;
  private readonly streamTexts = new Map<string, string>();
  private readonly seenStreams = new Set<string>();
  private readonly finalizedStreams = new Set<string>();
  private readonly toolNames = new Map<string, string>();
  private readonly sentToolUses = new Set<string>();
  private readonly reportedToolResults = new Set<string>();
  private readonly lastProgressAt = new Map<string, number>();

  constructor(deps: AgentRunnerDeps) {
    this.deps = deps;
    this.sdkSessionId = deps.initialSdkSessionId;
  }

  get busy(): boolean {
    return this.turnActive;
  }

  get resumableSessionId(): string | null {
    return this.sdkSessionId;
  }

  /** Queue one user turn, starting the underlying query if necessary. */
  send(text: string): void {
    if (this.closed) throw new Error("Agent session is closed");
    this.ensureQuery();

    const message: SDKUserMessage = {
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      uuid: randomUUID(),
    };
    this.input?.push(message);
    this.turnActive = true;
  }

  /** Interrupt the current turn. The query remains reusable afterwards. */
  async interrupt(): Promise<boolean> {
    if (this.closed || !this.queryInstance || !this.turnActive) return false;
    this.interruptRequested = true;
    try {
      await this.queryInstance.interrupt();
      return true;
    } catch (error) {
      this.interruptRequested = false;
      this.deps.log(
        `[agent:${this.deps.sessionId}] interrupt failed: ${(error as Error).message}`,
      );
      throw error;
    }
  }

  /** Hard-stop the session and release the Claude Code subprocess. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.input?.close();
    this.input = null;
    const active = this.queryInstance;
    this.queryInstance = null;
    if (active) {
      try {
        active.close();
      } catch {
        // The process may already be gone.
      }
    }
  }

  private ensureQuery(): void {
    if (this.queryInstance && this.input) return;

    const input = new AsyncInputQueue<SDKUserMessage>();
    const options: Options = {
      cwd: this.deps.projectPath,
      permissionMode: "default",
      includePartialMessages: true,
      persistSession: true,
      settingSources: this.deps.config.settingSources,
      systemPrompt: { type: "preset", preset: "claude_code" },
      tools: { type: "preset", preset: "claude_code" },
      allowedTools: [],
      env: buildAgentEnv(),
      stderr: (data: string) => {
        this.lastStderr = `${this.lastStderr}${data}`.slice(-6_000);
      },
      canUseTool: async (toolName, toolInput, toolOptions) => {
        return this.deps.requestApproval({
          sessionId: this.deps.sessionId,
          toolName,
          input: toolInput,
          signal: toolOptions.signal,
          toolUseId: toolOptions.toolUseID,
          title: toolOptions.title,
          displayName: toolOptions.displayName,
          description: toolOptions.description,
          decisionReason: toolOptions.decisionReason,
          agentId: toolOptions.agentID,
        });
      },
    };

    if (this.deps.config.model) options.model = this.deps.config.model;
    if (this.sdkSessionId) options.resume = this.sdkSessionId;

    let nextQuery: Query;
    try {
      nextQuery = query({ prompt: input, options });
    } catch (error) {
      input.close();
      throw error;
    }

    this.input = input;
    this.queryInstance = nextQuery;
    this.deps.log(
      `[agent:${this.deps.sessionId}] started ` +
        `${this.sdkSessionId ? `(resume ${this.sdkSessionId})` : "(new session)"}`,
    );
    void this.consume(nextQuery);
  }

  private async consume(activeQuery: Query): Promise<void> {
    let failure: string | null = null;
    try {
      for await (const message of activeQuery) {
        this.handleMessage(message);
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      if (!this.closed) {
        this.deps.log(
          `[agent:${this.deps.sessionId}] query error: ${failure}` +
            (this.lastStderr ? ` | stderr: ${stderrExcerpt(this.lastStderr)}` : ""),
        );
      }
    } finally {
      if (this.queryInstance === activeQuery) {
        this.queryInstance = null;
        this.input?.close();
        this.input = null;
      }

      if (!this.closed) {
        this.finalizeAllStreams();
        if (this.turnActive) {
          const reason = failure || "The Claude Agent process ended unexpectedly.";
          this.turnActive = false;
          this.deps.emit(
            {
              type: "agent.result",
              sessionId: this.deps.sessionId,
              subtype: "error_during_execution",
              text: reason,
              durationMs: 0,
              durationApiMs: 0,
              numTurns: 0,
              totalCostUsd: 0,
              isError: true,
              interrupted: false,
              errors: [reason],
              permissionDenials: 0,
            },
            true,
          );
          this.deps.setStatus("error", reason);
        } else if (failure) {
          this.emitNotice("warning", "The agent process ended. The next message will resume the session.");
          this.deps.setStatus("idle");
        }
      }
    }
  }

  private handleMessage(message: SDKMessage): void {
    const sessionId = (message as { session_id?: unknown }).session_id;
    if (typeof sessionId === "string" && sessionId !== this.sdkSessionId) {
      this.sdkSessionId = sessionId;
      this.deps.saveSdkSessionId(sessionId);
    }

    switch (message.type) {
      case "stream_event":
        this.handleStreamEvent(message);
        break;
      case "assistant":
        this.handleAssistant(message);
        break;
      case "user":
        if ((message as { isReplay?: boolean }).isReplay === true) break;
        this.handleUserMessage(message as unknown as UserMessageLike);
        break;
      case "result":
        this.handleResult(message);
        break;
      case "tool_progress":
        this.handleToolProgress(message);
        break;
      case "tool_use_summary":
        this.emitNotice("info", message.summary);
        break;
      case "system":
        this.handleSystemMessage(message);
        break;
      default:
        break;
    }
  }

  private handleStreamEvent(message: SDKPartialAssistantMessage): void {
    if (message.parent_tool_use_id !== null) return;
    const event = message.event as unknown;
    if (!isRecord(event)) return;

    if (event.type === "message_start") {
      const envelope = isRecord(event.message) ? event.message : null;
      const messageId =
        envelope && typeof envelope.id === "string"
          ? envelope.id
          : `stream-${message.uuid}`;
      if (this.currentStreamId && this.currentStreamId !== messageId) {
        this.finalizeStream(this.currentStreamId);
      }
      this.currentStreamId = messageId;
      this.seenStreams.add(messageId);
      if (!this.streamTexts.has(messageId)) this.streamTexts.set(messageId, "");
      return;
    }

    if (event.type === "content_block_delta") {
      const delta = isRecord(event.delta) ? event.delta : null;
      if (!delta || delta.type !== "text_delta" || typeof delta.text !== "string") {
        return;
      }
      const messageId = this.currentStreamId ?? `stream-${message.uuid}`;
      if (!this.currentStreamId) {
        this.currentStreamId = messageId;
        this.seenStreams.add(messageId);
      }
      const next =
        (this.streamTexts.get(messageId) ?? "") + delta.text;
      this.streamTexts.set(messageId, next);
      this.deps.emit(
        {
          type: "agent.output",
          sessionId: this.deps.sessionId,
          messageId,
          text: delta.text,
          delta: true,
        },
        false,
      );
      return;
    }

    if (event.type === "message_stop") {
      if (this.currentStreamId) {
        this.finalizeStream(this.currentStreamId);
        this.currentStreamId = null;
      }
    }
  }

  private finalizeStream(messageId: string): void {
    if (this.finalizedStreams.has(messageId)) return;
    this.finalizedStreams.add(messageId);
    const raw = this.streamTexts.get(messageId) ?? "";
    if (raw.trim().length === 0) return;
    const capped = truncateText(stripAnsi(raw), STREAM_TEXT_PREVIEW_CHARS);
    this.deps.emit(
      {
        type: "agent.output",
        sessionId: this.deps.sessionId,
        messageId,
        text: capped.text,
        delta: false,
        final: true,
      },
      true,
    );
  }

  private finalizeAllStreams(): void {
    if (this.currentStreamId) {
      this.finalizeStream(this.currentStreamId);
      this.currentStreamId = null;
    }
    for (const messageId of this.streamTexts.keys()) {
      this.finalizeStream(messageId);
    }
  }

  private handleAssistant(message: SDKAssistantMessage): void {
    if (message.parent_tool_use_id !== null) return;
    const parsed = parseAssistantMessage(message);

    // Streaming normally provides the text. This is a fallback for turns where
    // partial events are unavailable or a stream ended without message_stop.
    if (parsed.text.length > 0) {
      const streamed =
        parsed.messageId !== null && this.seenStreams.has(parsed.messageId);
      if (!streamed) {
        const fallbackId = `assistant-${message.uuid}`;
        if (!this.finalizedStreams.has(fallbackId)) {
          this.finalizedStreams.add(fallbackId);
          const capped = truncateText(
            stripAnsi(parsed.text),
            STREAM_TEXT_PREVIEW_CHARS,
          );
          this.deps.emit(
            {
              type: "agent.output",
              sessionId: this.deps.sessionId,
              messageId: fallbackId,
              text: capped.text,
              delta: false,
              final: true,
            },
            true,
          );
        }
      }
    }

    for (const toolUse of parsed.toolUses) {
      this.toolNames.set(toolUse.id, toolUse.name);
      if (this.sentToolUses.has(toolUse.id)) continue;
      this.sentToolUses.add(toolUse.id);
      this.deps.emit(
        {
          type: "agent.tool",
          sessionId: this.deps.sessionId,
          toolUseId: toolUse.id,
          name: toolUse.name,
          summary: summarizeToolCall(toolUse.name, toolUse.input),
          input: sanitizeToolInput(toolUse.input),
          at: Date.now(),
        },
        true,
      );
    }

    if (message.error) {
      this.deps.log(
        `[agent:${this.deps.sessionId}] assistant error: ${message.error}`,
      );
    }
  }

  private handleUserMessage(message: UserMessageLike): void {
    for (const result of extractToolResults(message)) {
      if (this.reportedToolResults.has(result.toolUseId)) continue;
      this.reportedToolResults.add(result.toolUseId);
      this.deps.emit(
        {
          type: "agent.tool_result",
          sessionId: this.deps.sessionId,
          toolUseId: result.toolUseId,
          name: this.toolNames.get(result.toolUseId) ?? null,
          output: result.output,
          isError: result.isError,
          truncated: result.truncated,
        },
        true,
      );
    }
  }

  private handleToolProgress(
    message: Extract<SDKMessage, { type: "tool_progress" }>,
  ): void {
    if (message.parent_tool_use_id !== null) return;
    const now = Date.now();
    const previous = this.lastProgressAt.get(message.tool_use_id) ?? 0;
    if (now - previous < 900 && !message.heartbeat) return;
    this.lastProgressAt.set(message.tool_use_id, now);
    this.toolNames.set(message.tool_use_id, message.tool_name);
    this.deps.emit(
      {
        type: "agent.tool_progress",
        sessionId: this.deps.sessionId,
        toolUseId: message.tool_use_id,
        name: message.tool_name,
        elapsedSeconds: message.elapsed_time_seconds,
      },
      false,
    );
  }

  private handleSystemMessage(message: Extract<SDKMessage, { type: "system" }>): void {
    const subtype = (message as { subtype?: unknown }).subtype;

    if (subtype === "status") {
      const status = (message as { status?: unknown }).status;
      if (status === "compacting") {
        this.emitNotice("info", "Compacting conversation context…");
      }
      return;
    }

    if (subtype === "compact_boundary") {
      this.emitNotice("info", "Conversation context was compacted.");
      return;
    }

    if (subtype === "permission_denied") {
      const toolUseId = (message as { tool_use_id?: unknown }).tool_use_id;
      const toolName = (message as { tool_name?: unknown }).tool_name;
      const reason = (message as { message?: unknown }).message;
      if (typeof toolUseId === "string") {
        if (!this.reportedToolResults.has(toolUseId)) {
          this.reportedToolResults.add(toolUseId);
          this.deps.emit(
            {
              type: "agent.tool_result",
              sessionId: this.deps.sessionId,
              toolUseId,
              name:
                typeof toolName === "string"
                  ? toolName
                  : (this.toolNames.get(toolUseId) ?? null),
              output:
                typeof reason === "string"
                  ? reason
                  : "The tool call was denied before execution.",
              isError: true,
              truncated: false,
            },
            true,
          );
        }
      }
      if (typeof reason === "string") {
        this.emitNotice("warning", reason);
      }
      return;
    }

    if (subtype === "worker_shutting_down") {
      this.emitNotice("warning", "The Claude Agent worker is shutting down.");
    }
  }

  private handleResult(message: SDKResultMessage): void {
    this.finalizeAllStreams();

    const interrupted = this.interruptRequested;
    this.interruptRequested = false;

    const rawText =
      message.subtype === "success"
        ? message.result
        : errorsToString("errors" in message ? message.errors : []).join("\n");
    const text = truncateText(stripAnsi(rawText ?? ""), RESULT_TEXT_PREVIEW_CHARS);
    const errors = interrupted
      ? []
      : message.subtype === "success"
        ? message.is_error
          ? [text.text]
          : []
        : errorsToString(message.errors);
    const isError = interrupted
      ? false
      : message.is_error || message.subtype !== "success";

    this.deps.emit(
      {
        type: "agent.result",
        sessionId: this.deps.sessionId,
        subtype: message.subtype,
        text: text.text || null,
        durationMs: message.duration_ms,
        durationApiMs: message.duration_api_ms,
        numTurns: message.num_turns,
        totalCostUsd: message.total_cost_usd,
        isError,
        interrupted,
        errors,
        permissionDenials: message.permission_denials.length,
      },
      true,
    );

    const stillQueued = (message.queued_turn_count ?? 0) > 0;
    this.turnActive = stillQueued;
    if (stillQueued) {
      this.deps.setStatus("running");
    } else if (interrupted) {
      this.deps.setStatus("idle");
    } else if (isError) {
      this.deps.setStatus(
        "error",
        errors[0] || text.text || "The agent turn ended with an error.",
      );
    } else {
      this.deps.setStatus("idle");
    }
  }

  private emitNotice(
    level: "info" | "warning" | "error",
    text: string,
  ): void {
    this.deps.emit(
      {
        type: "agent.notice",
        sessionId: this.deps.sessionId,
        level,
        text,
      },
      false,
    );
  }
}
