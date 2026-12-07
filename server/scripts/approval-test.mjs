#!/usr/bin/env node
/** Unit tests for the remote approval queue. No Anthropic calls are made. */
import assert from "node:assert/strict";
import { ApprovalManager } from "../dist/approvals/manager.js";

function makeHarness({ connected = true, timeoutMs = 1_000 } = {}) {
  const events = [];
  const manager = new ApprovalManager({
    timeoutMs,
    hasConnectedClients: () => connected,
    hooks: {
      onRequested: (message) => events.push({ kind: "request", message }),
      onResolved: (message, remaining) =>
        events.push({ kind: "response", message, remaining }),
    },
    log: () => {},
  });
  return { manager, events };
}

function input(sessionId, toolUseId, signal) {
  return {
    sessionId,
    toolName: "Bash",
    toolUseId,
    input: { command: "npm test", description: "Run tests" },
    signal,
    title: "Claude wants to run npm test",
  };
}

const originalConsoleLog = console.log;

// Explicit allow is bound to the exact request and original input.
{
  const { manager, events } = makeHarness();
  const controller = new AbortController();
  const resultPromise = manager.request(input("s1", "tu1", controller.signal));
  const request = events.find((event) => event.kind === "request")?.message;
  assert.ok(request, "request event emitted");
  assert.equal(request.summary, "npm test");
  assert.equal(request.input.command, "npm test");
  assert.equal(manager.size, 1);

  assert.deepEqual(manager.respondFromDevice(request.id, "allow"), { ok: true });
  const result = await resultPromise;
  assert.equal(result.behavior, "allow");
  assert.equal(result.toolUseID, "tu1");
  assert.deepEqual(result.updatedInput, { command: "npm test", description: "Run tests" });
  assert.equal(manager.size, 0);

  const response = events.find((event) => event.kind === "response")?.message;
  assert.equal(response.decision, "allow");
  assert.equal(response.automatic, false);
}

// Explicit deny carries the reason back to the agent.
{
  const { manager, events } = makeHarness();
  const controller = new AbortController();
  const resultPromise = manager.request(input("s2", "tu2", controller.signal));
  const request = events.find((event) => event.kind === "request").message;
  manager.respondFromDevice(request.id, "deny", "Do not run arbitrary installs.");
  const result = await resultPromise;
  assert.equal(result.behavior, "deny");
  assert.equal(result.message, "Do not run arbitrary installs.");
  const response = events.find((event) => event.kind === "response").message;
  assert.equal(response.automatic, false);
}

// Unknown or stale request ids cannot approve anything.
{
  const { manager } = makeHarness();
  const controller = new AbortController();
  const firstPromise = manager.request(input("s3", "tu3", controller.signal));
  const secondPromise = manager.request(input("s3", "tu4", new AbortController().signal));
  const request = manager.pendingMessagesForSession("s3")[0];
  assert.deepEqual(manager.respondFromDevice("missing-id", "allow"), {
    ok: false,
    error: "Approval is no longer pending (it may have timed out or been cancelled)",
  });
  assert.deepEqual(manager.respondFromDevice(request.id, "allow"), { ok: true });
  const first = await firstPromise;
  assert.equal(first.behavior, "allow");
  assert.equal(manager.countForSession("s3"), 1);
  manager.denyAll("test cleanup");
  const second = await secondPromise;
  assert.equal(second.behavior, "deny");
}

// A timeout always denies.
{
  const { manager, events } = makeHarness({ timeoutMs: 40 });
  const controller = new AbortController();
  const result = await manager.request(input("s4", "tu5", controller.signal));
  assert.equal(result.behavior, "deny");
  assert.match(result.message, /timed out|denied/i);
  const response = events.find((event) => event.kind === "response").message;
  assert.equal(response.automatic, true);
  assert.equal(response.decision, "deny");
}

// No connected device denies immediately rather than waiting.
{
  const { manager, events } = makeHarness({ connected: false, timeoutMs: 60_000 });
  const started = Date.now();
  const controller = new AbortController();
  const result = await manager.request(input("s5", "tu6", controller.signal));
  assert.equal(result.behavior, "deny");
  assert.ok(Date.now() - started < 1_000, "denial should be immediate");
  const response = events.find((event) => event.kind === "response").message;
  assert.equal(response.automatic, true);
  assert.match(response.reason, /No controlling device/i);
}

// Aborting the SDK request denies automatically.
{
  const { manager } = makeHarness();
  const controller = new AbortController();
  const resultPromise = manager.request(input("s6", "tu7", controller.signal));
  controller.abort();
  const result = await resultPromise;
  assert.equal(result.behavior, "deny");
  assert.equal(result.decisionClassification, "config");
  assert.equal(manager.size, 0);
}

// A signal already aborted before the request never creates a pending entry.
{
  const { manager, events } = makeHarness();
  const controller = new AbortController();
  controller.abort();
  const result = await manager.request(input("s7", "tu8", controller.signal));
  assert.equal(result.behavior, "deny");
  assert.equal(manager.size, 0);
  assert.equal(events.filter((event) => event.kind === "request").length, 0);
}

console.log("Approval checks passed");
