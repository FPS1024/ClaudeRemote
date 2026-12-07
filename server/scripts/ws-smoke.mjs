#!/usr/bin/env node
/**
 * End-to-end smoke test for the network/auth/session layer. It does not call
 * Anthropic and intentionally runs with ANTHROPIC_API_KEY unset.
 *
 * Usage: npm run build && npm run smoke
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, "..");
const PORT = 8789;
const TOKEN = "smoke-test-token-0123456789abcdef";
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "claude-remote-smoke-"));
const projectRoot = path.join(tempRoot, "projects");
const dbPath = path.join(tempRoot, "smoke.db");
const claudeConfig = path.join(tempRoot, "claude-config");
fs.mkdirSync(path.join(projectRoot, "demo-project"), { recursive: true });
fs.mkdirSync(path.join(projectRoot, "git-project", ".git"), { recursive: true });
fs.writeFileSync(path.join(projectRoot, ".hidden"), "not a project");
fs.mkdirSync(claudeConfig, { recursive: true });

const server = spawn(process.execPath, ["dist/index.js"], {
  cwd: serverRoot,
  env: {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(PORT),
    DEVICE_TOKEN: TOKEN,
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    PROJECT_ROOT: projectRoot,
    DATABASE_PATH: dbPath,
    CLAUDE_CONFIG_DIR: claudeConfig,
    LAN_ONLY: "true",
    MAX_HISTORY_EVENTS: "50",
    PAIRING_URL: "wss://agent.example.lan/ws",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let serverOutput = "";
server.stdout.on("data", (data) => {
  serverOutput += data.toString();
});
server.stderr.on("data", (data) => {
  serverOutput += data.toString();
});

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (server.exitCode !== null) {
      throw new Error(`Server exited early:\n${serverOutput}`);
    }
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return response.json();
    } catch {
      // Not listening yet.
    }
    await delay(100);
  }
  throw new Error(`Server did not become healthy:\n${serverOutput}`);
}

function getWithHost(pathname, hostHeader) {
  return new Promise((resolve, reject) => {
    const request = http.get(
      {
        hostname: "127.0.0.1",
        port: PORT,
        path: pathname,
        headers: { Host: hostHeader },
      },
      (response) => {
        let body = "";
        response.on("data", (chunk) => {
          body += chunk.toString();
        });
        response.on("end", () => {
          resolve({ status: response.statusCode, body });
        });
      },
    );
    request.on("error", reject);
  });
}

function openSocket() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const timer = setTimeout(() => reject(new Error("WebSocket open timeout")), 5_000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function collect(ws) {
  const messages = [];
  const waiters = [];
  ws.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    messages.push(message);
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (waiter.predicate(message)) {
        waiters.splice(index, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
    }
  });
  return {
    messages,
    next(predicate, timeoutMs = 5_000) {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, timer: null };
        waiter.timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(
            new Error(
              `Timed out waiting for message. Received:\n${JSON.stringify(messages, null, 2)}`,
            ),
          );
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
  };
}

function waitForClose(ws) {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve({ code: ws._closeCode ?? null });
      return;
    }
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
  });
}

async function main() {
  const health = await waitForHealth();
  assert.equal(health.status, "ok");
  assert.equal(health.protocolVersion, 1);
  assert.equal(health.agentConfigured, false);

  console.log("✓ health endpoint");

  const pairPage = await fetch(`${BASE}/pair`);
  assert.equal(pairPage.status, 200);
  assert.equal(pairPage.headers.get("cache-control"), "no-store");
  const pairHtml = await pairPage.text();
  assert.match(pairHtml, /\/pair\/qr\.svg/);
  assert.match(pairHtml, /wss:\/\/agent\.example\.lan\/ws/);
  assert.equal(pairHtml.includes(TOKEN), false);

  const pairQr = await fetch(`${BASE}/pair/qr.svg`);
  assert.equal(pairQr.status, 200);
  assert.match(pairQr.headers.get("content-type") ?? "", /image\/svg\+xml/);
  const svg = await pairQr.text();
  assert.match(svg, /<svg/);
  assert.equal(svg.includes(TOKEN), false);

  const rebound = await getWithHost("/pair/qr.svg", "evil.example");
  assert.equal(rebound.status, 403);
  assert.equal(rebound.body.includes("<svg"), false);
  console.log("✓ pairing page + QR image (loopback and Host guarded)");

  // A command before authentication closes the connection.
  const unauthenticated = await openSocket();
  unauthenticated.send(JSON.stringify({ type: "project.list" }));
  const unauthenticatedClose = await waitForClose(unauthenticated);
  assert.equal(unauthenticatedClose.code, 4003);
  console.log("✓ unauthenticated command rejected");

  // Wrong token closes too.
  const wrongToken = await openSocket();
  wrongToken.send(JSON.stringify({ type: "auth", token: "definitely-wrong-token" }));
  const wrongClose = await waitForClose(wrongToken);
  assert.equal(wrongClose.code, 4003);
  console.log("✓ invalid token rejected");

  const ws = await openSocket();
  const queue = collect(ws);
  ws.send(
    JSON.stringify({
      type: "auth",
      token: TOKEN,
      protocolVersion: 1,
      deviceName: "smoke-test",
    }),
  );
  const auth = await queue.next((message) => message.type === "auth.success");
  assert.equal(auth.server, "ClaudeRemote");
  const projectsMessage = await queue.next((message) => message.type === "project.list");
  assert.deepEqual(
    projectsMessage.projects.map((project) => project.id).sort(),
    ["demo-project", "git-project"],
  );
  assert.equal(
    projectsMessage.projects.find((project) => project.id === "git-project").isGit,
    true,
  );
  const emptyList = await queue.next((message) => message.type === "session.list");
  assert.equal(emptyList.sessions.length, 0);
  console.log("✓ auth + project allowlist bootstrap");

  ws.send(JSON.stringify({ type: "session.create", projectId: "demo-project", requestId: "req-1" }));
  const created = await queue.next(
    (message) => message.type === "session.created" && message.requestId === "req-1",
  );
  assert.equal(created.session.projectId, "demo-project");
  assert.equal(created.session.status, "idle");
  const sessionId = created.session.id;
  console.log("✓ session creation");

  ws.send(JSON.stringify({ type: "session.list" }));
  const sessionList = await queue.next(
    (message) => message.type === "session.list" && message.sessions.length === 1,
  );
  assert.equal(sessionList.sessions[0].id, sessionId);

  ws.send(JSON.stringify({ type: "session.history", sessionId }));
  const history = await queue.next(
    (message) => message.type === "session.history" && message.sessionId === sessionId,
  );
  assert.equal(history.session.id, sessionId);
  assert.deepEqual(history.events, []);
  console.log("✓ session list + history");

  ws.send(JSON.stringify({ type: "session.create", projectId: "../etc", requestId: "req-bad" }));
  const badProject = await queue.next(
    (message) => message.type === "error" && message.requestId === "req-bad",
  );
  assert.equal(badProject.code, "session_create_failed");
  console.log("✓ project traversal rejected");

  ws.send(JSON.stringify({ type: "approval.response", id: "missing", decision: "allow" }));
  const missingApproval = await queue.next(
    (message) => message.type === "error" && message.code === "approval_not_pending",
  );
  assert.ok(missingApproval.message);

  ws.send(
    JSON.stringify({
      type: "agent.start",
      sessionId,
      prompt: "Say hello",
      requestId: "req-agent",
    }),
  );
  const agentError = await queue.next(
    (message) => message.type === "error" && message.requestId === "req-agent",
  );
  assert.equal(agentError.code, "agent_not_configured");
  const statusError = await queue.next(
    (message) =>
      message.type === "agent.status" &&
      message.sessionId === sessionId &&
      message.status === "error",
  );
  assert.equal(statusError.status, "error");
  console.log("✓ missing API key reported safely");

  ws.close();
  await delay(100);
  console.log("✓ WebSocket smoke tests passed");
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  exitCode = 1;
  console.error("\n✗ Smoke test failed");
  console.error(error);
  console.error("\n--- server output ---\n" + serverOutput);
} finally {
  server.kill("SIGTERM");
  await delay(300);
  if (server.exitCode === null) server.kill("SIGKILL");
  fs.rmSync(tempRoot, { recursive: true, force: true });
  process.exit(exitCode);
}
