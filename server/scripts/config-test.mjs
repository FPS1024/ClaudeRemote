import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, "..");
const distConfig = path.join(serverRoot, "dist", "config.js");

if (!fs.existsSync(distConfig)) {
  console.error("dist/config.js is missing. Run npm run build first.");
  process.exit(1);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "claude-remote-config-"));
const tempHome = path.join(tempRoot, "home");
const tempProjects = path.join(tempRoot, "projects");
const tempConfig = path.join(tempRoot, "claude-config");
const tempDatabase = path.join(tempRoot, "claude-remote.db");
fs.mkdirSync(tempHome, { recursive: true });

const baseEnv = {
  PATH: process.env.PATH ?? "",
  HOME: tempHome,
  TMPDIR: os.tmpdir(),
  // Empty values intentionally mask any values inherited from server/.env.
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_AUTH_TOKEN: "",
  ANTHROPIC_BASE_URL: "",
  ANTHROPIC_MODEL: "",
  ANTHROPIC_DEFAULT_OPUS_MODEL: "",
  ANTHROPIC_DEFAULT_SONNET_MODEL: "",
  ANTHROPIC_DEFAULT_HAIKU_MODEL: "",
  CLAUDE_CODE_SUBAGENT_MODEL: "",
  CLAUDE_CODE_EFFORT_LEVEL: "",
  CLAUDE_CODE_AUTO_COMPACT_WINDOW: "",
  CLAUDE_CODE_OAUTH_TOKEN: "",
  CLAUDE_CODE_USE_BEDROCK: "",
  CLAUDE_CODE_USE_VERTEX: "",
  CLAUDE_CODE_USE_FOUNDRY: "",
  CLAUDE_CODE_USE_ANTHROPIC_AWS: "",
  CLAUDE_MODEL: "",
  ALLOW_PROVIDER_OVERRIDES: "",
  CLAUDE_SETTING_SOURCES: "project",
  CLAUDE_CONFIG_DIR: tempConfig,
  DATABASE_PATH: tempDatabase,
  PROJECT_ROOT: tempProjects,
  DEVICE_TOKEN: "config-test-device-token-0123456789",
  PAIRING_URL: "",
};

const moduleUrl = pathToFileURL(distConfig).href;
const childSource = `
import { config, buildAgentEnv } from ${JSON.stringify(moduleUrl)};
const env = buildAgentEnv();
process.stdout.write(JSON.stringify({
  agentConfigured: config.agentConfigured,
  model: config.model ?? null,
  anthropicApiKey: config.anthropicApiKey,
  anthropicAuthToken: config.anthropicAuthToken,
  anthropicBaseUrl: config.anthropicBaseUrl,
  allowProviderOverrides: config.allowProviderOverrides,
  pairingUrl: config.pairingUrl,
  env
}));
`;

function loadConfig(overrides) {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", childSource],
    {
      cwd: serverRoot,
      env: { ...baseEnv, ...overrides },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `config child process failed: ${result.stderr || result.stdout || result.error}`,
    );
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`config child produced non-JSON output: ${result.stdout}`);
  }
}

let checks = 0;

function check(name, condition, detail) {
  checks += 1;
  if (!condition) {
    throw new Error(`FAIL: ${name}${detail ? ` (${detail})` : ""}`);
  }
}

function expectEqual(name, actual, expected) {
  check(
    name,
    actual === expected,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

function expectMissing(name, result, key) {
  check(
    name,
    !(key in result.env),
    `unexpected ${key}=${JSON.stringify(result.env[key])}`,
  );
}

function expectEnv(name, result, key, expected) {
  expectEqual(`${name}: env.${key}`, result.env[key], expected);
}

function expectServerOnlyStripped(result) {
  for (const key of [
    "DEVICE_TOKEN",
    "ALLOW_PROVIDER_OVERRIDES",
    "HOST",
    "PORT",
    "LAN_ONLY",
    "APPROVAL_TIMEOUT_MS",
    "MAX_HISTORY_EVENTS",
    "DATABASE_PATH",
    "PROJECT_ROOT",
    "CLAUDE_SETTING_SOURCES",
    "CLAUDE_MODEL",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "PAIRING_URL",
  ]) {
    expectMissing(`${key} is server-only`, result, key);
  }
  expectEqual(
    "dedicated CLAUDE_CONFIG_DIR is retained",
    result.env.CLAUDE_CONFIG_DIR,
    tempConfig,
  );
}

try {
  const noCredentials = loadConfig({});
  expectEqual("no credentials: agentConfigured", noCredentials.agentConfigured, false);
  expectEqual("no credentials: model fallback", noCredentials.model, "claude-opus-4-8");
  expectEqual("no credentials: API key", noCredentials.anthropicApiKey, null);
  expectEqual("no credentials: auth token", noCredentials.anthropicAuthToken, null);
  expectEqual("no credentials: base URL", noCredentials.anthropicBaseUrl, null);
  expectMissing("no credentials: inherited API key removed", noCredentials, "ANTHROPIC_API_KEY");
  expectMissing("no credentials: inherited auth token removed", noCredentials, "ANTHROPIC_AUTH_TOKEN");
  expectMissing("no credentials: inherited base URL removed", noCredentials, "ANTHROPIC_BASE_URL");
  expectServerOnlyStripped(noCredentials);

  const apiKey = loadConfig({
    ANTHROPIC_API_KEY: "sk-ant-config-test",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth-config-test",
    CLAUDE_CODE_USE_BEDROCK: "1",
    DEVICE_TOKEN: "another-test-device-token-0123456789",
  });
  expectEqual("API key: agentConfigured", apiKey.agentConfigured, true);
  expectEqual("API key: credential", apiKey.anthropicApiKey, "sk-ant-config-test");
  expectEqual("API key: no auth token", apiKey.anthropicAuthToken, null);
  expectEnv("API key", apiKey, "ANTHROPIC_API_KEY", "sk-ant-config-test");
  expectMissing("API key: auth token not passed", apiKey, "ANTHROPIC_AUTH_TOKEN");
  expectMissing("API key: base URL not passed", apiKey, "ANTHROPIC_BASE_URL");
  expectMissing("API key: OAuth token not passed", apiKey, "CLAUDE_CODE_OAUTH_TOKEN");
  expectMissing("API key: Bedrock switch not passed by default", apiKey, "CLAUDE_CODE_USE_BEDROCK");
  expectServerOnlyStripped(apiKey);

  const gatedAuth = loadConfig({
    ANTHROPIC_AUTH_TOKEN: "bearer-config-test",
    ANTHROPIC_BASE_URL: "https://gateway.invalid/v1",
    CLAUDE_CODE_USE_BEDROCK: "1",
  });
  expectEqual("gated auth: not configured", gatedAuth.agentConfigured, false);
  expectEqual("gated auth: token captured", gatedAuth.anthropicAuthToken, "bearer-config-test");
  expectEqual("gated auth: base captured", gatedAuth.anthropicBaseUrl, "https://gateway.invalid/v1");
  expectMissing("gated auth: token not passed", gatedAuth, "ANTHROPIC_AUTH_TOKEN");
  expectMissing("gated auth: base URL not passed", gatedAuth, "ANTHROPIC_BASE_URL");
  expectMissing("gated auth: provider switch not passed", gatedAuth, "CLAUDE_CODE_USE_BEDROCK");

  const gateway = loadConfig({
    ANTHROPIC_AUTH_TOKEN: "bearer-config-test",
    ANTHROPIC_BASE_URL: "https://gateway.invalid/v1",
    ALLOW_PROVIDER_OVERRIDES: "true",
    CLAUDE_CODE_USE_BEDROCK: "1",
  });
  expectEqual("gateway: configured", gateway.agentConfigured, true);
  expectEqual("gateway: overrides allowed", gateway.allowProviderOverrides, true);
  expectEnv("gateway", gateway, "ANTHROPIC_AUTH_TOKEN", "bearer-config-test");
  expectEnv("gateway", gateway, "ANTHROPIC_BASE_URL", "https://gateway.invalid/v1");
  expectMissing("gateway: API key not invented", gateway, "ANTHROPIC_API_KEY");
  expectEnv("gateway: provider switch preserved", gateway, "CLAUDE_CODE_USE_BEDROCK", "1");
  expectServerOnlyStripped(gateway);

  const bothCredentials = loadConfig({
    ANTHROPIC_API_KEY: "sk-ant-config-test",
    ANTHROPIC_AUTH_TOKEN: "bearer-config-test",
    ANTHROPIC_BASE_URL: "https://gateway.invalid/v1",
    ALLOW_PROVIDER_OVERRIDES: "true",
  });
  expectEnv("both credentials", bothCredentials, "ANTHROPIC_API_KEY", "sk-ant-config-test");
  expectMissing("both credentials: auth token omitted", bothCredentials, "ANTHROPIC_AUTH_TOKEN");
  expectEnv(
    "both credentials: base URL remains allowed",
    bothCredentials,
    "ANTHROPIC_BASE_URL",
    "https://gateway.invalid/v1",
  );

  const explicitModel = loadConfig({
    ANTHROPIC_API_KEY: "sk-ant-config-test",
    ANTHROPIC_MODEL: "fallback-model",
    CLAUDE_MODEL: "primary-model",
  });
  expectEqual("explicit model: resolved", explicitModel.model, "primary-model");
  expectMissing("explicit model: ANTHROPIC_MODEL removed", explicitModel, "ANTHROPIC_MODEL");

  const fallbackModel = loadConfig({
    ANTHROPIC_API_KEY: "sk-ant-config-test",
    ANTHROPIC_MODEL: "fallback-model",
  });
  expectEqual("fallback model: resolved", fallbackModel.model, "fallback-model");
  expectEnv("fallback model", fallbackModel, "ANTHROPIC_MODEL", "fallback-model");

  const cliDefault = loadConfig({
    ANTHROPIC_API_KEY: "sk-ant-config-test",
    ANTHROPIC_MODEL: "fallback-model",
    CLAUDE_MODEL: "default",
  });
  expectEqual("default sentinel: no SDK model", cliDefault.model, null);
  expectEnv(
    "default sentinel: CLI may use ANTHROPIC_MODEL",
    cliDefault,
    "ANTHROPIC_MODEL",
    "fallback-model",
  );

  const normalizedPairing = loadConfig({
    ANTHROPIC_API_KEY: "sk-ant-config-test",
    PAIRING_URL: "https://agent.example.lan",
  });
  expectEqual(
    "pairing URL normalization",
    normalizedPairing.pairingUrl,
    "wss://agent.example.lan/ws",
  );
  expectMissing("PAIRING_URL is server-only", normalizedPairing, "PAIRING_URL");

  const optionalModels = loadConfig({
    ANTHROPIC_API_KEY: "sk-ant-config-test",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "opus-alias",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "sonnet-alias",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "   ",
    CLAUDE_CODE_SUBAGENT_MODEL: "subagent-alias",
    CLAUDE_CODE_EFFORT_LEVEL: "high",
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000",
  });
  expectEnv("optional model", optionalModels, "ANTHROPIC_DEFAULT_OPUS_MODEL", "opus-alias");
  expectEnv("optional model", optionalModels, "ANTHROPIC_DEFAULT_SONNET_MODEL", "sonnet-alias");
  expectMissing("optional model: blank value removed", optionalModels, "ANTHROPIC_DEFAULT_HAIKU_MODEL");
  expectEnv("optional model", optionalModels, "CLAUDE_CODE_SUBAGENT_MODEL", "subagent-alias");
  expectEnv("optional model", optionalModels, "CLAUDE_CODE_EFFORT_LEVEL", "high");
  expectEnv("optional model", optionalModels, "CLAUDE_CODE_AUTO_COMPACT_WINDOW", "200000");
  expectServerOnlyStripped(optionalModels);

  console.log(`Configuration tests passed (${checks} checks).`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
