import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'events';

export type RealtimeEventType =
  | 'order:created'
  | 'order:updated'
  | 'payment:uploaded'
  | 'service:created'
  | 'service:cancelled';

export interface RealtimeNotificationEvent {
  id: string;
  type: RealtimeEventType;
  title: string;
  body: string;
  url: string;
  createdAt: string;
  meta?: Record<string, unknown>;
}

@Injectable()
export class RealtimeEventsService {
  private readonly emitter = new EventEmitter();
  private readonly recentEvents: RealtimeNotificationEvent[] = [];
  private readonly maxBufferSize = 50;

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  emit(payload: Omit<RealtimeNotificationEvent, 'id' | 'createdAt'> & { id?: string; createdAt?: string }): RealtimeNotificationEvent {
    const event: RealtimeNotificationEvent = {
      id: payload.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: payload.type,
      title: payload.title,
      body: payload.body,
      url: payload.url,
      createdAt: payload.createdAt || new Date().toISOString(),
      meta: payload.meta,
    };
    this.recentEvents.push(event);
    if (this.recentEvents.length > this.maxBufferSize) {
      this.recentEvents.splice(0, this.recentEvents.length - this.maxBufferSize);
    }
    this.emitter.emit('notification', event);
    return event;
  }

  getRecentSince(sinceIso?: string): RealtimeNotificationEvent[] {
    if (!sinceIso) return [];
    const sinceMs = Date.parse(sinceIso);
    if (!Number.isFinite(sinceMs)) return [];
    return this.recentEvents.filter((ev) => Date.parse(ev.createdAt) > sinceMs);
  }

  subscribe(listener: (event: RealtimeNotificationEvent) => void): () => void {
    this.emitter.on('notification', listener);
    return () => {
      this.emitter.off('notification', listener);
    };
  }
}
