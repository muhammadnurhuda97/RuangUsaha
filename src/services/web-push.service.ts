import { Injectable, OnModuleInit, Optional } from '@nestjs/common';
import * as webpush from 'web-push';
import { SettingsService } from './settings.service';
import { RealtimeEventsService, RealtimeNotificationEvent } from './realtime-events.service';

export interface StoredPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  userId?: string;
  updatedAt?: string;
}

const VAPID_PUBLIC_KEY = 'web_push_vapid_public';
const VAPID_PRIVATE_KEY = 'web_push_vapid_private';
const ADMIN_SUBS_KEY = 'web_push_admin_subscriptions';
const MAX_SUBSCRIPTIONS = 50;

@Injectable()
export class WebPushService implements OnModuleInit {
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private publicKey = '';
  private subscribedRealtime = false;

  constructor(
    private readonly settingsService: SettingsService,
    @Optional() private readonly realtimeEvents?: RealtimeEventsService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.subscribedRealtime && this.realtimeEvents) {
      this.subscribedRealtime = true;
      this.realtimeEvents.subscribe((ev) => {
        void this.sendToAdmins(ev);
      });
    }
    try {
      await this.ensureInitialized();
    } catch (err) {
      console.warn('[WebPushService] Deferred initialization (settings unavailable yet):', (err as Error)?.message || err);
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized && this.publicKey) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const existing = await this.settingsService.getMany([VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY]);
        let pub = (existing[VAPID_PUBLIC_KEY] || '').trim();
        let priv = (existing[VAPID_PRIVATE_KEY] || '').trim();

        if (!pub || !priv) {
          const keys = webpush.generateVAPIDKeys();
          pub = keys.publicKey;
          priv = keys.privateKey;
          await this.settingsService.set(VAPID_PUBLIC_KEY, pub);
          await this.settingsService.set(VAPID_PRIVATE_KEY, priv);
        }

        webpush.setVapidDetails('mailto:admin@ruangusaha.local', pub, priv);
        this.publicKey = pub;
        this.initialized = true;
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  async getPublicKey(): Promise<string> {
    await this.ensureInitialized();
    return this.publicKey;
  }

  private async getAdminSubscriptions(): Promise<StoredPushSubscription[]> {
    try {
      const raw = await this.settingsService.get(ADMIN_SUBS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((s) => s && typeof s.endpoint === 'string' && s.keys?.p256dh && s.keys?.auth)
        : [];
    } catch {
      return [];
    }
  }

  private async setAdminSubscriptions(subs: StoredPushSubscription[]): Promise<void> {
    await this.settingsService.set(ADMIN_SUBS_KEY, JSON.stringify(subs.slice(-MAX_SUBSCRIPTIONS)));
  }

  async saveSubscription(sub: any, userId?: string): Promise<boolean> {
    const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint.trim() : '';
    const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
    const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth.trim() : '';
    if (!endpoint || !p256dh || !auth) return false;

    await this.ensureInitialized();

    const list = await this.getAdminSubscriptions();
    const filtered = list.filter((item) => item.endpoint !== endpoint);
    filtered.push({
      endpoint,
      expirationTime: typeof sub.expirationTime === 'number' ? sub.expirationTime : null,
      keys: { p256dh, auth },
      userId: userId || undefined,
      updatedAt: new Date().toISOString(),
    });
    await this.setAdminSubscriptions(filtered);
    return true;
  }

  async sendToAdmins(ev: RealtimeNotificationEvent): Promise<void> {
    try {
      await this.ensureInitialized();
      const subs = await this.getAdminSubscriptions();
      if (subs.length === 0) return;

      const payload = JSON.stringify({
        id: ev.id,
        title: ev.title,
        body: ev.body,
        url: ev.url || '/admin',
        icon: '/favicon.ico',
        badge: '/favicon.ico',
        tag: ev.id,
      });

      const expiredEndpoints = new Set<string>();
      await Promise.allSettled(
        subs.map(async (sub) => {
          try {
            await webpush.sendNotification(
              {
                endpoint: sub.endpoint,
                expirationTime: sub.expirationTime ?? null,
                keys: sub.keys,
              },
              payload,
              { TTL: 86400 },
            );
          } catch (err: any) {
            const code = err?.statusCode;
            if (code === 404 || code === 410) {
              expiredEndpoints.add(sub.endpoint);
            } else {
              console.warn('[WebPushService] Failed push delivery:', code || err?.message || err);
            }
          }
        }),
      );

      if (expiredEndpoints.size > 0) {
        const remaining = subs.filter((s) => !expiredEndpoints.has(s.endpoint));
        await this.setAdminSubscriptions(remaining);
      }
    } catch (err) {
      console.warn('[WebPushService] sendToAdmins error:', (err as Error)?.message || err);
    }
  }
}
