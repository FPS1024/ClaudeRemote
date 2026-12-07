import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type {
  ApprovalRequestMessage,
  ApprovalResponseMessage,
} from "../network/protocol.js";

export interface PendingApproval {
  id: string;
  sessionId: string;
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
  requestMessage: ApprovalRequestMessage;
  createdAt: number;
  expiresAt: number;
  timer: NodeJS.Timeout | null;
  signal: AbortSignal;
  abortListener: (() => void) | null;
  settled: boolean;
  resolve: (result: PermissionResult) => void;
  responseMessage?: ApprovalResponseMessage;
}

/**
 * Index of approvals that are waiting for a device decision. Keyed by the
 * server-generated approval id, never by a global "approved" flag.
 */
export class PendingApprovals {
  private readonly items = new Map<string, PendingApproval>();

  add(approval: PendingApproval): void {
    this.items.set(approval.id, approval);
  }

  get(id: string): PendingApproval | undefined {
    return this.items.get(id);
  }

  remove(id: string): PendingApproval | undefined {
    const item = this.items.get(id);
    this.items.delete(id);
    return item;
  }

  list(): PendingApproval[] {
    return [...this.items.values()];
  }

  listForSession(sessionId: string): PendingApproval[] {
    return [...this.items.values()].filter((item) => item.sessionId === sessionId);
  }

  countForSession(sessionId: string): number {
    let count = 0;
    for (const item of this.items.values()) {
      if (item.sessionId === sessionId) count += 1;
    }
    return count;
  }

  clear(): PendingApproval[] {
    const items = this.list();
    this.items.clear();
    return items;
  }

  get size(): number {
    return this.items.size;
  }
}
