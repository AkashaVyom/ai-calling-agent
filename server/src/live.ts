import type { Server } from 'socket.io';

/** Live connections. This is the only call-related fact kept in memory: who has a page open right now. */
export class Live {
  private sequence = 0;
  constructor(public readonly io: Server) {}

  /** Newer messages always have a bigger number, also after a server restart. */
  nextSequence(): number {
    this.sequence = Math.max(this.sequence + 1, Date.now());
    return this.sequence;
  }

  private size(room: string): number {
    return this.io.sockets.adapter.rooms.get(room)?.size ?? 0;
  }
  isStaffConnected(userId: string): boolean {
    return this.size(`user:${userId}`) > 0;
  }
  isCustomerConnected(callId: string): boolean {
    return this.size(`call:${callId}`) > 0;
  }
  toCustomer(callId: string, event: string, data: unknown): void {
    this.io.to(`call:${callId}`).emit(event, data);
  }
  toUser(userId: string, event: string, data: unknown): void {
    this.io.to(`user:${userId}`).emit(event, data);
  }
  /** Tells open pages of ONE shop to load fresh data. No customer details are sent here. */
  shopChanged(shopId: string, what: 'calls' | 'requests' | 'team' | 'ai' | 'tickets' | 'products'): void {
    this.io.to(`shop:${shopId}`).emit('shop:changed', { what });
  }
  disconnectUser(userId: string): void {
    this.io.in(`user:${userId}`).disconnectSockets(true);
  }
}
