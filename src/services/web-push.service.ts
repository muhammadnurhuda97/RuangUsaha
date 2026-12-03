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
  private subject = 'mailto:support@ruangusaha.com';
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

  private resolveVapidSubject(storeEmail?: string | null): string {
    const email = String(storeEmail || '').trim();
    if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !/\.(local|localhost)$/i.test(email) && !/@localhost$/i.test(email)) {
      return `mailto:${email}`;
    }
    const envUrl = String(process.env.APP_URL || process.env.SITE_URL || '').trim();
    if (envUrl && /^https:\/\//i.test(envUrl) && !/localhost|127\.0\.0\.1/i.test(envUrl)) {
      return envUrl;
    }
    return 'mailto:support@ruangusaha.com';
  }

  private async resolveNotifIcon(): Promise<string> {
    try {
      const logo = String((await this.settingsService.get('store_logo')) || '').trim();
      if (logo && /\.(png|jpe?g|webp)$/i.test(logo)) {
        return logo;
      }
    } catch {}
    return '/static/images/icon-192.png';
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized && this.publicKey) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const existing = await this.settingsService.getMany([VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, 'store_email']);
        let pub = (existing[VAPID_PUBLIC_KEY] || '').trim();
        let priv = (existing[VAPID_PRIVATE_KEY] || '').trim();

        if (!pub || !priv) {
          const keys = webpush.generateVAPIDKeys();
          pub = keys.publicKey;
          priv = keys.privateKey;
          await this.settingsService.set(VAPID_PUBLIC_KEY, pub);
          await this.settingsService.set(VAPID_PRIVATE_KEY, priv);
        }

        this.subject = this.resolveVapidSubject(existing.store_email);
        webpush.setVapidDetails(this.subject, pub, priv);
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
    console.log(`[WebPushService] Saved admin push subscription (total=${Math.min(filtered.length, MAX_SUBSCRIPTIONS)})`);
    return true;
  }

  async getStatus(): Promise<{ initialized: boolean; subject: string; subscriptionCount: number }> {
    await this.ensureInitialized();
    const subs = await this.getAdminSubscriptions();
    return {
      initialized: this.initialized,
      subject: this.subject,
      subscriptionCount: subs.length,
    };
  }

  async sendToAdmins(ev: RealtimeNotificationEvent): Promise<{ subscriptionCount: number; sent: number; failed: number; errors: string[] }> {
    const errors: string[] = [];
    let sent = 0;
    let failed = 0;
    try {
      await this.ensureInitialized();
      const subs = await this.getAdminSubscriptions();
      if (subs.length === 0) {
        return { subscriptionCount: 0, sent: 0, failed: 0, errors };
      }

      const icon = await this.resolveNotifIcon();
      const payload = JSON.stringify({
        id: ev.id,
        title: ev.title,
        body: ev.body,
        url: ev.url || '/admin',
        icon,
        badge: '/static/images/icon-192.png',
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
              {
                TTL: 86400,
                urgency: 'high',
              },
            );
            sent++;
          } catch (err: any) {
            failed++;
            const code = err?.statusCode;
            const msg = String(code || err?.body || err?.message || err);
            errors.push(msg);
            if (code === 404 || code === 410) {
              expiredEndpoints.add(sub.endpoint);
            } else {
              console.warn('[WebPushService] Failed push delivery:', msg);
            }
          }
        }),
      );

      if (expiredEndpoints.size > 0) {
        const remaining = subs.filter((s) => !expiredEndpoints.has(s.endpoint));
        await this.setAdminSubscriptions(remaining);
      }
      console.log(`[WebPushService] Delivered push (${ev.type}) total=${subs.length} sent=${sent} failed=${failed}`);
      return { subscriptionCount: subs.length, sent, failed, errors };
    } catch (err) {
      const msg = (err as Error)?.message || String(err);
      console.warn('[WebPushService] sendToAdmins error:', msg);
      errors.push(msg);
      return { subscriptionCount: 0, sent, failed, errors };
    }
  }

  async sendTestToAdmins(): Promise<{ ok: boolean; subscriptionCount: number; sent: number; failed: number; errors: string[] }> {
    const result = await this.sendToAdmins({
      id: `test-${Date.now()}`,
      type: 'order:created',
      title: 'Tes Notifikasi RuangUsaha',
      body: 'Notifikasi heads-up & lock screen aktif di perangkat ini.',
      url: '/admin',
      createdAt: new Date().toISOString(),
    });
    return {
      ok: result.sent > 0,
      ...result,
    };
  }
}
