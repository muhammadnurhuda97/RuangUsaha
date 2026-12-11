import { Controller, Get, Post, Req, Res, Optional } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { ProductService } from '../services/product.service';
import { OrderService } from '../services/order.service';
import { ServiceOrderService } from '../services/service-order.service';
import type { ServiceProductItem } from '../db/schema';
import { SettingsService } from '../services/settings.service';
import { WhatsappGatewayService } from '../services/whatsapp-gateway.service';
import { RealtimeEventsService } from '../services/realtime-events.service';
import { requireAdmin } from '../common/auth.helper';
import { normalizePhoneTo62 } from '../common/phone.helper';

const SYNC_LOG_SETTINGS_KEY = 'offline_synced_mutations';
const MAX_SYNC_LOG_ENTRIES = 300;

interface SyncedMutationRecord {
  id: string;
  type: string;
  targetId: string;
  number: string;
  invoiceUrl: string;
  syncedAt: string;
}

@Controller('/api/admin')
export class AdminOfflineController {
  constructor(
    private readonly authService: AuthService,
    private readonly productService: ProductService,
    private readonly orderService: OrderService,
    private readonly serviceOrderService: ServiceOrderService,
    private readonly settingsService: SettingsService,
    @Optional() private readonly waGatewayService?: WhatsappGatewayService,
    @Optional() private readonly realtimeEvents?: RealtimeEventsService,
  ) {}

  private getBaseUrl(req: FastifyRequest): string {
    const proto = (req.headers['x-forwarded-proto'] as string) || 'http';
    const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
    return host ? `${proto}://${host}` : (process.env.APP_URL || 'http://localhost:4000').replace(/\/+$/, '');
  }

  private async getSyncedMutations(): Promise<SyncedMutationRecord[]> {
    const raw = await this.settingsService.get(SYNC_LOG_SETTINGS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private async recordSyncedMutation(entry: SyncedMutationRecord): Promise<void> {
    const existing = await this.getSyncedMutations();
    const filtered = existing.filter((item) => item && item.id !== entry.id);
    filtered.push(entry);
    const trimmed = filtered.slice(-MAX_SYNC_LOG_ENTRIES);
    await this.settingsService.set(SYNC_LOG_SETTINGS_KEY, JSON.stringify(trimmed));
  }

  @Get('/offline-snapshot')
  async getOfflineSnapshot(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = await requireAdmin(req, res, this.authService);
    if (!auth) return;

    const prodResult = await this.productService.list({
      activeOnly: true,
      limit: 500,
      sort: 'name_asc',
    });

    const settings = await this.settingsService.getMany([
      'store_name',
      'store_phone',
      'whatsapp_number',
      'store_address',
    ]);

    return res.send({
      ok: true,
      updatedAt: new Date().toISOString(),
      products: prodResult.products.map((p) => ({
        id: p.id,
        name: p.name,
        sku: p.sku || '',
        category: p.category || '',
        price: Number(p.price || 0),
        stock: Number(p.stock || 0),
      })),
      store: {
        name: settings.store_name || 'RuangUsaha',
        phone: settings.store_phone || '',
        whatsappNumber: settings.whatsapp_number || '',
        address: settings.store_address || '',
      },
    });
  }

  @Post('/offline-sync')
  async syncOfflineMutation(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = await requireAdmin(req, res, this.authService);
    if (!auth) return;

    const body = (req.body as Record<string, any>) || {};
    const clientMutationId = String(body.clientMutationId || '').trim();
    const type = String(body.type || '').trim();
    const payload = (body.payload || {}) as Record<string, any>;

    if (!clientMutationId || !['in_store_order', 'service_create'].includes(type)) {
      return res.status(400).send({ ok: false, message: 'Payload sinkronisasi tidak valid.' });
    }

    const previous = (await this.getSyncedMutations()).find((m) => m.id === clientMutationId);
    if (previous) {
      return res.send({
        ok: true,
        duplicate: true,
        id: previous.targetId,
        number: previous.number,
        invoiceUrl: previous.invoiceUrl,
      });
    }

    if (type === 'in_store_order') {
      return this.syncInStoreOrder(req, res, clientMutationId, payload);
    }
    return this.syncServiceCreate(req, res, clientMutationId, payload);
  }

  private async syncInStoreOrder(
    req: FastifyRequest,
    res: FastifyReply,
    clientMutationId: string,
    body: Record<string, any>,
  ) {
    const customerName = String(body.customerName || '').trim() || 'Pelanggan Toko';
    const customerPhone = normalizePhoneTo62(String(body.customerPhone || ''));
    const paymentLabel = String(body.paymentLabel || 'Tunai').trim() || 'Tunai';
    const paymentMode = String(body.paymentMode || 'full').trim() === 'dp' ? 'dp' : 'full';
    const rawDpAmount = Math.max(0, Math.round(Number(body.dpAmount || 0) || 0));
    const rawCash = body.cashReceived !== undefined && body.cashReceived !== null && String(body.cashReceived).trim() !== ''
      ? Math.max(0, Math.round(Number(body.cashReceived) || 0))
      : null;
    const discountAmount = Math.max(0, Math.round(Number(body.discountAmount || 0) || 0));
    const notes = String(body.notes || '').trim();

    let rawItems: Array<{ productId: string; qty: number }> = [];
    try {
      const parsed = typeof body.itemsJson === 'string' ? JSON.parse(body.itemsJson || '[]') : body.itemsJson;
      if (Array.isArray(parsed)) rawItems = parsed;
    } catch {
      rawItems = [];
    }

    const items: Array<{
      productId: string;
      name: string;
      price: number;
      qty: number;
      subtotal: number;
    }> = [];

    for (const raw of rawItems) {
      if (!raw || !raw.productId) continue;
      const qty = Math.max(1, Math.round(Number(raw.qty || 1)));
      const prod = await this.productService.getById(String(raw.productId));
      if (!prod) continue;
      items.push({
        productId: prod.id,
        name: prod.name,
        price: prod.price,
        qty,
        subtotal: prod.price * qty,
      });
    }

    if (items.length === 0) {
      return res.status(400).send({ ok: false, message: 'Item produk tidak ditemukan untuk sinkronisasi.' });
    }

    const subtotal = items.reduce((sum, i) => sum + i.subtotal, 0);
    const discount = Math.min(subtotal, discountAmount);
    const total = Math.max(0, subtotal - discount);
    const isDp = paymentMode === 'dp' && rawDpAmount > 0 && rawDpAmount < total;
    const effectiveDp = isDp ? rawDpAmount : 0;
    const targetPay = isDp ? effectiveDp : total;
    const cashReceived = rawCash !== null ? rawCash : 0;
    const changeAmount = rawCash !== null ? Math.max(0, cashReceived - targetPay) : 0;
    const remainingAmount = isDp ? Math.max(0, total - effectiveDp) : 0;
    const status: 'completed' | 'paid' = isDp ? 'paid' : 'completed';

    for (const item of items) {
      await this.productService.deductStock(item.productId, undefined, item.qty);
    }

    const created = await this.orderService.create({
      paymentMethod: 'manual_transfer',
      subtotal,
      taxTotal: 0,
      shippingCost: 0,
      discountAmount: discount,
      total,
      isDp,
      dpAmount: effectiveDp,
      remainingAmount,
      status,
      currency: 'IDR',
      items,
      shippingAddress: {
        recipientName: customerName,
        phone: customerPhone || undefined,
        address: 'Pembelian Langsung di Toko',
        channel: 'in_store',
        paymentLabel,
        cashReceived: cashReceived > 0 ? cashReceived : undefined,
        changeAmount: cashReceived > 0 ? changeAmount : undefined,
        notes: notes || undefined,
      },
      courier: 'pickup',
      courierService: 'Pembelian Langsung di Toko',
    });

    this.realtimeEvents?.emit({
      type: 'order:created',
      title: `Pembelian di Toko (Sync) #${created.orderNumber}`,
      body: `${customerName} · Rp ${total.toLocaleString('id-ID')}`,
      url: `/admin/orders/${created.id}`,
      meta: { orderId: created.id },
    });

    if (customerPhone && this.waGatewayService?.notifyInStoreOrder) {
      try {
        const storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
        await this.waGatewayService.notifyInStoreOrder(created, {
          storeName,
          baseUrl: this.getBaseUrl(req),
        });
      } catch (err) {
        console.warn('[offline-sync] WA in-store notification failed:', err);
      }
    }

    const invoiceUrl = `/invoice/order/${created.id}`;
    await this.recordSyncedMutation({
      id: clientMutationId,
      type: 'in_store_order',
      targetId: created.id,
      number: created.orderNumber,
      invoiceUrl,
      syncedAt: new Date().toISOString(),
    });

    return res.send({
      ok: true,
      id: created.id,
      number: created.orderNumber,
      invoiceUrl,
    });
  }

  private async syncServiceCreate(
    req: FastifyRequest,
    res: FastifyReply,
    clientMutationId: string,
    body: Record<string, any>,
  ) {
    const customerName = String(body.customerName || '').trim();
    const customerPhone = normalizePhoneTo62(String(body.customerPhone || ''));
    if (!customerName || !customerPhone) {
      return res.status(400).send({ ok: false, message: 'Nama dan nomor HP pelanggan wajib diisi.' });
    }

    const serviceType = String(body.serviceType || 'outlet').trim() === 'booking' ? 'booking' : 'outlet';
    const machineType = String(body.machineType || '').trim();
    const customerAddress = String(body.customerAddress || '').trim();
    const customerLat = String(body.customerLat || '').trim();
    const customerLng = String(body.customerLng || '').trim();
    const serviceNotes = String(body.serviceNotes || '').trim();
    const scheduledDate = String(body.scheduledDate || '').trim();
    const scheduledTime = String(body.scheduledTime || '').trim();
    const servicePrice = Math.max(0, Math.round(Number(body.servicePrice || 0) || 0));
    const transportFee = Math.max(0, Math.round(Number(body.transportFee || 0) || 0));
    const dpAmount = Math.max(0, Math.round(Number(body.dpAmount || 0) || 0));

    let rawItems: Array<{ productId: string; qty: number }> = [];
    try {
      const parsed = typeof body.itemsJson === 'string' ? JSON.parse(body.itemsJson || '[]') : body.itemsJson;
      if (Array.isArray(parsed)) rawItems = parsed;
    } catch {
      rawItems = [];
    }

    const items: ServiceProductItem[] = [];
    for (const raw of rawItems) {
      if (!raw || !raw.productId) continue;
      const qty = Math.max(1, Math.round(Number(raw.qty || 1)));
      const prod = await this.productService.getById(String(raw.productId));
      if (!prod) continue;
      items.push({
        productId: prod.id,
        name: prod.name,
        price: prod.price,
        qty,
        subtotal: prod.price * qty,
      });
    }

    const itemsTotal = items.reduce((sum, item) => sum + item.subtotal, 0);
    const isDirectService =
      serviceType === 'outlet' &&
      (body.directService === '1' || body.directService === 'true' || body.directService === true);
    const effectiveTransportFee = isDirectService ? 0 : transportFee;
    const initialStatus: 'pending' | 'in_progress' | 'completed' = isDirectService
      ? servicePrice > 0 || itemsTotal > 0
        ? 'completed'
        : 'in_progress'
      : 'pending';

    const created = await this.serviceOrderService.create({
      customerName,
      customerPhone,
      machineType: machineType || undefined,
      customerAddress: customerAddress || undefined,
      customerLat: customerLat || undefined,
      customerLng: customerLng || undefined,
      serviceNotes: serviceNotes || undefined,
      scheduledDate: scheduledDate || undefined,
      scheduledTime: scheduledTime || undefined,
      serviceType,
      servicePrice,
      transportFee: effectiveTransportFee,
      dpAmount,
      status: initialStatus,
      items,
    });

    this.realtimeEvents?.emit({
      type: 'service:created',
      title: serviceType === 'booking' ? `Booking Service (Sync) #${created.invoiceNumber}` : `Servis Outlet (Sync) #${created.invoiceNumber}`,
      body: `${customerName} · ${machineType || 'Unit Servis'}`,
      url: `/admin/services/${created.id}/edit`,
      meta: { serviceId: created.id, invoiceNumber: created.invoiceNumber },
    });

    if (serviceType !== 'booking' && this.waGatewayService) {
      try {
        const storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
        if (isDirectService) {
          await this.waGatewayService.notifyServiceDirect?.(
            created,
            initialStatus as 'in_progress' | 'completed',
            { storeName, baseUrl: this.getBaseUrl(req) },
          );
        } else {
          await this.waGatewayService.notifyServiceCreated?.(created, { storeName });
        }
      } catch (err) {
        console.warn('[offline-sync] WA service notification failed:', err);
      }
    }

    const invoiceUrl = `/${created.invoiceNumber}`;
    await this.recordSyncedMutation({
      id: clientMutationId,
      type: 'service_create',
      targetId: created.id,
      number: created.invoiceNumber,
      invoiceUrl,
      syncedAt: new Date().toISOString(),
    });

    return res.send({
      ok: true,
      id: created.id,
      number: created.invoiceNumber,
      invoiceUrl,
    });
  }
}
