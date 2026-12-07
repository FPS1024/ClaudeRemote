import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  parseClientMessage,
  ProtocolError,
  type AuthSuccessMessage,
  type ClientMessage,
  type ServerMessage,
} from "./protocol.js";
import { isPrivateOrLoopbackAddress, verifyToken } from "./auth.js";

export interface ConnectedClient {
  id: string;
  remoteAddress: string | undefined;
  deviceName?: string;
}

export interface TransportHandlers {
  onAuthenticated: (client: ConnectedClient) => void;
  onMessage: (client: ConnectedClient, message: ClientMessage) => void;
  onClientDisconnected: (client: ConnectedClient) => void;
}

interface ClientState extends ConnectedClient {
  ws: WebSocket;
  authenticated: boolean;
  alive: boolean;
  authTimer: NodeJS.Timeout | null;
}

export interface WebSocketTransportOptions {
  server: Server;
  token: string;
  lanOnly: boolean;
  authInfo: Omit<AuthSuccessMessage, "type">;
  log?: (message: string) => void;
}

/**
 * Authenticated WebSocket transport on `/ws`.
 *
 * The transport owns authentication, liveness and message validation. The
 * router only sees validated, authenticated protocol messages.
 */
export class WebSocketTransport {
  private readonly wss: WebSocketServer;
  private readonly token: string;
  private readonly lanOnly: boolean;
  private readonly authInfo: Omit<AuthSuccessMessage, "type">;
  private readonly log: (message: string) => void;
  private readonly clients = new Map<string, ClientState>();
  private handlers: TransportHandlers | null = null;
  private readonly heartbeat: NodeJS.Timeout;

  constructor(options: WebSocketTransportOptions) {
    this.token = options.token;
    this.lanOnly = options.lanOnly;
    this.authInfo = options.authInfo;
    this.log = options.log ?? ((message) => console.log(message));

    this.wss = new WebSocketServer({
      server: options.server,
      path: "/ws",
      maxPayload: 2 * 1024 * 1024,
      perMessageDeflate: false,
    });

    this.wss.on("connection", (ws, request) => {
      this.handleConnection(ws, request.socket.remoteAddress);
    });

    this.heartbeat = setInterval(() => this.runHeartbeat(), 30_000);
    this.heartbeat.unref?.();
  }

  setHandlers(handlers: TransportHandlers): void {
    this.handlers = handlers;
  }

  authenticatedCount(): number {
    let count = 0;
    for (const client of this.clients.values()) {
      if (client.authenticated) count += 1;
    }
    return count;
  }

  send(client: ConnectedClient, message: ServerMessage): void {
    this.sendById(client.id, message);
  }

  sendById(clientId: string, message: ServerMessage): void {
    const client = this.clients.get(clientId);
    if (!client || !client.authenticated) return;
    this.sendRaw(client, message);
  }

  broadcast(message: ServerMessage): void {
    const payload = JSON.stringify(message);
    for (const client of this.clients.values()) {
      if (!client.authenticated) continue;
      this.sendJson(client, payload);
    }
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const client of this.clients.values()) {
      try {
        client.ws.close(1001, "Server shutting down");
      } catch {
        client.ws.terminate();
      }
    }
    this.clients.clear();
    try {
      this.wss.close();
    } catch {
      // Already closed.
    }
  }

  private handleConnection(ws: WebSocket, remoteAddress: string | undefined): void {
    if (this.lanOnly && !isPrivateOrLoopbackAddress(remoteAddress)) {
      this.log(`[ws] rejected non-local client from ${remoteAddress ?? "unknown"}`);
      ws.close(4004, "Only private/local network clients are allowed");
      return;
    }
    if (!this.handlers) {
      ws.close(1011, "Server is not ready");
      return;
    }

    const state: ClientState = {
      id: randomUUID(),
      ws,
      remoteAddress,
      authenticated: false,
      alive: true,
      authTimer: null,
    };
    this.clients.set(state.id, state);

    state.authTimer = setTimeout(() => {
      if (!state.authenticated) {
        this.sendRaw(state, {
          type: "error",
          code: "auth_timeout",
          message: "Authentication timed out",
        });
        ws.close(4001, "Authentication timeout");
      }
    }, 5_000);
    state.authTimer.unref?.();

    ws.on("pong", () => {
      state.alive = true;
    });

    ws.on("message", (raw: RawData) => {
      this.handleRawMessage(state, raw);
    });

    ws.on("error", (error) => {
      this.log(`[ws] socket error for ${state.id}: ${error.message}`);
    });

    ws.on("close", () => {
      if (state.authTimer) clearTimeout(state.authTimer);
      this.clients.delete(state.id);
      if (state.authenticated) {
        const client = this.toPublicClient(state);
        try {
          this.handlers?.onClientDisconnected(client);
        } catch (error) {
          this.log(`[ws] disconnect handler failed: ${(error as Error).message}`);
        }
      }
    });
  }

  private handleRawMessage(state: ClientState, raw: RawData): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString());
    } catch {
      this.protocolFailure(state, "Message must be valid JSON", !state.authenticated);
      return;
    }

    let message: ClientMessage;
    try {
      message = parseClientMessage(parsed);
    } catch (error) {
      const text = error instanceof ProtocolError ? error.message : "Invalid message";
      this.protocolFailure(state, text, !state.authenticated);
      return;
    }

    if (!state.authenticated) {
      if (message.type !== "auth") {
        this.sendRaw(state, {
          type: "error",
          code: "unauthorized",
          message: "Authenticate before sending commands",
        });
        state.ws.close(4003, "Unauthorized");
        return;
      }

      if (
        message.protocolVersion !== undefined &&
        message.protocolVersion !== this.authInfo.protocolVersion
      ) {
        this.sendRaw(state, {
          type: "error",
          code: "unsupported_protocol",
          message: `Unsupported protocol version ${message.protocolVersion}`,
        });
        state.ws.close(4005, "Unsupported protocol");
        return;
      }

      if (!verifyToken(message.token, this.token)) {
        this.log(
          `[ws] authentication failed from ${state.remoteAddress ?? "unknown"}`,
        );
        this.sendRaw(state, {
          type: "error",
          code: "unauthorized",
          message: "Invalid device token",
        });
        state.ws.close(4003, "Unauthorized");
        return;
      }

      state.authenticated = true;
      state.deviceName = message.deviceName;
      if (state.authTimer) {
        clearTimeout(state.authTimer);
        state.authTimer = null;
      }

      const success: AuthSuccessMessage = {
        type: "auth.success",
        ...this.authInfo,
      };
      this.sendRaw(state, success);
      this.log(
        `[ws] authenticated ${state.deviceName ?? "device"} from ` +
          `${state.remoteAddress ?? "unknown"}`,
      );

      try {
        this.handlers?.onAuthenticated(this.toPublicClient(state));
      } catch (error) {
        this.log(`[ws] auth handler failed: ${(error as Error).message}`);
      }
      return;
    }

    if (message.type === "auth") {
      this.sendRaw(state, {
        type: "error",
        code: "already_authenticated",
        message: "This connection is already authenticated",
      });
      return;
    }

    if (message.type === "ping") {
      this.sendRaw(state, { type: "pong", at: Date.now() });
      return;
    }

    try {
      this.handlers?.onMessage(this.toPublicClient(state), message);
    } catch (error) {
      this.sendRaw(state, {
        type: "error",
        code: "internal_error",
        message: `Request failed: ${(error as Error).message}`,
      });
    }
  }

  private protocolFailure(
    state: ClientState,
    message: string,
    closeConnection: boolean,
  ): void {
    this.sendRaw(state, {
      type: "error",
      code: "invalid_message",
      message,
    });
    if (closeConnection) {
      state.ws.close(4002, "Invalid message");
    }
  }

  private toPublicClient(state: ClientState): ConnectedClient {
    return {
      id: state.id,
      remoteAddress: state.remoteAddress,
      deviceName: state.deviceName,
    };
  }

  private sendRaw(client: ClientState, message: ServerMessage): void {
    this.sendJson(client, JSON.stringify(message));
  }

  private sendJson(client: ClientState, payload: string): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    try {
      client.ws.send(payload);
    } catch (error) {
      this.log(`[ws] send failed: ${(error as Error).message}`);
    }
  }

  private runHeartbeat(): void {
    for (const client of this.clients.values()) {
      if (!client.alive) {
        client.ws.terminate();
        continue;
      }
      client.alive = false;
      try {
        client.ws.ping();
      } catch {
        client.ws.terminate();
      }
    }
  }
}
