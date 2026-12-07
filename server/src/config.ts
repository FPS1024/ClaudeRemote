import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { SettingSource } from "@anthropic-ai/claude-agent-sdk";
import { normalizePairingUrl } from "./pairing.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const serverRoot = path.resolve(here, "..");

dotenv.config({ path: path.join(serverRoot, ".env"), quiet: true });

const packageJson = JSON.parse(
  fs.readFileSync(path.join(serverRoot, "package.json"), "utf8"),
) as { version?: string };

export const PROTOCOL_VERSION = 1;
const VERSION = packageJson.version ?? "0.1.0";

function readString(name: string): string | undefined {
  const raw = process.env[name];
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  return value.length > 0 ? value : undefined;
}

function readBoolean(name: string, fallback: boolean): boolean {
  const raw = readString(name);
  if (raw === undefined) return fallback;
  if (["1", "true", "yes", "on"].includes(raw.toLowerCase())) return true;
  if (["0", "false", "no", "off"].includes(raw.toLowerCase())) return false;
  throw new Error(`[config] ${name} must be true or false, got "${raw}"`);
}

function readInteger(
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = readString(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `[config] ${name} must be an integer between ${min} and ${max}, got "${raw}"`,
    );
  }
  return value;
}

function resolveFromServerRoot(value: string): string {
  return path.isAbsolute(value) ? value : path.resolve(serverRoot, value);
}

function parseSettingSources(raw: string | undefined): SettingSource[] {
  if (!raw) return ["project"];
  if (raw === "none" || raw === "[]") return [];
  const valid = new Set<SettingSource>(["user", "project", "local"]);
  const values = raw
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  for (const value of values) {
    if (!valid.has(value as SettingSource)) {
      throw new Error(
        `[config] CLAUDE_SETTING_SOURCES contains invalid source "${value}". Use user, project, local, or none.`,
      );
    }
  }
  return [...new Set(values)] as SettingSource[];
}

const deviceToken = readString("DEVICE_TOKEN");
if (!deviceToken) {
  throw new Error(
    "[config] DEVICE_TOKEN is required. Generate one with: openssl rand -hex 32",
  );
}
if (deviceToken.length < 16) {
  throw new Error("[config] DEVICE_TOKEN must be at least 16 characters");
}

const host = readString("HOST") ?? "0.0.0.0";
const port = readInteger("PORT", 8787, 1, 65535);
const rawPairingUrl = readString("PAIRING_URL");
let pairingUrl: string | null = null;
if (rawPairingUrl) {
  try {
    pairingUrl = normalizePairingUrl(rawPairingUrl, port);
  } catch (error) {
    throw new Error(`[config] ${(error as Error).message}`);
  }
}
const configuredProjectRoot =
  readString("PROJECT_ROOT") ?? path.join(os.homedir(), "Projects");
const projectRoot = path.resolve(configuredProjectRoot);
fs.mkdirSync(projectRoot, { recursive: true });
const projectRootReal = fs.realpathSync(projectRoot);

const databasePath = resolveFromServerRoot(
  readString("DATABASE_PATH") ?? "./data/claude-remote.db",
);
fs.mkdirSync(path.dirname(databasePath), { recursive: true });

const claudeConfigDir = resolveFromServerRoot(
  readString("CLAUDE_CONFIG_DIR") ?? "./data/claude-config",
);
fs.mkdirSync(claudeConfigDir, { recursive: true });

const anthropicApiKey = readString("ANTHROPIC_API_KEY") ?? null;
const anthropicAuthToken = readString("ANTHROPIC_AUTH_TOKEN") ?? null;
const anthropicBaseUrl = readString("ANTHROPIC_BASE_URL") ?? null;
const allowProviderOverrides = readBoolean("ALLOW_PROVIDER_OVERRIDES", false);

// CLAUDE_MODEL takes precedence. ANTHROPIC_MODEL is honored as a fallback.
// "default" intentionally leaves model selection to the bundled CLI.
const configuredModel =
  readString("CLAUDE_MODEL") ?? readString("ANTHROPIC_MODEL");
const model =
  configuredModel === "default"
    ? undefined
    : (configuredModel ?? "claude-opus-4-8");

export const config = {
  version: VERSION,
  protocolVersion: PROTOCOL_VERSION,
  host,
  port,
  pairingUrl,
  deviceToken,
  anthropicApiKey,
  anthropicAuthToken,
  anthropicBaseUrl,
  allowProviderOverrides,
  agentConfigured: Boolean(
    anthropicApiKey || (allowProviderOverrides && anthropicAuthToken)
  ),
  model,
  settingSources: parseSettingSources(readString("CLAUDE_SETTING_SOURCES")),
  projectRoot,
  projectRootReal,
  databasePath,
  claudeConfigDir,
  approvalTimeoutMs: readInteger("APPROVAL_TIMEOUT_MS", 120_000, 10_000, 900_000),
  maxHistoryEvents: readInteger("MAX_HISTORY_EVENTS", 400, 20, 5_000),
  lanOnly: readBoolean("LAN_ONLY", true),
};

export type AppConfig = typeof config;

/**
 * Build an explicit, sanitized environment for the Claude Code subprocess.
 * The SDK's `env` option replaces the inherited environment entirely, so the
 * full process env is copied and conflicting Anthropic credentials are removed.
 */
export function buildAgentEnv(): Record<string, string> {
  const source: NodeJS.ProcessEnv = { ...process.env };

  // Server-only configuration must not be exposed to agent tools. In
  // particular, NEVER leak DEVICE_TOKEN to a model-driven subprocess.
  for (const key of [
    "DEVICE_TOKEN",
    "DATABASE_PATH",
    "HOST",
    "PORT",
    "LAN_ONLY",
    "ALLOW_PROVIDER_OVERRIDES",
    "APPROVAL_TIMEOUT_MS",
    "MAX_HISTORY_EVENTS",
    "CLAUDE_SETTING_SOURCES",
    "CLAUDE_CONFIG_DIR",
    "CLAUDE_MODEL",
    "PROJECT_ROOT",
    "PAIRING_URL",
  ]) {
    delete source[key];
  }

  // Drop inherited Anthropic credentials and endpoints; only values captured by
  // this server's configuration are re-added below.
  delete source.ANTHROPIC_API_KEY;
  delete source.ANTHROPIC_AUTH_TOKEN;
  delete source.ANTHROPIC_BASE_URL;
  delete source.CLAUDE_CODE_OAUTH_TOKEN;

  if (!config.allowProviderOverrides) {
    delete source.CLAUDE_CODE_USE_BEDROCK;
    delete source.CLAUDE_CODE_USE_VERTEX;
    delete source.CLAUDE_CODE_USE_FOUNDRY;
    delete source.CLAUDE_CODE_USE_ANTHROPIC_AWS;
  }

  if (config.anthropicApiKey) {
    // API keys win when both credential forms are present, avoiding duplicate
    // Authorization/x-api-key headers.
    source.ANTHROPIC_API_KEY = config.anthropicApiKey;
  } else if (config.allowProviderOverrides && config.anthropicAuthToken) {
    source.ANTHROPIC_AUTH_TOKEN = config.anthropicAuthToken;
  }

  if (config.allowProviderOverrides && config.anthropicBaseUrl) {
    source.ANTHROPIC_BASE_URL = config.anthropicBaseUrl;
  }

  // Optional Claude Code overrides are pass-through. Empty values are removed so
  // the bundled CLI keeps its own defaults.
  for (const key of [
    "ANTHROPIC_MODEL",
    "ANTHROPIC_DEFAULT_OPUS_MODEL",
    "ANTHROPIC_DEFAULT_SONNET_MODEL",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    "CLAUDE_CODE_SUBAGENT_MODEL",
    "CLAUDE_CODE_EFFORT_LEVEL",
    "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  ]) {
    const value = source[key];
    if (typeof value !== "string" || value.trim().length === 0) {
      delete source[key];
    }
  }

  // An explicit CLAUDE_MODEL is authoritative. Remove ANTHROPIC_MODEL so the
  // CLI cannot override the SDK model option; it remains available when
  // CLAUDE_MODEL is empty or set to "default".
  const explicitModel = readString("CLAUDE_MODEL");
  if (explicitModel && explicitModel !== "default") {
    delete source.ANTHROPIC_MODEL;
  }

  source.CLAUDE_CONFIG_DIR = config.claudeConfigDir;
  source.CLAUDE_AGENT_SDK_CLIENT_APP = `claude-remote/${config.version}`;
  source.DISABLE_AUTOUPDATER = "1";
  source.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string") env[key] = value;
  }
  return env;
}
