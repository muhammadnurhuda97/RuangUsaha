import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { SettingsService } from './settings.service';
import { AuthService } from './auth.service';
import { resolveBaseUrl } from '../common/url.helper';
import { normalizePhoneTo62 } from '../common/phone.helper';
import { renderWaTemplateString } from '../common/wa-templates';

export const DEFAULT_WA_GATEWAY_BASE_URL = 'https://whatsapp.rmt-lumajangnetwork.my.id';
const WA_RETRY_QUEUE_KEY = 'wa_gateway_retry_queue';
const WA_RETRY_DELAYS_SEC = [15, 30, 60, 120, 300, 600, 900, 1800];
const WA_RETRY_MAX_ITEMS = 100;

export interface WaRetryQueueItem {
  id: string;
  to: string;
  message: string;
  footer?: string;
  attempts: number;
  maxAttempts: number;
  nextRetryAt: number;
  createdAt: number;
  lastError?: string;
}

export interface WaGatewayConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  sender: string;
  adminNumbers: string;
  footer: string;
}

export interface WaGatewayOverrides {
  baseUrl?: string;
  apiKey?: string;
  sender?: string;
}

@Injectable()
export class WhatsappGatewayService implements OnModuleInit, OnModuleDestroy {
  private readonly manualReminderTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private retrySweepRunning = false;

  constructor(
    private readonly settingsService: SettingsService,
    @Optional() private readonly authService?: AuthService,
  ) {}

  onModuleInit() {
    if (process.env.VITEST) return;
    const startupTimer = setTimeout(() => {
      this.processRetryQueue().catch((err) => {
        console.warn(`[${this.formatLogTime()}] [wa-gateway] Initial retry sweep failed:`, err);
      });
    }, 5000);
    if (typeof (startupTimer as any).unref === 'function') {
      (startupTimer as any).unref();
    }

    this.retryTimer = setInterval(() => {
      this.processRetryQueue().catch((err) => {
        console.warn(`[${this.formatLogTime()}] [wa-gateway] Periodic retry sweep failed:`, err);
      });
    }, 15 * 1000);
    if (typeof (this.retryTimer as any).unref === 'function') {
      (this.retryTimer as any).unref();
    }
  }

  onModuleDestroy() {
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private formatLogTime(date = new Date()): string {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: process.env.TZ?.trim() || 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} WIB`;
  }

  normalizeBaseUrl(raw?: string | null): string {
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) return DEFAULT_WA_GATEWAY_BASE_URL;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return `https://${trimmed}`;
  }

  normalizePhone(raw: string): string {
    return normalizePhoneTo62(raw);
  }

  async getConfig(): Promise<WaGatewayConfig> {
    const s = typeof this.settingsService?.getMany === 'function'
      ? await this.settingsService.getMany([
        'wa_gateway_enabled',
        'wa_gateway_base_url',
        'wa_gateway_api_key',
        'wa_gateway_sender',
        'wa_gateway_admin_numbers',
        'wa_gateway_footer',
      ])
      : {};

    return {
      enabled: s.wa_gateway_enabled === 'true',
      baseUrl: this.normalizeBaseUrl(s.wa_gateway_base_url),
      apiKey: String(s.wa_gateway_api_key || '').trim(),
      sender: this.normalizePhone(s.wa_gateway_sender || ''),
      adminNumbers: this.normalizePhone(s.wa_gateway_admin_numbers || ''),
      footer: String(s.wa_gateway_footer || '').trim(),
    };
  }

  private async resolveAuth(overrides?: WaGatewayOverrides) {
    const cfg = await this.getConfig();
    return {
      enabled: cfg.enabled,
      baseUrl: overrides?.baseUrl ? this.normalizeBaseUrl(overrides.baseUrl) : cfg.baseUrl,
      apiKey: overrides?.apiKey ? String(overrides.apiKey).trim() : cfg.apiKey,
      sender: overrides?.sender ? this.normalizePhone(overrides.sender) : cfg.sender,
      footer: cfg.footer,
    };
  }

  private async requestJson(
    url: string,
    init: { method: 'GET' | 'POST'; body?: Record<string, unknown> },
  ): Promise<{ ok: boolean; status: number; data: any; error?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    try {
      const res = await fetch(url, {
        method: init.method,
        headers: init.method === 'POST'
          ? { 'Content-Type': 'application/json', Accept: 'application/json' }
          : { Accept: 'application/json' },
        body: init.method === 'POST' ? JSON.stringify(init.body || {}) : undefined,
        signal: controller.signal,
      });

      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }

      return { ok: res.ok, status: res.status, data };
    } catch (err: any) {
      const msg = err?.name === 'AbortError'
        ? 'Koneksi ke server WA Gateway timeout (12 detik).'
        : (err?.message || 'Gagal menghubungi server WA Gateway.');
      return { ok: false, status: 0, data: null, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  private isDeviceConnectedRecord(dev: any): boolean {
    if (!dev || typeof dev !== 'object') return false;
    if (dev.connected === true || dev.isConnected === true) return true;
    const rawState = String(dev.status ?? dev.state ?? dev.connection_status ?? '').trim().toLowerCase();
    return ['connected', 'open', 'authenticated', 'ready', 'online', '1', 'true'].includes(rawState);
  }

  async getDeviceInfo(overrides?: WaGatewayOverrides) {
    const auth = await this.resolveAuth(overrides);
    if (!auth.apiKey || !auth.sender) {
      return {
        ok: false,
        configured: false,
        connected: false,
        statusText: 'Belum Dikonfigurasi',
        device: null,
        message: 'Isi API Key dan Nomor Device Pengirim (Sender) lalu klik Simpan terlebih dahulu.',
      };
    }

    const res = await this.requestJson(`${auth.baseUrl}/info-devices`, {
      method: 'POST',
      body: {
        api_key: auth.apiKey,
        number: auth.sender,
      },
    });

    if (res.error) {
      return {
        ok: false,
        configured: true,
        connected: false,
        statusText: 'Koneksi Gagal',
        device: null,
        message: res.error,
      };
    }

    const data = res.data || {};
    if (data.status === false) {
      return {
        ok: false,
        configured: true,
        connected: false,
        statusText: 'Belum Terhubung',
        device: null,
        message: String(data.msg || data.message || 'Gagal memeriksa status device.'),
      };
    }

    const infoList: any[] = Array.isArray(data.info)
      ? data.info
      : (data.info && typeof data.info === 'object' ? [data.info] : []);

    const matched = infoList.find((d) => {
      const candidate = this.normalizePhone(String(d?.body || d?.number || d?.device || d?.phone || ''));
      return candidate && candidate === auth.sender;
    }) || infoList[0] || null;

    const connected = this.isDeviceConnectedRecord(matched);
    const rawStatus = matched ? String(matched.status ?? matched.state ?? (connected ? 'Connected' : 'Disconnected')) : 'Tidak ditemukan';

    return {
      ok: true,
      configured: true,
      connected,
      statusText: connected ? 'Terhubung' : 'Belum Terhubung',
      device: matched,
      message: connected
        ? `Device ${auth.sender} aktif dan terhubung (${rawStatus}).`
        : (matched
          ? `Device ${auth.sender} belum terhubung (${rawStatus}). Klik Generate QR untuk scan.`
          : `Device ${auth.sender} belum terdaftar/terhubung. Klik Generate QR untuk membuat & scan.`),
    };
  }

  async generateQr(overrides?: WaGatewayOverrides & { force?: boolean }) {
    const auth = await this.resolveAuth(overrides);
    if (!auth.apiKey || !auth.sender) {
      return {
        ok: false,
        alreadyConnected: false,
        qrcode: null,
        message: 'Isi API Key dan Nomor Device Pengirim (Sender) lalu klik Simpan terlebih dahulu.',
      };
    }

    const params = new URLSearchParams({
      api_key: auth.apiKey,
      device: auth.sender,
      force: overrides?.force === false ? '0' : '1',
    });

    const res = await this.requestJson(`${auth.baseUrl}/generate-qr?${params.toString()}`, {
      method: 'GET',
    });

    if (res.error) {
      return {
        ok: false,
        alreadyConnected: false,
        qrcode: null,
        message: res.error,
      };
    }

    const data = res.data || {};
    const msg = String(data.msg || data.message || '');
    const alreadyConnected = /already\s+connected/i.test(msg);
    const qrRaw = typeof data.qrcode === 'string' && data.qrcode.trim() ? data.qrcode.trim() : null;

    if (alreadyConnected) {
      return {
        ok: true,
        alreadyConnected: true,
        qrcode: null,
        message: msg || 'Device already connected!',
      };
    }

    if (qrRaw) {
      const qrcode = qrRaw.startsWith('data:image') ? qrRaw : `data:image/png;base64,${qrRaw}`;
      return {
        ok: true,
        alreadyConnected: false,
        qrcode,
        message: msg || 'Scan QR Code menggunakan WhatsApp di HP Anda.',
      };
    }

    return {
      ok: Boolean(data.status),
      alreadyConnected: false,
      qrcode: null,
      message: msg || 'QR Code belum tersedia. Coba beberapa detik lagi.',
    };
  }

  async logoutDevice(overrides?: WaGatewayOverrides) {
    const auth = await this.resolveAuth(overrides);
    if (!auth.apiKey || !auth.sender) {
      return {
        ok: false,
        message: 'API Key dan Nomor Device Pengirim belum dikonfigurasi.',
      };
    }

    const res = await this.requestJson(`${auth.baseUrl}/logout-device`, {
      method: 'POST',
      body: {
        api_key: auth.apiKey,
        sender: auth.sender,
      },
    });

    if (res.error) {
      return { ok: false, message: res.error };
    }

    const data = res.data || {};
    return {
      ok: Boolean(data.status ?? res.ok),
      message: String(data.msg || data.message || (res.ok ? 'Device berhasil diputuskan.' : 'Gagal memutuskan device.')),
    };
  }

  private isPermanentSendFailure(status: number, msg: string): boolean {
    if (status === 401 || status === 403 || status === 404) return true;
    return /not\s+registered|invalid\s+number|nomor\s+tidak\s+terdaftar|invalid\s+api\s*key|unauthorized/i.test(msg || '');
  }

  private async loadRetryQueue(): Promise<WaRetryQueueItem[]> {
    if (typeof this.settingsService?.get !== 'function') return [];
    try {
      const raw = await this.settingsService.get(WA_RETRY_QUEUE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((x) => x && typeof x.to === 'string' && typeof x.message === 'string')
        : [];
    } catch {
      return [];
    }
  }

  private async saveRetryQueue(items: WaRetryQueueItem[]): Promise<void> {
    if (typeof this.settingsService?.set !== 'function') return;
    await this.settingsService.set(WA_RETRY_QUEUE_KEY, JSON.stringify(items.slice(-WA_RETRY_MAX_ITEMS)));
  }

  private async enqueueRetry(to: string, message: string, footer: string | undefined, lastError: string): Promise<boolean> {
    if (typeof this.settingsService?.set !== 'function') return false;
    try {
      const now = Date.now();
      const queue = await this.loadRetryQueue();
      const dup = queue.find((item) => item.to === to && item.message === message && now - item.createdAt < 10 * 60 * 1000);
      if (dup) return true;

      queue.push({
        id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
        to,
        message,
        footer,
        attempts: 0,
        maxAttempts: WA_RETRY_DELAYS_SEC.length,
        nextRetryAt: now + WA_RETRY_DELAYS_SEC[0] * 1000,
        createdAt: now,
        lastError: String(lastError || '').slice(0, 200),
      });
      await this.saveRetryQueue(queue);
      console.log(`[${this.formatLogTime()}] [wa-gateway] Queued failed WA message for retry to=${to} (pending=${Math.min(queue.length, WA_RETRY_MAX_ITEMS)})`);
      return true;
    } catch (err) {
      console.warn(`[${this.formatLogTime()}] [wa-gateway] Failed to enqueue retry:`, err);
      return false;
    }
  }

  async getRetryQueueStats(): Promise<{ pendingCount: number; items: WaRetryQueueItem[] }> {
    const items = await this.loadRetryQueue();
    return { pendingCount: items.length, items };
  }

  async processRetryQueue(): Promise<{ processed: number; delivered: number; requeued: number; dropped: number; pending: number }> {
    if (this.retrySweepRunning) {
      return { processed: 0, delivered: 0, requeued: 0, dropped: 0, pending: 0 };
    }
    this.retrySweepRunning = true;
    try {
      const queue = await this.loadRetryQueue();
      if (queue.length === 0) {
        return { processed: 0, delivered: 0, requeued: 0, dropped: 0, pending: 0 };
      }

      const cfg = await this.getConfig();
      if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
        return { processed: 0, delivered: 0, requeued: 0, dropped: 0, pending: queue.length };
      }

      const now = Date.now();
      const remaining: WaRetryQueueItem[] = [];
      let processed = 0;
      let delivered = 0;
      let requeued = 0;
      let dropped = 0;

      for (const item of queue) {
        if (item.nextRetryAt > now) {
          remaining.push(item);
          continue;
        }
        processed++;
        const res = await this.sendMessage(item.to, item.message, {
          footer: item.footer,
          skipRetry: true,
        });
        if (res.ok) {
          delivered++;
          console.log(`[${this.formatLogTime()}] [wa-gateway] retry DELIVERED to=${item.to} attempt=${item.attempts + 1}`);
        } else {
          const nextAttempts = item.attempts + 1;
          const permanent = Boolean((res as any).permanent);
          if (permanent || nextAttempts >= item.maxAttempts) {
            dropped++;
            console.warn(`[${this.formatLogTime()}] [wa-gateway] retry DROPPED to=${item.to} attempts=${nextAttempts}: ${res.message}`);
          } else {
            const delaySec = WA_RETRY_DELAYS_SEC[Math.min(nextAttempts, WA_RETRY_DELAYS_SEC.length - 1)];
            remaining.push({
              ...item,
              attempts: nextAttempts,
              nextRetryAt: Date.now() + delaySec * 1000,
              lastError: String(res.message || '').slice(0, 200),
            });
            requeued++;
            console.warn(`[${this.formatLogTime()}] [wa-gateway] retry REQUEUED to=${item.to} attempt=${nextAttempts}/${item.maxAttempts} nextIn=${delaySec}s: ${res.message}`);
          }
        }
      }

      if (processed > 0) {
        await this.saveRetryQueue(remaining);
      }

      return { processed, delivered, requeued, dropped, pending: remaining.length };
    } finally {
      this.retrySweepRunning = false;
    }
  }

  async sendMessage(
    to: string,
    message: string,
    opts?: { footer?: string; overrides?: WaGatewayOverrides; skipRetry?: boolean },
  ): Promise<{ ok: boolean; message: string; raw: any; queuedForRetry?: boolean; permanent?: boolean }> {
    const auth = await this.resolveAuth(opts?.overrides);
    const number = this.normalizePhone(to);
    if (!auth.apiKey || !auth.sender) {
      return { ok: false, queuedForRetry: false, permanent: true, message: 'API Key dan Nomor Device Pengirim belum dikonfigurasi.', raw: null };
    }
    if (!number || !String(message || '').trim()) {
      return { ok: false, queuedForRetry: false, permanent: true, message: 'Nomor tujuan dan isi pesan wajib diisi.', raw: null };
    }

    const payload: Record<string, unknown> = {
      api_key: auth.apiKey,
      sender: auth.sender,
      number,
      message: String(message),
    };
    const footer = opts?.footer !== undefined ? opts.footer : auth.footer;
    if (footer) {
      payload.footer = footer;
    }

    const res = await this.requestJson(`${auth.baseUrl}/send-message`, {
      method: 'POST',
      body: payload,
    });

    if (res.error) {
      console.warn(`[${this.formatLogTime()}] [wa-gateway] sendMessage error from=${auth.sender} to=${number}: ${res.error}`);
      let queuedForRetry = false;
      if (!opts?.skipRetry && !opts?.overrides) {
        queuedForRetry = await this.enqueueRetry(number, String(message), footer, res.error);
      }
      return { ok: false, queuedForRetry, permanent: false, message: res.error, raw: null };
    }

    const data = res.data || {};
    const ok = Boolean(
      res.ok &&
      data.status !== false &&
      data.status !== 'false' &&
      data.success !== false &&
      !data.error,
    );
    const msg = String(data.msg || data.message || (ok ? 'Pesan berhasil dikirim!' : 'Gagal mengirim pesan.'));
    if (ok) {
      console.log(`[${this.formatLogTime()}] [wa-gateway] sendMessage OK from=${auth.sender} to=${number}: ${msg}`);
      return {
        ok: true,
        queuedForRetry: false,
        permanent: false,
        message: msg,
        raw: data,
      };
    }

    let rawSnippet = '';
    try {
      const sanitized = { ...data };
      delete sanitized.api_key;
      rawSnippet = JSON.stringify(sanitized).slice(0, 300);
    } catch {
      rawSnippet = String(data).slice(0, 300);
    }
    console.warn(`[${this.formatLogTime()}] [wa-gateway] sendMessage FAILED from=${auth.sender} to=${number} status=${res.status}: ${msg} raw=${rawSnippet}`);

    const permanent = this.isPermanentSendFailure(res.status, msg);
    let queuedForRetry = false;
    if (!permanent && !opts?.skipRetry && !opts?.overrides) {
      queuedForRetry = await this.enqueueRetry(number, String(message), footer, msg);
    }
    return {
      ok: false,
      queuedForRetry,
      permanent,
      message: msg,
      raw: data,
    };
  }

  async checkNumber(number: string, overrides?: WaGatewayOverrides) {
    const auth = await this.resolveAuth(overrides);
    const normalized = this.normalizePhone(number);
    if (!auth.apiKey || !auth.sender || !normalized) {
      return { ok: false, registered: false, message: 'Parameter check-number tidak lengkap.' };
    }

    const res = await this.requestJson(`${auth.baseUrl}/check-number`, {
      method: 'POST',
      body: {
        api_key: auth.apiKey,
        sender: auth.sender,
        number: normalized,
      },
    });

    if (res.error) {
      return { ok: false, registered: false, message: res.error };
    }

    const data = res.data || {};
    return {
      ok: Boolean(data.status),
      registered: data.msg === true || data.msg === 'true',
      message: String(data.msg ?? ''),
    };
  }

  private formatRp(amount: number): string {
    return 'Rp ' + new Intl.NumberFormat('id-ID').format(Math.round(amount || 0));
  }

  private async getCustomTemplate(key: string): Promise<string | null> {
    try {
      const raw = typeof this.settingsService?.get === 'function'
        ? await this.settingsService.get(key)
        : null;
      const trimmed = String(raw || '').trim();
      return trimmed ? trimmed : null;
    } catch {
      return null;
    }
  }

  private formatOrderItems(items: any[]): string {
    if (!Array.isArray(items) || items.length === 0) return '-';
    return items
      .map((item) => {
        const qty = Number(item?.qty || 1);
        const price = Number(item?.price || 0);
        const variant = item?.variant ? ` (${item.variant})` : '';
        return `- ${item?.name || 'Produk'}${variant} x${qty} = ${this.formatRp(price * qty)}`;
      })
      .join('\n');
  }

  private async sendToAdmins(message: string): Promise<void> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) return;

    let adminList = (cfg.adminNumbers || '')
      .split('|')
      .map((n) => this.normalizePhone(n.trim()))
      .filter(Boolean);

    if (adminList.length === 0) {
      const s = typeof this.settingsService?.getMany === 'function'
        ? await this.settingsService.getMany(['whatsapp_number', 'store_phone'])
        : {};
      const fallback = this.normalizePhone(String((s as any).whatsapp_number || (s as any).store_phone || ''));
      if (fallback) adminList = [fallback];
    }

    for (const adminNum of adminList) {
      try {
        await this.sendMessage(adminNum, message);
      } catch (err) {
        console.warn('[wa-gateway] Failed to notify admin:', adminNum, err);
      }
    }
  }

  private buildOrderDeliveryMeta(order: any): {
    courierLabel: string;
    shippingAddress: string;
    mapsUrl: string;
  } {
    const addr = (order?.shippingAddress || {}) as Record<string, any>;
    const isPickup = order?.courier === 'pickup';
    const courierLabel = isPickup
      ? (order?.courierService || 'Ambil di Toko / Outlet')
      : (order?.courierService
        ? `${order.courier || 'Kurir'} (${order.courierService})`
        : (order?.courier || '-'));

    const shippingAddress = [
      addr.addressLine || addr.address,
      addr.city,
      addr.province,
      addr.postalCode,
    ]
      .map((v) => String(v || '').trim())
      .filter(Boolean)
      .join(', ') || '-';

    let mapsUrl = '-';
    if (addr.latitude && addr.longitude) {
      mapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(`${addr.latitude},${addr.longitude}`)}`;
    } else if (!isPickup && shippingAddress !== '-') {
      mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(shippingAddress)}`;
    }

    return { courierLabel, shippingAddress, mapsUrl };
  }

  private async resolveCustomerContact(order: any): Promise<{ phone: string; name: string }> {
    const addr = (order?.shippingAddress || {}) as Record<string, any>;
    let user: any = null;

    if (order?.customerId && typeof this.authService?.getUserById === 'function') {
      try {
        user = await this.authService.getUserById(String(order.customerId));
      } catch {
        user = null;
      }
    }

    const dbPhone = user?.phone ? this.normalizePhone(String(user.phone)) : '';
    const addrPhone = addr.phone ? this.normalizePhone(String(addr.phone)) : '';
    const phone = dbPhone || addrPhone;

    const name = String(addr.recipientName || addr.name || user?.name || 'Pelanggan').trim() || 'Pelanggan';
    return { phone, name };
  }

  private buildOrderInvoicePdfUrl(order: any, baseUrl?: string): string {
    if (!order?.id) return '';
    const resolved = baseUrl ? baseUrl.replace(/\/+$/, '') : resolveBaseUrl();
    return `${resolved}/invoice/order/${order.id}`;
  }

  private buildDpSummaryLines(record: any): string[] {
    const dpAmt = Math.max(0, Number(record?.dpAmount || 0));
    const hasDp = dpAmt > 0 && (record?.isDp === undefined ? true : Boolean(record.isDp));
    if (!hasDp) return [];
    const totalAmt = Math.max(0, Number(record?.total || 0));
    const shipCost = Math.max(0, Number(record?.shippingCost || 0));
    const hasCourier = Boolean(record?.courier && record.courier !== 'pickup');
    const productTotal = Math.max(0, totalAmt - shipCost);
    const isSettled = Boolean(record?.dpSettled);
    const lines = [`Total Harga: ${this.formatRp(productTotal)}`];
    if (hasCourier || shipCost > 0) {
      lines.push(`Ongkir (Terpisah): ${shipCost > 0 ? this.formatRp(shipCost) : 'Gratis'}`);
    }
    if (isSettled) {
      const settlementAmt = Math.max(0, productTotal - dpAmt);
      lines.push(`DP Awal: ${this.formatRp(dpAmt)}`);
      lines.push(`Pelunasan: ${this.formatRp(settlementAmt)}`);
      lines.push('Status Pembayaran: *LUNAS*');
    } else {
      const remainAmt = Math.max(0, productTotal - dpAmt);
      lines.push(`DP (Dibayar): *${this.formatRp(dpAmt)}*`);
      lines.push(`Sisa / Kurang: *${this.formatRp(remainAmt)}*`);
    }
    return lines;
  }

  private buildShippingAndTaxLines(order: any): string[] {
    const fulfillment = order?.courier === 'pickup'
      ? 'Ambil di Toko / Outlet'
      : (order?.courierService ? `${order.courier || 'Kurir'} (${order.courierService})` : (order?.courier || 'Pengiriman'));
    const shippingCost = Math.max(0, Number(order?.shippingCost || 0));
    const taxTotal = Math.max(0, Number(order?.taxTotal || 0));
    const lines = [`Pengiriman: ${fulfillment}`];
    if (order?.courier !== 'pickup' || shippingCost > 0) {
      lines.push(`Ongkir: ${shippingCost > 0 ? this.formatRp(shippingCost) : 'Gratis'}`);
    }
    if (taxTotal > 0) {
      lines.push(`Pajak: ${this.formatRp(taxTotal)}`);
    }
    return lines;
  }

  private buildOrderInvoiceSummaryLines(order: any, totalLabel = 'Total'): string[] {
    const items = Array.isArray(order?.items) ? order.items : [];
    let totalItemDiscount = 0;
    let originalSubtotal = 0;
    let computedSubtotal = 0;

    for (const item of items) {
      const qty = Math.max(1, Number(item?.qty || item?.quantity || 1));
      const price = Math.max(0, Number(item?.price || 0));
      const origPrice = Math.max(0, Number(item?.originalPrice || 0));
      const lineSub = Number(item?.subtotal != null ? item.subtotal : price * qty);
      computedSubtotal += lineSub;
      if (origPrice > price) {
        totalItemDiscount += (origPrice - price) * qty;
        originalSubtotal += origPrice * qty;
      } else {
        originalSubtotal += lineSub;
      }
    }

    const subtotal = order?.subtotal != null ? Math.max(0, Number(order.subtotal)) : computedSubtotal;
    const taxTotal = Math.max(0, Number(order?.taxTotal || 0));
    const shippingCost = Math.max(0, Number(order?.shippingCost || 0));
    const discountAmount = Math.max(0, Number(order?.discountAmount || 0));
    const total = Math.max(0, Number(order?.total || 0));
    const hasCourier = Boolean(order?.courier && order.courier !== 'pickup');
    const dpAmt = Math.max(0, Number(order?.dpAmount || 0));
    const isDp = dpAmt > 0 && (order?.isDp === undefined ? true : Boolean(order.isDp));
    const productNetTotal = Math.max(0, total - shippingCost);
    const fulfillment = order?.courier === 'pickup'
      ? 'Ambil di Toko / Outlet'
      : (order?.courierService ? `${order.courier || 'Kurir'} (${order.courierService})` : (order?.courier || 'Pengiriman'));

    const lines: string[] = [`Pengiriman: ${fulfillment}`];
    if (totalItemDiscount > 0) {
      lines.push(`Harga Normal: ${this.formatRp(originalSubtotal)}`);
      lines.push(`Diskon / Flash Sale: -${this.formatRp(totalItemDiscount)}`);
    }
    if (discountAmount > 0) {
      lines.push(`Diskon Tambahan: -${this.formatRp(discountAmount)}`);
    }
    if (taxTotal > 0) {
      lines.push(`Pajak: ${this.formatRp(taxTotal)}`);
    }
    if (totalItemDiscount > 0 || discountAmount > 0 || taxTotal > 0 || hasCourier || shippingCost > 0 || isDp) {
      lines.push(`Total Harga: ${this.formatRp(productNetTotal || subtotal)}`);
    }
    if (hasCourier || shippingCost > 0) {
      const shipPrefix = isDp ? 'Ongkir (Terpisah)' : 'Ongkir';
      lines.push(`${shipPrefix}: ${shippingCost > 0 ? this.formatRp(shippingCost) : 'Gratis'}`);
    }
    lines.push(`*${totalLabel}: ${this.formatRp(total)}*`);
    if (isDp) {
      const remainAmt = Math.max(0, productNetTotal - dpAmt);
      lines.push(`DP (Dibayar): *${this.formatRp(dpAmt)}*`);
      lines.push(`Sisa / Kurang: *${this.formatRp(remainAmt)}*`);
    }
    return lines;
  }

  private computeOrderDiscountTotal(order: any): number {
    const items = Array.isArray(order?.items) ? order.items : [];
    let itemDiscount = 0;
    for (const item of items) {
      const qty = Math.max(1, Number(item?.qty || item?.quantity || 1));
      const price = Math.max(0, Number(item?.price || 0));
      const origPrice = Math.max(0, Number(item?.originalPrice || 0));
      if (origPrice > price) {
        itemDiscount += (origPrice - price) * qty;
      }
    }
    const extraDiscount = Math.max(0, Number(order?.discountAmount || 0));
    return itemDiscount + extraDiscount;
  }

  private buildServiceFeeSummaryLines(service: any): string[] {
    const servicePrice = Math.max(0, Number(service?.servicePrice || 0));
    const transportFee = Math.max(0, Number(service?.transportFee || 0));
    const items = Array.isArray(service?.items) ? service.items : [];
    const sparepartTotal = items.reduce((sum: number, item: any) => {
      const qty = Math.max(1, Number(item?.qty || 1));
      const price = Math.max(0, Number(item?.price || 0));
      return sum + Number(item?.subtotal != null ? item.subtotal : price * qty);
    }, 0);
    const discountAmount = Math.max(0, Number(service?.discountAmount || 0));
    const total = Math.max(0, Number(service?.total || 0));

    const lines: string[] = [`Biaya Jasa Service: ${this.formatRp(servicePrice)}`];
    if (transportFee > 0) lines.push(`Biaya Transportasi: ${this.formatRp(transportFee)}`);
    if (sparepartTotal > 0) lines.push(`Sparepart / Produk: ${this.formatRp(sparepartTotal)}`);
    if (discountAmount > 0) lines.push(`Diskon: -${this.formatRp(discountAmount)}`);
    lines.push(`*Total Biaya: ${this.formatRp(total)}*`);
    return lines;
  }

  async notifyInStoreOrder(
    order: any,
    opts?: { storeName?: string; baseUrl?: string },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    const addr = (order?.shippingAddress || {}) as Record<string, any>;
    const customerPhone = this.normalizePhone(String(addr.phone || ''));
    if (!customerPhone) {
      return { ok: false, skipped: true, message: 'Nomor HP pelanggan kosong.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const customerName = String(addr.recipientName || 'Pelanggan').trim() || 'Pelanggan';
    const orderNumber = String(order?.orderNumber || '').trim();
    const paymentLabel = String(addr.paymentLabel || 'Tunai').trim() || 'Tunai';
    const resolvedBase = opts?.baseUrl ? opts.baseUrl.replace(/\/+$/, '') : resolveBaseUrl();
    const invoiceUrl = order?.id ? `${resolvedBase}/invoice/order/${order.id}` : '';

    const items = Array.isArray(order?.items) ? order.items : [];
    const itemsList = items
      .map((item: any) => {
        const qty = Math.max(1, Number(item?.qty || 1));
        const price = Math.max(0, Number(item?.price || 0));
        const sub = Number(item?.subtotal != null ? item.subtotal : price * qty);
        return `- ${item?.name || 'Produk'} x${qty} = ${this.formatRp(sub)}`;
      })
      .join('\n');

    const dpLines: string[] = [];
    if (order?.isDp && Number(order?.dpAmount || 0) > 0) {
      dpLines.push(`DP Dibayar: ${this.formatRp(Number(order.dpAmount || 0))}`);
      dpLines.push(`Sisa Pembayaran: ${this.formatRp(Number(order.remainingAmount || 0))}`);
    }

    const customTpl = await this.getCustomTemplate('wa_tpl_order_instore_completed');
    if (customTpl) {
      const msg = renderWaTemplateString(customTpl, {
        customer_name: customerName,
        store_name: storeName,
        order_number: orderNumber,
        items_list: itemsList || '-',
        payment_method: paymentLabel,
        total: this.formatRp(Number(order?.total || 0)),
        dp_summary: dpLines.join('\n'),
        invoice_url: invoiceUrl,
      });
      const res = await this.sendMessage(customerPhone, msg);
      return { ok: res.ok, message: res.message };
    }

    const lines: string[] = [
      `Halo *${customerName}*,`,
      '',
      `Terima kasih telah berbelanja langsung di *${storeName}*!`,
      `No. Nota: *#${orderNumber}*`,
      `Metode Pembayaran: ${paymentLabel}`,
      '',
      'Rincian Barang:',
      itemsList || '-',
      '',
      `*Total: ${this.formatRp(Number(order?.total || 0))}*`,
    ];
    if (dpLines.length > 0) lines.push(...dpLines);
    if (invoiceUrl) {
      lines.push('');
      lines.push(`Link Invoice: ${invoiceUrl}`);
    }

    const res = await this.sendMessage(customerPhone, lines.join('\n'));
    return { ok: res.ok, message: res.message };
  }

  async notifyOrderCreated(
    order: any,
    opts?: { storeName?: string; baseUrl?: string; paymentUrl?: string | null },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const { phone: customerPhone, name: customerName } = await this.resolveCustomerContact(order);
    const paymentMethod = String(order?.paymentMethod || '');
    const orderShippingCost = Math.max(0, Number(order?.shippingCost || 0));
    const orderDiscountTotal = this.computeOrderDiscountTotal(order);

    // Notifikasi opsional ke admin toko
    if (cfg.adminNumbers) {
      const methodLabel = paymentMethod === 'xendit'
        ? 'Xendit Online'
        : (paymentMethod === 'manual_transfer' ? 'Transfer Manual' : 'Tunai / Outlet');
      const shippingCost = orderShippingCost;
      const adminDpSummary = order?.isDp && Number(order?.dpAmount || 0) > 0
        ? `Skema DP: *${this.formatRp(Number(order.dpAmount))}* (Sisa: ${this.formatRp(Number(order.remainingAmount || 0))})`
        : '';
      const { courierLabel, shippingAddress, mapsUrl } = this.buildOrderDeliveryMeta(order);
      const customAdminTpl = await this.getCustomTemplate('wa_tpl_admin_new_order');
      const adminMsg = customAdminTpl
        ? renderWaTemplateString(customAdminTpl, {
            store_name: storeName,
            order_number: order?.orderNumber || '',
            customer_name: customerName,
            customer_phone: customerPhone || '-',
            payment_method: methodLabel,
            courier: courierLabel,
            shipping_address: shippingAddress,
            maps_url: mapsUrl,
            shipping_cost: shippingCost > 0 ? this.formatRp(shippingCost) : 'Gratis',
            discount_total: orderDiscountTotal > 0 ? this.formatRp(orderDiscountTotal) : 'Rp 0',
            total: this.formatRp(Number(order?.total || 0)),
            dp_summary: adminDpSummary,
          })
        : [
            `*[${storeName}] Pesanan Baru Masuk*`,
            `No. Order: *#${order?.orderNumber || ''}*`,
            `Pelanggan: ${customerName}${customerPhone ? ` (${customerPhone})` : ''}`,
            `Pembayaran: ${methodLabel}`,
            `Kurir: ${courierLabel}`,
            `Alamat Kirim: ${shippingAddress}`,
            ...(mapsUrl !== '-' ? [`Lokasi Maps: ${mapsUrl}`] : []),
            ...(shippingCost > 0 ? [`Ongkir: ${this.formatRp(shippingCost)}`] : []),
            `Total: *${this.formatRp(Number(order?.total || 0))}*`,
            ...(adminDpSummary ? [adminDpSummary] : []),
          ].join('\n');
      await this.sendToAdmins(adminMsg);
    }

    // Transfer bank manual menggunakan jeda 5 menit bila belum ada konfirmasi
    if (paymentMethod === 'manual_transfer') {
      return { ok: true, skipped: true, message: 'Transfer manual menggunakan pengingat jeda 5 menit.' };
    }

    if (!customerPhone) {
      return { ok: false, skipped: true, message: 'Nomor HP pelanggan kosong.' };
    }

    if (paymentMethod === 'xendit') {
      const payLink = opts?.paymentUrl || order?.paymentUrl || '';
      const isXenditDp = Boolean(order?.isDp && Number(order?.dpAmount || 0) > 0);
      const summaryLines = this.buildOrderInvoiceSummaryLines(order, isXenditDp ? 'Total Tagihan' : 'Total Tagihan Online');
      const customXenditTpl = await this.getCustomTemplate('wa_tpl_order_created_xendit');
      if (customXenditTpl) {
        const msg = renderWaTemplateString(customXenditTpl, {
          customer_name: customerName,
          store_name: storeName,
          order_number: order?.orderNumber || '',
          items: this.formatOrderItems(order?.items || []),
          summary: summaryLines.join('\n'),
          shipping_cost: orderShippingCost > 0 ? this.formatRp(orderShippingCost) : 'Gratis',
          discount_total: orderDiscountTotal > 0 ? this.formatRp(orderDiscountTotal) : 'Rp 0',
          total: this.formatRp(Number(order?.total || 0)),
          payment_link: payLink,
        });
        const res = await this.sendMessage(customerPhone, msg);
        return { ok: res.ok, message: res.message };
      }
      const lines = [
        `Halo *${customerName}*, terima kasih telah memesan di *${storeName}*!`,
        '',
        isXenditDp
          ? `Pesanan Anda *#${order?.orderNumber || ''}* sedang menunggu pembayaran DP online.`
          : `Pesanan Anda *#${order?.orderNumber || ''}* sedang menunggu pembayaran online.`,
        '',
        '*Rincian Pesanan:*',
        this.formatOrderItems(order?.items || []),
        '',
        ...summaryLines,
      ];
      if (payLink) {
        lines.push('');
        lines.push(
          isXenditDp
            ? `Silakan selesaikan pembayaran DP melalui tautan berikut:\n${payLink}`
            : `Silakan selesaikan pembayaran melalui tautan berikut:\n${payLink}`,
        );
      }
      const res = await this.sendMessage(customerPhone, lines.join('\n'));
      return { ok: res.ok, message: res.message };
    }

    // Tunai (Bayar di Outlet / Kurir Toko) -> langsung kirim link invoice
    const invoicePdfUrl = this.buildOrderInvoicePdfUrl(order, opts?.baseUrl);
    const cashSummaryLines = this.buildOrderInvoiceSummaryLines(order, 'Total Bayar Tunai');
    const customCashTpl = await this.getCustomTemplate('wa_tpl_order_created_cash');
    if (customCashTpl) {
      const msg = renderWaTemplateString(customCashTpl, {
        customer_name: customerName,
        store_name: storeName,
        order_number: order?.orderNumber || '',
        items: this.formatOrderItems(order?.items || []),
        summary: cashSummaryLines.join('\n'),
        shipping_cost: orderShippingCost > 0 ? this.formatRp(orderShippingCost) : 'Gratis',
        discount_total: orderDiscountTotal > 0 ? this.formatRp(orderDiscountTotal) : 'Rp 0',
        total: this.formatRp(Number(order?.total || 0)),
        invoice_url: invoicePdfUrl,
      });
      const res = await this.sendMessage(customerPhone, msg);
      return { ok: res.ok, message: res.message };
    }
    const lines: string[] = [
      `Halo *${customerName}*, terima kasih telah berbelanja di *${storeName}*!`,
      '',
      `Pesanan tunai Anda *#${order?.orderNumber || ''}* berhasil dibuat.`,
      '',
      '*Rincian Pesanan:*',
      this.formatOrderItems(order?.items || []),
      '',
      ...cashSummaryLines,
    ];

    if (invoicePdfUrl) {
      lines.push('');
      lines.push(`Link Invoice: ${invoicePdfUrl}`);
    }

    const res = await this.sendMessage(customerPhone, lines.join('\n'));
    return { ok: res.ok, message: res.message };
  }

  cancelManualTransferReminder(orderId: string): void {
    const existing = this.manualReminderTimers.get(orderId);
    if (existing) {
      clearTimeout(existing);
      this.manualReminderTimers.delete(orderId);
    }
  }

  scheduleManualTransferReminder(
    orderId: string,
    getLatestOrder: () => Promise<any>,
    opts?: {
      storeName?: string;
      baseUrl?: string;
      bankAccounts?: Array<{ bankName: string; accountNumber: string; accountHolder: string }>;
      delayMs?: number;
    },
  ): void {
    if (!orderId) return;
    this.cancelManualTransferReminder(orderId);

    const delayMs = typeof opts?.delayMs === 'number' ? opts.delayMs : 5 * 60 * 1000;
    const timer = setTimeout(async () => {
      this.manualReminderTimers.delete(orderId);
      try {
        const latest = await getLatestOrder();
        if (!latest || latest.status !== 'pending') {
          return;
        }

        const cfg = await this.getConfig();
        if (!cfg.enabled || !cfg.apiKey || !cfg.sender) return;

        const { phone: customerPhone, name: customerName } = await this.resolveCustomerContact(latest);
        if (!customerPhone) return;

        const storeName = opts?.storeName || 'RuangUsaha';
        const isManualDp = Boolean(latest?.isDp && Number(latest?.dpAmount || 0) > 0);
        const manualSummary = this.buildOrderInvoiceSummaryLines(latest, isManualDp ? 'Total Tagihan' : 'Total Transfer');
        const banks = opts?.bankAccounts || [];
        const confirmUrl = opts?.baseUrl ? `${opts.baseUrl.replace(/\/+$/, '')}/payment/confirm/${latest.id}` : '';
        const customReminderTpl = await this.getCustomTemplate('wa_tpl_order_manual_reminder');
        if (customReminderTpl) {
          const latestShipCost = Math.max(0, Number(latest?.shippingCost || 0));
          const latestDiscountTotal = this.computeOrderDiscountTotal(latest);
          const msg = renderWaTemplateString(customReminderTpl, {
            customer_name: customerName,
            store_name: storeName,
            order_number: latest.orderNumber || '',
            summary: manualSummary.join('\n'),
            shipping_cost: latestShipCost > 0 ? this.formatRp(latestShipCost) : 'Gratis',
            discount_total: latestDiscountTotal > 0 ? this.formatRp(latestDiscountTotal) : 'Rp 0',
            total: this.formatRp(Number(latest?.total || 0)),
            bank_accounts: banks.map((b) => `- ${b.bankName}: ${b.accountNumber} (a.n. ${b.accountHolder})`).join('\n') || '-',
            confirm_url: confirmUrl,
          });
          await this.sendMessage(customerPhone, msg);
          return;
        }
        const lines: string[] = [
          `Halo *${customerName}*,`,
          '',
          `Pesanan Anda *#${latest.orderNumber || ''}* di *${storeName}* masih menunggu konfirmasi pembayaran Transfer Bank.`,
          '',
          ...manualSummary,
        ];

        if (banks.length > 0) {
          lines.push('');
          lines.push('*Rekening Tujuan:*');
          for (const b of banks) {
            lines.push(`- ${b.bankName}: ${b.accountNumber} (a.n. ${b.accountHolder})`);
          }
        }

        if (confirmUrl) {
          lines.push('');
          lines.push(`Unggah bukti transfer di sini:\n${confirmUrl}`);
        }

        await this.sendMessage(customerPhone, lines.join('\n'));
      } catch (err) {
        console.warn('[wa-gateway] Manual transfer reminder failed:', err);
      }
    }, delayMs);

    if (typeof (timer as any).unref === 'function') {
      (timer as any).unref();
    }
    this.manualReminderTimers.set(orderId, timer);
  }

  async notifyOrderPaymentConfirmed(
    order: any,
    opts?: { storeName?: string; baseUrl?: string },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    const { phone: customerPhone, name: customerName } = await this.resolveCustomerContact(order);
    if (!customerPhone) {
      return { ok: false, skipped: true, message: 'Nomor HP pelanggan kosong.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const invoicePdfUrl = this.buildOrderInvoicePdfUrl(order, opts?.baseUrl);
    const dpLines = this.buildDpSummaryLines(order);
    const customConfirmedTpl = await this.getCustomTemplate('wa_tpl_order_payment_confirmed');
    if (customConfirmedTpl) {
      const msg = renderWaTemplateString(customConfirmedTpl, {
        customer_name: customerName,
        store_name: storeName,
        order_number: order?.orderNumber || '',
        total: this.formatRp(Number(order?.total || 0)),
        dp_summary: dpLines.join('\n'),
        invoice_url: invoicePdfUrl,
      });
      const res = await this.sendMessage(customerPhone, msg);
      return { ok: res.ok, message: res.message };
    }

    const lines = [
      `Halo *${customerName}*,`,
      '',
      dpLines.length > 0
        ? `Pembayaran DP untuk pesanan *#${order?.orderNumber || ''}* di *${storeName}* telah *diterima*. Pesanan Anda segera kami proses.`
        : `Pembayaran untuk pesanan *#${order?.orderNumber || ''}* di *${storeName}* telah *diterima / lunas* (*${this.formatRp(Number(order?.total || 0))}*). Pesanan Anda segera kami proses.`,
      ...dpLines,
    ];
    if (invoicePdfUrl) {
      lines.push('');
      lines.push(`Link Invoice: ${invoicePdfUrl}`);
    }

    const res = await this.sendMessage(customerPhone, lines.join('\n'));
    return { ok: res.ok, message: res.message };
  }

  async notifyOrderPaymentRejected(
    order: any,
    reason: string,
    opts?: { storeName?: string; baseUrl?: string },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    const { phone: customerPhone, name: customerName } = await this.resolveCustomerContact(order);
    if (!customerPhone) {
      return { ok: false, skipped: true, message: 'Nomor HP pelanggan kosong.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const confirmUrl = opts?.baseUrl && order?.id ? `${opts.baseUrl.replace(/\/+$/, '')}/payment/confirm/${order.id}` : '';
    const customRejectedTpl = await this.getCustomTemplate('wa_tpl_order_payment_rejected');
    if (customRejectedTpl) {
      const msg = renderWaTemplateString(customRejectedTpl, {
        customer_name: customerName,
        store_name: storeName,
        order_number: order?.orderNumber || '',
        reason: reason || 'Bukti transfer tidak valid',
        confirm_url: confirmUrl,
      });
      const res = await this.sendMessage(customerPhone, msg);
      return { ok: res.ok, message: res.message };
    }
    const lines = [
      `Halo *${customerName}*,`,
      '',
      `Mohon maaf, bukti transfer untuk pesanan *#${order?.orderNumber || ''}* di *${storeName}* ditolak.`,
      `Alasan: ${reason || 'Bukti transfer tidak valid'}`,
    ];
    if (opts?.baseUrl && order?.id) {
      lines.push('');
      lines.push(`Silakan unggah ulang bukti transfer di sini:\n${opts.baseUrl.replace(/\/+$/, '')}/payment/confirm/${order.id}`);
    }

    const res = await this.sendMessage(customerPhone, lines.join('\n'));
    return { ok: res.ok, message: res.message };
  }

  async notifyOrderPaymentProofReceived(
    order: any,
    opts?: { storeName?: string; baseUrl?: string },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    const { phone: customerPhone, name: customerName } = await this.resolveCustomerContact(order);
    if (!customerPhone) {
      return { ok: false, skipped: true, message: 'Nomor HP pelanggan kosong.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const invoicePdfUrl = this.buildOrderInvoicePdfUrl(order, opts?.baseUrl);
    const dpLines = this.buildDpSummaryLines(order);
    const customProofTpl = await this.getCustomTemplate('wa_tpl_order_payment_proof_received');
    if (customProofTpl) {
      const msg = renderWaTemplateString(customProofTpl, {
        customer_name: customerName,
        store_name: storeName,
        order_number: order?.orderNumber || '',
        total: this.formatRp(Number(order?.total || 0)),
        dp_summary: dpLines.join('\n'),
        invoice_url: invoicePdfUrl,
      });
      const res = await this.sendMessage(customerPhone, msg);
      return { ok: res.ok, message: res.message };
    }
    const lines = [
      `Halo *${customerName}*,`,
      '',
      `Konfirmasi pembayaran untuk pesanan *#${order?.orderNumber || ''}* di *${storeName}* (${this.formatRp(Number(order?.total || 0))}) telah kami terima.`,
      ...dpLines,
      'Saat ini pembayaran Anda sedang menunggu verifikasi admin. Kami akan mengabari kembali setelah pembayaran dikonfirmasi.',
    ];
    if (invoicePdfUrl) {
      lines.push('');
      lines.push(`Link Invoice: ${invoicePdfUrl}`);
    }

    const res = await this.sendMessage(customerPhone, lines.join('\n'));
    return { ok: res.ok, message: res.message };
  }

  async notifyAdminPaymentProofUploaded(
    order: any,
    proof: { senderBank: string; senderName: string; amount: number },
    opts?: { storeName?: string },
  ): Promise<void> {
    const storeName = opts?.storeName || 'RuangUsaha';
    const customAdminProofTpl = await this.getCustomTemplate('wa_tpl_admin_payment_proof');
    const adminMsg = customAdminProofTpl
      ? renderWaTemplateString(customAdminProofTpl, {
          store_name: storeName,
          order_number: order?.orderNumber || '',
          sender_name: proof.senderName,
          sender_bank: proof.senderBank,
          amount: this.formatRp(proof.amount),
        })
      : [
          `*[${storeName}] Bukti Transfer Diunggah*`,
          `No. Order: *#${order?.orderNumber || ''}*`,
          `Pengirim: ${proof.senderName} (${proof.senderBank})`,
          `Nominal: *${this.formatRp(proof.amount)}*`,
          `Status: Menunggu verifikasi admin.`,
        ].join('\n');
    await this.sendToAdmins(adminMsg);
  }

  async notifyOrderStatusChanged(
    order: any,
    status: string,
    opts?: { storeName?: string; baseUrl?: string },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    if (status === 'waiting_confirmation') {
      return this.notifyOrderPaymentProofReceived(order, opts);
    }
    if (status === 'paid') {
      return this.notifyOrderPaymentConfirmed(order, opts);
    }

    if (!['processing', 'shipped', 'completed', 'cancelled', 'expired'].includes(status)) {
      return { ok: false, skipped: true, message: `Status ${status} tidak memicu notifikasi WA.` };
    }

    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    const { phone: customerPhone, name: customerName } = await this.resolveCustomerContact(order);
    if (!customerPhone) {
      return { ok: false, skipped: true, message: 'Nomor HP pelanggan kosong.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const orderNumber = order?.orderNumber || '';

    const lines: string[] = [`Halo *${customerName}*,`, ''];

    const invoicePdfUrl = this.buildOrderInvoicePdfUrl(order, opts?.baseUrl);
    const dpLines = this.buildDpSummaryLines(order);
    const courierLabel = order?.courierService
      ? `${order.courier || 'Kurir'} (${order.courierService})`
      : (order?.courier || 'Kurir');
    const customOrderStatusTpl = await this.getCustomTemplate(`wa_tpl_order_status_${status}`);
    if (customOrderStatusTpl) {
      const msg = renderWaTemplateString(customOrderStatusTpl, {
        customer_name: customerName,
        store_name: storeName,
        order_number: orderNumber,
        courier: courierLabel,
        tracking_number: order?.trackingNumber || '-',
        dp_summary: dpLines.join('\n'),
        invoice_url: invoicePdfUrl,
      });
      const res = await this.sendMessage(customerPhone, msg);
      return { ok: res.ok, message: res.message };
    }

    if (status === 'processing') {
      lines.push(`Pesanan Anda *#${orderNumber}* di *${storeName}* saat ini sedang *diproses / disiapkan*. Kami akan mengabari Anda kembali setelah pesanan siap.`);
      if (dpLines.length > 0) lines.push(...dpLines);
      if (invoicePdfUrl) {
        lines.push('');
        lines.push(`Link Invoice: ${invoicePdfUrl}`);
      }
    } else if (status === 'shipped') {
      const courierLabel = order?.courierService
        ? `${order.courier || 'Kurir'} (${order.courierService})`
        : (order?.courier || 'Kurir');
      lines.push(`Pesanan Anda *#${orderNumber}* di *${storeName}* telah *dikirim* via ${courierLabel}.`);
      if (order?.trackingNumber) {
        lines.push(`No. Resi: *${order.trackingNumber}*`);
      }
      if (dpLines.length > 0) lines.push(...dpLines);
      if (invoicePdfUrl) {
        lines.push('');
        lines.push(`Link Invoice: ${invoicePdfUrl}`);
      }
    } else if (status === 'completed') {
      lines.push(`Pesanan Anda *#${orderNumber}* di *${storeName}* telah *selesai*. Terima kasih telah berbelanja bersama kami!`);
      if (dpLines.length > 0) lines.push(...dpLines);
      if (invoicePdfUrl) {
        lines.push('');
        lines.push(`Link Invoice: ${invoicePdfUrl}`);
      }
    } else if (status === 'cancelled') {
      lines.push(`Pesanan Anda *#${orderNumber}* di *${storeName}* telah *dibatalkan*. Jika ada pertanyaan, silakan hubungi admin kami.`);
    } else if (status === 'expired') {
      lines.push(`Pesanan Anda *#${orderNumber}* di *${storeName}* otomatis *kedaluwarsa / dibatalkan* karena melewati batas waktu pembayaran.`);
    }

    const res = await this.sendMessage(customerPhone, lines.join('\n'));
    if (status === 'shipped') {
      await this.notifyAdminOrderShipped(order, opts);
    }
    return { ok: res.ok, message: res.message };
  }

  async notifyAdminOrderShipped(
    order: any,
    opts?: { storeName?: string; baseUrl?: string },
  ): Promise<void> {
    const storeName = opts?.storeName || 'RuangUsaha';
    const orderNumber = String(order?.orderNumber || '').trim();
    const { phone: customerPhone, name: customerName } = await this.resolveCustomerContact(order);
    const { courierLabel, shippingAddress, mapsUrl } = this.buildOrderDeliveryMeta(order);
    const invoicePdfUrl = this.buildOrderInvoicePdfUrl(order, opts?.baseUrl);
    const trackingNumber = String(order?.trackingNumber || '-').trim() || '-';
    const dpLines = this.buildDpSummaryLines(order);
    const dpSummary = dpLines.join('\n');

    const customTpl = await this.getCustomTemplate('wa_tpl_admin_order_shipped');
    const adminMsg = customTpl
      ? renderWaTemplateString(customTpl, {
        store_name: storeName,
        order_number: orderNumber,
        customer_name: customerName,
        customer_phone: customerPhone || '-',
        courier: courierLabel,
        tracking_number: trackingNumber,
        shipping_address: shippingAddress,
        maps_url: mapsUrl,
        total: this.formatRp(Number(order?.total || 0)),
        dp_summary: dpSummary,
        invoice_url: invoicePdfUrl || '-',
      })
      : [
        `🚚 *[${storeName}] Pesanan Siap / Sedang Dikirim*`,
        `No. Order: *#${orderNumber}*`,
        `Pelanggan: ${customerName}${customerPhone ? ` (${customerPhone})` : ''}`,
        `Kurir: ${courierLabel}`,
        ...(trackingNumber !== '-' ? [`No. Resi: *${trackingNumber}*`] : []),
        `Alamat Kirim: ${shippingAddress}`,
        ...(mapsUrl !== '-' ? [`Lokasi Maps: ${mapsUrl}`] : []),
        `Total: *${this.formatRp(Number(order?.total || 0))}*`,
        ...(dpSummary ? [dpSummary] : []),
        ...(invoicePdfUrl ? [`Link Invoice: ${invoicePdfUrl}`] : []),
      ].join('\n');

    await this.sendToAdmins(adminMsg);
  }

  async notifyServiceBookingCreated(
    service: any,
    opts?: { storeName?: string },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    const customerPhone = this.normalizePhone(String(service?.customerPhone || ''));
    if (!customerPhone) {
      return { ok: false, skipped: true, message: 'Nomor HP pelanggan kosong.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const customerName = String(service?.customerName || 'Pelanggan').trim() || 'Pelanggan';
    const scheduledDate = String(service?.scheduledDate || '-').trim() || '-';
    const scheduledTime = String(service?.scheduledTime || '-').trim() || '-';
    const machineType = String(service?.machineType || '-').trim() || '-';
    const customerAddress = String(service?.customerAddress || '-').trim() || '-';
    const serviceNotes = String(service?.serviceNotes || '-').trim() || '-';
    const invoiceNumber = String(service?.invoiceNumber || '').trim();

    const customTpl = await this.getCustomTemplate('wa_tpl_service_booking_created');
    if (customTpl) {
      const msg = renderWaTemplateString(customTpl, {
        customer_name: customerName,
        store_name: storeName,
        invoice_number: invoiceNumber,
        machine_type: machineType,
        scheduled_date: scheduledDate,
        scheduled_time: scheduledTime,
        customer_address: customerAddress,
        service_notes: serviceNotes,
      });
      const res = await this.sendMessage(customerPhone, msg);
      return { ok: res.ok, message: res.message };
    }

    const message = [
      `Halo *${customerName}*,`,
      '',
      `Selamat, Anda berhasil booking layanan service di *${storeName}*!`,
      '',
      `No. Booking: *#${invoiceNumber}*`,
      `Jenis Mesin: ${machineType}`,
      `Jadwal Kunjungan: *${scheduledDate} pukul ${scheduledTime} WIB*`,
      `Alamat: ${customerAddress}`,
      `Keluhan / Catatan: ${serviceNotes}`,
      '',
      'Tim teknisi kami akan menghubungi Anda sebelum berangkat ke lokasi. Terima kasih!',
    ].join('\n');

    const res = await this.sendMessage(customerPhone, message);
    return { ok: res.ok, message: res.message };
  }

  async notifyServiceCreated(
    service: any,
    opts?: { storeName?: string },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    const customerPhone = this.normalizePhone(String(service?.customerPhone || ''));
    if (!customerPhone) {
      return { ok: false, skipped: true, message: 'Nomor HP pelanggan kosong.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const customerName = String(service?.customerName || 'Pelanggan').trim() || 'Pelanggan';
    const dpLines = this.buildDpSummaryLines(service);
    const customServiceCreatedTpl = await this.getCustomTemplate('wa_tpl_service_created');
    if (customServiceCreatedTpl) {
      const msg = renderWaTemplateString(customServiceCreatedTpl, {
        customer_name: customerName,
        store_name: storeName,
        invoice_number: service?.invoiceNumber || '',
        machine_type: String(service?.machineType || '-').trim() || '-',
        service_notes: service?.serviceNotes || '-',
        dp_summary: dpLines.join('\n'),
      });
      const res = await this.sendMessage(customerPhone, msg);
      return { ok: res.ok, message: res.message };
    }
    const lines = [
      `Halo *${customerName}*,`,
      '',
      `Layanan service Anda *#${service?.invoiceNumber || ''}* di *${storeName}* telah *dicatat* dan masuk antrean.`,
    ];
    if (service?.machineType) {
      lines.push(`Jenis Mesin: ${service.machineType}`);
    }
    if (service?.serviceNotes) {
      lines.push(`Keluhan / Catatan: ${service.serviceNotes}`);
    }
    if (dpLines.length > 0) {
      lines.push('');
      lines.push(...dpLines);
    }
    lines.push('');
    lines.push('Kami akan mengirimkan informasi dan link invoice setelah pengerjaan selesai.');

    const res = await this.sendMessage(customerPhone, lines.join('\n'));
    return { ok: res.ok, message: res.message };
  }

  async notifyServiceDirect(
    service: any,
    status: 'in_progress' | 'completed',
    opts?: { storeName?: string; baseUrl?: string },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    const customerPhone = this.normalizePhone(String(service?.customerPhone || ''));
    if (!customerPhone) {
      return { ok: false, skipped: true, message: 'Nomor HP pelanggan kosong.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const customerName = String(service?.customerName || 'Pelanggan').trim() || 'Pelanggan';
    const inv = service?.invoiceNumber || '';
    const dpLines = this.buildDpSummaryLines(service);
    const resolvedBase = opts?.baseUrl ? opts.baseUrl.replace(/\/+$/, '') : resolveBaseUrl();
    const serviceInvoiceUrl = inv ? `${resolvedBase}/${inv}` : '';

    const customDirectTpl = await this.getCustomTemplate(`wa_tpl_service_direct_${status}`);
    if (customDirectTpl) {
      const svcPrice = Math.max(0, Number(service?.servicePrice || 0));
      const svcSparepartTotal = (Array.isArray(service?.items) ? service.items : []).reduce((sum: number, item: any) => {
        const qty = Math.max(1, Number(item?.qty || 1));
        const price = Math.max(0, Number(item?.price || 0));
        return sum + Number(item?.subtotal != null ? item.subtotal : price * qty);
      }, 0);
      const msg = renderWaTemplateString(customDirectTpl, {
        customer_name: customerName,
        store_name: storeName,
        invoice_number: inv,
        machine_type: String(service?.machineType || '-').trim() || '-',
        service_summary: this.buildServiceFeeSummaryLines({ ...service, transportFee: 0 }).join('\n'),
        service_price: this.formatRp(svcPrice),
        sparepart_total: this.formatRp(svcSparepartTotal),
        total: this.formatRp(Number(service?.total || 0)),
        dp_summary: dpLines.join('\n'),
        invoice_url: serviceInvoiceUrl,
      });
      const res = await this.sendMessage(customerPhone, msg);
      return { ok: res.ok, message: res.message };
    }

    const lines: string[] = [`Halo *${customerName}*,`, ''];
    if (status === 'in_progress') {
      lines.push(`Layanan service langsung Anda *#${inv}* di *${storeName}* saat ini *sedang dikerjakan* oleh teknisi kami di outlet. Silakan menunggu sebentar.`);
      if (service?.machineType) lines.push(`Jenis Mesin: ${service.machineType}`);
      if (dpLines.length > 0) lines.push(...dpLines);
    } else {
      lines.push(`Layanan service langsung Anda *#${inv}* di *${storeName}* telah *selesai* dikerjakan!`);
      if (service?.machineType) lines.push(`Jenis Mesin: ${service.machineType}`);
      if (dpLines.length > 0) {
        lines.push(...dpLines);
      } else {
        lines.push(`*Total Biaya: ${this.formatRp(Number(service?.total || 0))}*`);
      }
      if (inv) {
        lines.push('');
        lines.push(`Link Invoice: ${serviceInvoiceUrl}`);
      }
      lines.push('');
      lines.push('Terima kasih telah menunggu dan menggunakan layanan kami!');
    }

    const res = await this.sendMessage(customerPhone, lines.join('\n'));
    return { ok: res.ok, message: res.message };
  }

  async notifyServiceStatusChanged(
    service: any,
    status: string,
    opts?: { storeName?: string; baseUrl?: string },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    if (!['in_progress', 'completed', 'cancelled'].includes(status)) {
      return { ok: false, skipped: true, message: `Status service ${status} tidak memicu notifikasi WA.` };
    }

    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    const customerPhone = this.normalizePhone(String(service?.customerPhone || ''));
    if (!customerPhone) {
      return { ok: false, skipped: true, message: 'Nomor HP pelanggan kosong.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const customerName = String(service?.customerName || 'Pelanggan').trim() || 'Pelanggan';
    const inv = service?.invoiceNumber || '';

    const lines: string[] = [`Halo *${customerName}*,`, ''];

    const dpLines = this.buildDpSummaryLines(service);
    const resolvedBase = opts?.baseUrl ? opts.baseUrl.replace(/\/+$/, '') : resolveBaseUrl();
    const serviceInvoiceUrl = inv ? `${resolvedBase}/${inv}` : '';
    const customServiceStatusTpl = await this.getCustomTemplate(`wa_tpl_service_${status}`);
    if (customServiceStatusTpl) {
      const svcPrice = Math.max(0, Number(service?.servicePrice || 0));
      const svcTransport = Math.max(0, Number(service?.transportFee || 0));
      const svcSparepartTotal = (Array.isArray(service?.items) ? service.items : []).reduce((sum: number, item: any) => {
        const qty = Math.max(1, Number(item?.qty || 1));
        const price = Math.max(0, Number(item?.price || 0));
        return sum + Number(item?.subtotal != null ? item.subtotal : price * qty);
      }, 0);
      const msg = renderWaTemplateString(customServiceStatusTpl, {
        customer_name: customerName,
        store_name: storeName,
        invoice_number: inv,
        machine_type: String(service?.machineType || '-').trim() || '-',
        scheduled_date: String(service?.scheduledDate || '-').trim() || '-',
        scheduled_time: String(service?.scheduledTime || '-').trim() || '-',
        service_summary: this.buildServiceFeeSummaryLines(service).join('\n'),
        service_price: this.formatRp(svcPrice),
        transport_fee: this.formatRp(svcTransport),
        sparepart_total: this.formatRp(svcSparepartTotal),
        total: this.formatRp(Number(service?.total || 0)),
        dp_summary: dpLines.join('\n'),
        invoice_url: serviceInvoiceUrl,
      });
      const res = await this.sendMessage(customerPhone, msg);
      return { ok: res.ok, message: res.message };
    }

    if (status === 'in_progress') {
      if (service?.serviceType === 'outlet') {
        lines.push(`Layanan service Anda *#${inv}* di *${storeName}* saat ini *sedang dikerjakan* oleh teknisi kami di outlet.`);
      } else {
        lines.push(`Layanan service Anda *#${inv}* di *${storeName}* saat ini sedang *dalam perjalanan / dikerjakan* oleh teknisi kami.`);
      }
      if (service?.machineType) lines.push(`Jenis Mesin: ${service.machineType}`);
      if (dpLines.length > 0) lines.push(...dpLines);
    } else if (status === 'completed') {
      lines.push(`Layanan service Anda *#${inv}* di *${storeName}* telah *selesai*!`);
      if (service?.machineType) lines.push(`Jenis Mesin: ${service.machineType}`);
      if (dpLines.length > 0) {
        lines.push(...dpLines);
      } else {
        lines.push(`*Total Biaya: ${this.formatRp(Number(service?.total || 0))}*`);
      }
      if (inv) {
        const resolved = opts?.baseUrl ? opts.baseUrl.replace(/\/+$/, '') : resolveBaseUrl();
        lines.push('');
        lines.push(`Link Invoice: ${resolved}/${inv}`);
      }
      lines.push('');
      lines.push('Terima kasih telah menggunakan layanan kami!');
    } else if (status === 'cancelled') {
      lines.push(`Layanan service *#${inv}* di *${storeName}* telah *dibatalkan*. Jika ada pertanyaan, silakan hubungi admin kami.`);
      if (service?.machineType) lines.push(`Jenis Mesin: ${service.machineType}`);
    }

    const res = await this.sendMessage(customerPhone, lines.join('\n'));
    return { ok: res.ok, message: res.message };
  }

  async notifyAdminServiceCancelled(
    service: any,
    opts?: { storeName?: string; cancelledBy?: string },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    let adminList = (cfg.adminNumbers || '')
      .split('|')
      .map((n) => this.normalizePhone(n.trim()))
      .filter(Boolean);

    if (adminList.length === 0) {
      const s = await this.settingsService.getMany(['whatsapp_number', 'store_phone']);
      const fallback = this.normalizePhone(String(s.whatsapp_number || s.store_phone || ''));
      if (fallback) adminList = [fallback];
    }

    if (adminList.length === 0) {
      return { ok: false, skipped: true, message: 'Nomor admin belum diatur.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const inv = String(service?.invoiceNumber || '').trim();
    const customerName = String(service?.customerName || 'Pelanggan').trim() || 'Pelanggan';
    const customerPhone = String(service?.customerPhone || '-').trim() || '-';
    const machineType = String(service?.machineType || '-').trim() || '-';
    const scheduledDate = String(service?.scheduledDate || '-').trim() || '-';
    const scheduledTime = String(service?.scheduledTime || '-').trim() || '-';
    const customerAddress = String(service?.customerAddress || '-').trim() || '-';
    const cancelledBy = String(opts?.cancelledBy || 'Pelanggan').trim() || 'Pelanggan';

    const customTpl = await this.getCustomTemplate('wa_tpl_admin_service_cancelled');
    const message = customTpl
      ? renderWaTemplateString(customTpl, {
        store_name: storeName,
        invoice_number: inv,
        customer_name: customerName,
        customer_phone: customerPhone,
        machine_type: machineType,
        scheduled_date: scheduledDate,
        scheduled_time: scheduledTime,
        customer_address: customerAddress,
        cancelled_by: cancelledBy,
      })
      : [
        `❌ *[${storeName}] Booking Service Dibatalkan*`,
        '',
        `No. Booking: *#${inv}*`,
        `Dibatalkan oleh: *${cancelledBy}*`,
        `Pelanggan: *${customerName}* (${customerPhone})`,
        `Jenis Mesin: ${machineType}`,
        `Jadwal Semula: ${scheduledDate} · ${scheduledTime} WIB`,
        `Alamat: ${customerAddress}`,
      ].join('\n');

    let anySuccess = false;
    let lastMsg = '';
    for (const adminNum of adminList) {
      const res = await this.sendMessage(adminNum, message);
      if (res.ok) anySuccess = true;
      lastMsg = res.message;
    }

    return {
      ok: anySuccess,
      message: anySuccess ? 'Notifikasi pembatalan ke admin terkirim.' : (lastMsg || 'Gagal mengirim notifikasi ke admin.'),
    };
  }

  async notifyServiceCancelled(
    service: any,
    opts?: { storeName?: string; cancelledBy?: string; baseUrl?: string },
  ) {
    const [customerResult, adminResult] = await Promise.allSettled([
      this.notifyServiceStatusChanged(service, 'cancelled', opts),
      this.notifyAdminServiceCancelled(service, opts),
    ]);
    return {
      customer: customerResult.status === 'fulfilled' ? customerResult.value : { ok: false, message: String(customerResult.reason) },
      admin: adminResult.status === 'fulfilled' ? adminResult.value : { ok: false, message: String(adminResult.reason) },
    };
  }

  async notifyAdminServiceReminder(
    service: any,
    opts?: { storeName?: string; minutesLeft?: number },
  ): Promise<{ ok: boolean; skipped?: boolean; message: string }> {
    const cfg = await this.getConfig();
    if (!cfg.enabled || !cfg.apiKey || !cfg.sender) {
      return { ok: false, skipped: true, message: 'WA Gateway nonaktif atau belum dikonfigurasi.' };
    }

    let adminList = (cfg.adminNumbers || '')
      .split('|')
      .map((n) => this.normalizePhone(n.trim()))
      .filter(Boolean);

    if (adminList.length === 0) {
      const s = await this.settingsService.getMany(['whatsapp_number', 'store_phone']);
      const fallback = this.normalizePhone(String(s.whatsapp_number || s.store_phone || ''));
      if (fallback) adminList = [fallback];
    }

    if (adminList.length === 0) {
      return { ok: false, skipped: true, message: 'Nomor admin belum diatur.' };
    }

    const storeName = opts?.storeName || 'RuangUsaha';
    const inv = String(service?.invoiceNumber || '').trim();
    const customerName = String(service?.customerName || 'Pelanggan').trim() || 'Pelanggan';
    const customerPhone = String(service?.customerPhone || '-').trim();
    const mins = Math.max(1, Math.round(Number(opts?.minutesLeft ?? 60)));
    const mapsUrl = (service?.customerLat && service?.customerLng)
      ? `https://www.google.com/maps?q=${encodeURIComponent(`${service.customerLat},${service.customerLng}`)}`
      : '-';
    const customReminderAdminTpl = await this.getCustomTemplate('wa_tpl_admin_service_reminder');
    let message = '';
    if (customReminderAdminTpl) {
      message = renderWaTemplateString(customReminderAdminTpl, {
        store_name: storeName,
        minutes_left: mins,
        invoice_number: inv,
        customer_name: customerName,
        customer_phone: customerPhone,
        machine_type: service?.machineType || '-',
        scheduled_date: service?.scheduledDate || '-',
        scheduled_time: service?.scheduledTime || '-',
        customer_address: service?.customerAddress || '-',
        maps_url: mapsUrl,
        service_notes: service?.serviceNotes || '-',
      });
    } else {
      const lines: string[] = [
        `⏰ *REMINDER JADWAL SERVICE (${mins} MENIT LAGI)*`,
        '',
        `Toko: *${storeName}*`,
        `No. Booking: *#${inv}*`,
        `Pelanggan: *${customerName}* (${customerPhone})`,
      ];

      if (service?.machineType) {
        lines.push(`Jenis Mesin: ${service.machineType}`);
      }
      lines.push(`Jadwal: *${service?.scheduledDate || '-'} · ${service?.scheduledTime || '-'} WIB* (±${mins} menit lagi)`);
      if (service?.customerAddress) {
        lines.push(`Alamat: ${service.customerAddress}`);
      }
      if (service?.customerLat && service?.customerLng) {
        lines.push(`Lokasi GPS: ${mapsUrl}`);
      }
      if (service?.serviceNotes) {
        lines.push(`Keluhan: ${service.serviceNotes}`);
      }

      message = lines.join('\n');
    }
    let sentCount = 0;
    let lastMsg = '';
    for (const adminNum of adminList) {
      try {
        const res = await this.sendMessage(adminNum, message);
        lastMsg = res.message;
        if (res.ok) sentCount++;
      } catch (err: any) {
        lastMsg = err?.message || 'Gagal mengirim reminder WA';
        console.warn('[wa-gateway] Failed to send admin service reminder:', adminNum, err);
      }
    }

    return {
      ok: sentCount > 0,
      message: sentCount > 0 ? 'Reminder admin terkirim.' : (lastMsg || 'Gagal mengirim reminder admin.'),
    };
  }
}
