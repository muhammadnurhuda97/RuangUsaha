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
    this.emitter.emit('notification', event);
    return event;
  }

  subscribe(listener: (event: RealtimeNotificationEvent) => void): () => void {
    this.emitter.on('notification', listener);
    return () => {
      this.emitter.off('notification', listener);
    };
  }
}
