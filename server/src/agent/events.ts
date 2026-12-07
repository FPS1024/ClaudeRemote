import type { SDKAssistantMessage } from "@anthropic-ai/claude-agent-sdk";

export const TOOL_OUTPUT_PREVIEW_CHARS = 12_000;
export const TOOL_INPUT_STRING_PREVIEW_CHARS = 20_000;
export const RESULT_TEXT_PREVIEW_CHARS = 8_000;
export const STREAM_TEXT_PREVIEW_CHARS = 500_000;

const ANSI_PATTERN = /\u001b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
const CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export function stripAnsi(text: string): string {
  // Remove terminal escapes plus stray control characters, but keep \n and \t.
  return text.replace(ANSI_PATTERN, "").replace(CONTROL_PATTERN, "");
}

export function truncateText(
  input: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (input.length <= maxChars) return { text: input, truncated: false };
  return {
    text: `${input.slice(0, maxChars)}\n\n… [truncated ${input.length - maxChars} characters]`,
    truncated: true,
  };
}

/** JSON-safe, size-bounded copy of tool input for display/approval. */
export function sanitizeForWire(
  value: unknown,
  maxStringLength = TOOL_INPUT_STRING_PREVIEW_CHARS,
  depth = 0,
): unknown {
  if (depth > 8) return "[max depth reached]";
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return truncateText(stripAnsi(value), maxStringLength).text;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return String(value);
  if (Array.isArray(value)) {
    const head = value.slice(0, 200).map((item) => sanitizeForWire(item, maxStringLength, depth + 1));
    if (value.length > 200) head.push(`… [${value.length - 200} more items]`);
    return head;
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [key, entry] of entries.slice(0, 200)) {
      result[key] = sanitizeForWire(entry, maxStringLength, depth + 1);
    }
    if (entries.length > 200) {
      result["…"] = `${entries.length - 200} more keys`;
    }
    return result;
  }
  return String(value);
}

export function sanitizeToolInput(input: Record<string, unknown>): Record<string, unknown> {
  const sanitized = sanitizeForWire(input);
  if (sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)) {
    return sanitized as Record<string, unknown>;
  }
  return { value: sanitized };
}

function firstLine(text: string, max = 240): string {
  const compact = stripAnsi(text).replace(/\s+/g, " ").trim();
  return compact.length > max ? `${compact.slice(0, max)}…` : compact;
}

/** A short, human-oriented description of a tool call. */
export function summarizeToolCall(
  toolName: string,
  input: Record<string, unknown>,
  bridgeTitle?: string,
  bridgeDescription?: string,
): string {
  const candidateKeys: Record<string, string[]> = {
    Bash: ["command", "description"],
    Read: ["file_path"],
    Write: ["file_path"],
    Edit: ["file_path"],
    Glob: ["pattern"],
    Grep: ["pattern", "path"],
    WebFetch: ["url"],
    WebSearch: ["query"],
    Task: ["description"],
    Agent: ["description"],
    NotebookEdit: ["notebook_path"],
    LSP: ["operation", "filePath"],
  };

  for (const key of candidateKeys[toolName] ?? []) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return firstLine(value);
  }

  if (bridgeDescription?.trim()) return firstLine(bridgeDescription);
  if (bridgeTitle?.trim()) return firstLine(bridgeTitle);
  return toolName;
}

export interface ParsedToolResult {
  toolUseId: string;
  output: string;
  truncated: boolean;
  isError: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringifyContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (!isRecord(block)) {
        parts.push(String(block));
        continue;
      }
      if (block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      } else if (block.type === "image") {
        parts.push("[image]");
      } else {
        try {
          parts.push(JSON.stringify(block, null, 2));
        } catch {
          parts.push("[unrenderable block]");
        }
      }
    }
    return parts.join("\n");
  }
  if (content === undefined || content === null) return "";
  try {
    return JSON.stringify(content, null, 2);
  } catch {
    return String(content);
  }
}

export interface UserMessageLike {
  parent_tool_use_id: string | null;
  message: { content: unknown };
}

export function extractToolResults(message: UserMessageLike): ParsedToolResult[] {
  if (message.parent_tool_use_id !== null) return [];
  const content = message.message.content;
  if (!Array.isArray(content)) return [];

  const results: ParsedToolResult[] = [];
  for (const block of content) {
    if (!isRecord(block) || block.type !== "tool_result") continue;
    if (typeof block.tool_use_id !== "string") continue;
    const rawOutput = stringifyContent(block.content);
    const preview = truncateText(stripAnsi(rawOutput), TOOL_OUTPUT_PREVIEW_CHARS);
    results.push({
      toolUseId: block.tool_use_id,
      output: preview.text,
      truncated: preview.truncated,
      isError: block.is_error === true,
    });
  }
  return results;
}

export interface AssistantToolUse {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ParsedAssistantMessage {
  text: string;
  textBlocks: string[];
  toolUses: AssistantToolUse[];
  messageId: string | null;
}

export function parseAssistantMessage(
  message: SDKAssistantMessage,
): ParsedAssistantMessage {
  const textBlocks: string[] = [];
  const toolUses: AssistantToolUse[] = [];

  for (const block of message.message.content) {
    if (block.type === "text" && typeof block.text === "string") {
      textBlocks.push(block.text);
    } else if (block.type === "tool_use") {
      toolUses.push({
        id: block.id,
        name: block.name,
        input: isRecord(block.input) ? block.input : {},
      });
    }
  }

  return {
    text: textBlocks.join(""),
    textBlocks,
    toolUses,
    messageId:
      isRecord(message.message) && typeof message.message.id === "string"
        ? message.message.id
        : null,
  };
}

export function errorsToString(errors: unknown): string[] {
  if (!Array.isArray(errors)) return [];
  return errors
    .map((error) => (typeof error === "string" ? error : stringifyContent(error)))
    .filter((value) => value.trim().length > 0)
    .slice(0, 20);
}

export function stderrExcerpt(data: string): string {
  return truncateText(stripAnsi(data), 2_000).text;
}
