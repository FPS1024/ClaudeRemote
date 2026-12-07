import { createServer } from "node:http";
import os from "node:os";
import express from "express";
import { config } from "./config.js";
import { Store } from "./database/db.js";
import { ProjectManager, ProjectAccessError } from "./projects/manager.js";
import { SessionService, summarizeSession } from "./agent/sessions.js";
import { ApprovalManager } from "./approvals/manager.js";
import { AgentManager } from "./agent/manager.js";
import { WebSocketTransport, type ConnectedClient } from "./network/websocket.js";
import {
  ProtocolError,
  type ClientMessage,
  type ServerMessage,
} from "./network/protocol.js";

const store = new Store(config.databasePath);
const projects = new ProjectManager(config.projectRoot, config.projectRootReal);
const sessions = new SessionService(store, projects, config.maxHistoryEvents);

let transport: WebSocketTransport | undefined;

const broadcast = (message: ServerMessage): void => {
  transport?.broadcast(message);
};

function publishSessionStatus(
  sessionId: string,
  status: Parameters<SessionService["setStatus"]>[1],
  detail?: string,
  lastError: string | null = null,
): void {
  const record = sessions.get(sessionId);
  if (!record) return;
  sessions.setStatus(sessionId, status, lastError);
  broadcast({ type: "agent.status", sessionId, status, detail });
}

const approvals = new ApprovalManager({
  timeoutMs: config.approvalTimeoutMs,
  hasConnectedClients: () => (transport?.authenticatedCount() ?? 0) > 0,
  hooks: {
    onRequested: (message) => {
      sessions.recordEvent(message.sessionId, message);
      broadcast(message);

      const record = sessions.get(message.sessionId);
      if (record && record.status !== "interrupting") {
        sessions.setStatus(message.sessionId, "awaiting_approval");
        broadcast({
          type: "agent.status",
          sessionId: message.sessionId,
          status: "awaiting_approval",
        });
      }
    },
    onResolved: (message, remainingForSession) => {
      sessions.recordEvent(message.sessionId, message);
      broadcast(message);

      const record = sessions.get(message.sessionId);
      if (
        record &&
        record.status === "awaiting_approval" &&
        remainingForSession === 0
      ) {
        sessions.setStatus(message.sessionId, "running");
        broadcast({
          type: "agent.status",
          sessionId: message.sessionId,
          status: "running",
        });
      }
    },
  },
  log: (message) => console.log(message),
});

const agents = new AgentManager({
  config,
  sessions,
  projects,
  approvals,
  broadcast,
  log: (message) => console.log(message),
});

const app = express();
app.disable("x-powered-by");

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "ClaudeRemote",
    version: config.version,
    protocolVersion: config.protocolVersion,
    agentConfigured: config.agentConfigured,
    activeAgentSessions: agents.activeRunnerCount,
    pendingApprovals: approvals.size,
  });
});

app.get("/", (_req, res) => {
  res.json({
    service: "ClaudeRemote",
    message: "Connect over WebSocket at /ws",
    protocolVersion: config.protocolVersion,
  });
});

const server = createServer(app);

transport = new WebSocketTransport({
  server,
  token: config.deviceToken,
  lanOnly: config.lanOnly,
  authInfo: {
    protocolVersion: config.protocolVersion,
    server: "ClaudeRemote",
    version: config.version,
    model: config.model ?? null,
    agentConfigured: config.agentConfigured,
  },
  log: (message) => console.log(message),
});

function sendError(
  client: ConnectedClient,
  code: string,
  message: string,
  requestId?: string,
  sessionId?: string,
): void {
  transport?.send(client, {
    type: "error",
    code,
    message,
    requestId,
    sessionId,
  });
}

async function handleClientMessage(
  client: ConnectedClient,
  message: ClientMessage,
): Promise<void> {
  switch (message.type) {
    case "project.list": {
      let projectList;
      try {
        projectList = projects.list();
      } catch (error) {
        sendError(client, "project_error", (error as Error).message);
        return;
      }
      transport?.send(client, { type: "project.list", projects: projectList });
      return;
    }

    case "session.list": {
      transport?.send(client, { type: "session.list", sessions: sessions.list() });
      return;
    }

    case "session.create": {
      try {
        const record = sessions.create(message.projectId, message.title);
        const session = summarizeSession(record);
        broadcast({
          type: "session.created",
          session,
          requestId: message.requestId,
        });
      } catch (error) {
        const text =
          error instanceof ProjectAccessError || error instanceof ProtocolError
            ? error.message
            : `Unable to create session: ${(error as Error).message}`;
        sendError(client, "session_create_failed", text, message.requestId);
      }
      return;
    }

    case "session.history": {
      try {
        const history = sessions.history(message.sessionId, message.limit);
        transport?.send(client, history);
        for (const pending of approvals.pendingMessagesForSession(message.sessionId)) {
          transport?.send(client, pending);
        }
      } catch (error) {
        sendError(
          client,
          "session_not_found",
          (error as Error).message,
          undefined,
          message.sessionId,
        );
      }
      return;
    }

    case "agent.start": {
      await agents.start(message.sessionId, message.prompt, message.requestId);
      return;
    }

    case "agent.message": {
      await agents.message(message.sessionId, message.content, message.requestId);
      return;
    }

    case "agent.stop": {
      await agents.stop(message.sessionId);
      return;
    }

    case "approval.response": {
      const result = approvals.respondFromDevice(
        message.id,
        message.decision,
        message.reason,
      );
      if (!result.ok) {
        sendError(client, "approval_not_pending", result.error);
      }
      return;
    }

    case "auth":
    case "ping":
      return;
  }
}

transport.setHandlers({
  onAuthenticated: (client) => {
    try {
      transport?.send(client, { type: "project.list", projects: projects.list() });
      transport?.send(client, { type: "session.list", sessions: sessions.list() });
    } catch (error) {
      sendError(client, "bootstrap_failed", (error as Error).message);
    }
  },
  onMessage: (client, message) => {
    void handleClientMessage(client, message).catch((error) => {
      console.error("[router] message handler failed", error);
      sendError(client, "internal_error", (error as Error).message);
    });
  },
  onClientDisconnected: (client) => {
    console.log(
      `[ws] disconnected ${client.deviceName ?? "device"} (${client.id})`,
    );
    if ((transport?.authenticatedCount() ?? 0) === 0) {
      approvals.denyAll(
        "The controlling device disconnected before responding. The request was denied automatically.",
      );
    }
  },
});

function visibleLanUrls(): string[] {
  const urls: string[] = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4") continue;
      urls.push(`ws://${entry.address}:${config.port}/ws`);
    }
  }
  return urls;
}

const recovered = sessions.recoverAfterRestart();
if (recovered > 0) {
  console.log(`[startup] marked ${recovered} stale session(s) as interrupted`);
}

server.listen(config.port, config.host, () => {
  console.log(
    `ClaudeRemote ${config.version} listening on http://${config.host}:${config.port}`,
  );
  console.log(`Health:  http://127.0.0.1:${config.port}/health`);
  for (const url of visibleLanUrls()) {
    console.log(`iPhone:  ${url}`);
  }
  console.log(
    `Projects root: ${config.projectRoot} | model: ${config.model ?? "CLI default"} | ` +
      `LAN-only: ${config.lanOnly ? "yes" : "no"}`,
  );
  if (!config.agentConfigured) {
    console.warn(
      "[startup] ANTHROPIC_API_KEY is missing. The phone can connect, but agent turns will fail.",
    );
  }
  console.log(
    "[startup] Transport is plain ws:// for the trusted-LAN V1. Put a TLS reverse proxy in front for any untrusted network.",
  );
});

server.on("error", (error) => {
  console.error("[server] failed", error);
  process.exitCode = 1;
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[shutdown] received ${signal}`);

  transport?.close();
  approvals.denyAll("The Claude Remote server is shutting down.");
  agents.closeAll();

  const forceExit = setTimeout(() => {
    console.error("[shutdown] forced exit");
    process.exit(1);
  }, 5_000);
  forceExit.unref();

  server.close(() => {
    try {
      store.close();
    } catch {
      // Best effort.
    }
    clearTimeout(forceExit);
    console.log("[shutdown] complete");
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (reason) => {
  console.error("[unhandledRejection]", reason);
});
process.on("uncaughtException", (error) => {
  console.error("[uncaughtException]", error);
});
