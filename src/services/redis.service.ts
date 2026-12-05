import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis, { type RedisOptions } from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private client: Redis | null = null;
  private enabled = false;
  private connected = false;
  private readonly keyPrefix: string;

  constructor() {
    this.keyPrefix = String(process.env.REDIS_KEY_PREFIX || 'ruangusaha:').trim() || 'ruangusaha:';
  }

  private buildOptions(): { url?: string; options: RedisOptions } | null {
    const rawUrl = String(process.env.REDIS_URL || '').trim();
    const rawSocket = String(process.env.REDIS_SOCKET || '').trim();
    const rawHost = String(process.env.REDIS_HOST || '').trim();

    if (!rawUrl && !rawSocket && !rawHost) {
      return null;
    }

    const common: RedisOptions = {
      keyPrefix: this.keyPrefix,
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      retryStrategy: (times) => Math.min(times * 1000, 15000),
    };

    if (rawSocket || (rawUrl && rawUrl.startsWith('/'))) {
      return {
        options: {
          ...common,
          path: rawSocket || rawUrl,
          password: process.env.REDIS_PASSWORD || undefined,
          db: process.env.REDIS_DB ? parseInt(process.env.REDIS_DB, 10) || 0 : 0,
        },
      };
    }

    if (rawUrl) {
      return {
        url: rawUrl,
        options: common,
      };
    }

    return {
      options: {
        ...common,
        host: rawHost,
        port: process.env.REDIS_PORT ? parseInt(process.env.REDIS_PORT, 10) || 6379 : 6379,
        password: process.env.REDIS_PASSWORD || undefined,
        db: process.env.REDIS_DB ? parseInt(process.env.REDIS_DB, 10) || 0 : 0,
      },
    };
  }

  async onModuleInit() {
    if (process.env.VITEST) return;
    const cfg = this.buildOptions();
    if (!cfg) {
      console.log('[RedisService] Disabled (REDIS_URL/REDIS_HOST not set); using PostgreSQL fallback.');
      return;
    }

    this.enabled = true;
    this.client = cfg.url ? new Redis(cfg.url, cfg.options) : new Redis(cfg.options);

    this.client.on('ready', () => {
      this.connected = true;
      console.log(`[RedisService] Connected (prefix=${this.keyPrefix})`);
    });
    this.client.on('close', () => {
      this.connected = false;
    });
    this.client.on('error', (err) => {
      this.connected = false;
      console.warn('[RedisService] Connection warning:', err?.message || err);
    });

    try {
      await this.client.connect();
    } catch (err: any) {
      this.connected = false;
      console.warn('[RedisService] Initial connect failed (fallback active):', err?.message || err);
    }
  }

  async onModuleDestroy() {
    if (this.client) {
      try {
        await this.client.quit();
      } catch {
        this.client.disconnect();
      }
      this.client = null;
      this.connected = false;
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isConnected(): boolean {
    return Boolean(this.client && this.connected && this.client.status === 'ready');
  }

  getStatus(): 'disabled' | 'connected' | 'disconnected' {
    if (!this.enabled) return 'disabled';
    return this.isConnected() ? 'connected' : 'disconnected';
  }

  async get(key: string): Promise<string | null> {
    if (!this.isConnected() || !this.client) return null;
    try {
      return await this.client.get(key);
    } catch {
      return null;
    }
  }

  async mget(keys: string[]): Promise<Array<string | null> | null> {
    if (!this.isConnected() || !this.client || keys.length === 0) return null;
    try {
      return await this.client.mget(...keys);
    } catch {
      return null;
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<boolean> {
    if (!this.isConnected() || !this.client) return false;
    try {
      if (ttlSeconds && ttlSeconds > 0) {
        await this.client.set(key, value, 'EX', Math.round(ttlSeconds));
      } else {
        await this.client.set(key, value);
      }
      return true;
    } catch {
      return false;
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (!this.isConnected() || !this.client || keys.length === 0) return;
    try {
      await this.client.del(...keys);
    } catch {}
  }

  async delByPrefix(prefix: string): Promise<void> {
    if (!this.isConnected() || !this.client) return;
    try {
      const fullPattern = `${this.keyPrefix}${prefix}*`;
      let cursor = '0';
      do {
        const [nextCursor, found] = await this.client.scan(cursor, 'MATCH', fullPattern, 'COUNT', 100);
        cursor = nextCursor;
        if (found.length > 0) {
          const stripped = found.map((k) => (k.startsWith(this.keyPrefix) ? k.slice(this.keyPrefix.length) : k));
          await this.client.del(...stripped);
        }
      } while (cursor !== '0');
    } catch {}
  }

  async getJson<T = unknown>(key: string): Promise<T | null> {
    const raw = await this.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds?: number): Promise<boolean> {
    try {
      return await this.set(key, JSON.stringify(value), ttlSeconds);
    } catch {
      return false;
    }
  }
}
