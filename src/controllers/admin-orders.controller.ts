import { Controller, Get, Optional, Post, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { OrderService } from '../services/order.service';
import { ProductService } from '../services/product.service';
import { PaymentConfirmationService } from '../services/payment-confirmation.service';
import { EmailService } from '../services/email.service';
import { SettingsService } from '../services/settings.service';
import { WhatsappGatewayService } from '../services/whatsapp-gateway.service';
import { RealtimeEventsService } from '../services/realtime-events.service';
import { requireAdmin } from '../common/auth.helper';
import { resolveBaseUrl } from '../common/url.helper';
import { formatPhonePlus62 } from '../common/phone.helper';

@Controller('/admin')
export class AdminOrdersController {
  constructor(
    private readonly authService: AuthService,
    private readonly orderService: OrderService,
    private readonly paymentConfirmationService: PaymentConfirmationService,
    private readonly emailService: EmailService,
    @Optional() private readonly settingsService?: SettingsService,
    @Optional() private readonly waGatewayService?: WhatsappGatewayService,
    @Optional() private readonly realtimeEvents?: RealtimeEventsService,
    @Optional() private readonly productService?: ProductService,
  ) {}

  private async guardAdmin(req: FastifyRequest, res: FastifyReply) {
    return requireAdmin(req, res, this.authService);
  }

  private getBaseUrl(req: FastifyRequest): string {
    return resolveBaseUrl(req);
  }

  @Get('/orders')
  async orderList(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const q = (req.query as any).q || '';
    const status = (req.query as any).status || '';
    const page = parseInt((req.query as any).page || '1', 10);
    const user = await this.authService.getUserById(auth.sub);
    await this.orderService.expireOverdueOrders?.();
    const result = await this.orderService.list({ search: q || undefined, status: status || undefined, page });

    return res.view('admin/orders.ejs', {
      pageTitle: 'Orders — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'orders',
      orders: result.orders.map((o) => ({
        id: o.id, orderNumber: o.orderNumber,
        customerName: (o.shippingAddress as any)?.recipientName || 'Guest',
        customerEmail: (o.shippingAddress as any)?.email || null,
        total: o.total, status: o.status, paymentMethod: o.paymentMethod, createdAt: o.createdAt,
      })),
      search: q, filterStatus: status, page: result.page, pages: result.pages,
    });
  }

  @Get('/orders/new')
  async inStoreOrderForm(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const productRes = this.productService ? await this.productService.list({ limit: 500 }) : { products: [] };
    const query = (req.query || {}) as Record<string, string>;

    return res.view('admin/order-form.ejs', {
      pageTitle: 'Pembelian di Toko — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'orders',
      products: productRes.products || [],
      error: query.error || null,
    });
  }

  @Post('/orders/in-store')
  async createInStoreOrder(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, string>) || {};
    const customerName = (body.customerName || '').trim() || 'Pelanggan Umum';
    const customerPhone = formatPhonePlus62(body.customerPhone);
    const rawPaymentLabel = (body.paymentLabel || '').trim();
    const paymentLabel = ['Tunai', 'Transfer Bank', 'QRIS'].includes(rawPaymentLabel) ? rawPaymentLabel : 'Tunai';
    const paymentMode = body.paymentMode === 'dp' ? 'dp' : 'full';
    const rawDp = parseInt(body.dpAmount || '0', 10);
    const rawDiscount = parseInt(body.discountAmount || '0', 10);
    const rawCashStr = String(body.cashReceived ?? '').trim();
    const rawCash = rawCashStr !== '' ? parseInt(rawCashStr, 10) : null;

    if ((Number.isFinite(rawDp) && rawDp < 0) || (Number.isFinite(rawDiscount) && rawDiscount < 0) || (rawCash !== null && (!Number.isFinite(rawCash) || rawCash < 0))) {
      return res.redirect(
        `/admin/orders/new?error=${encodeURIComponent('Nominal diskon, DP, atau uang pembayaran tidak boleh negatif.')}`,
        302,
      );
    }

    const dpAmount = Math.max(0, Number.isFinite(rawDp) ? rawDp : 0);
    const discountAmount = Math.max(0, Number.isFinite(rawDiscount) ? rawDiscount : 0);
    const cashReceived = rawCash !== null ? Math.max(0, rawCash) : 0;
    const notes = (body.notes || '').trim();

    let rawItems: Array<{ productId?: string; qty?: number }> = [];
    if (body.itemsJson) {
      try {
        const parsed = JSON.parse(body.itemsJson);
        if (Array.isArray(parsed)) rawItems = parsed;
      } catch {
        rawItems = [];
      }
    }

    const items: Array<{ productId: string; name: string; price: number; qty: number; subtotal: number }> = [];
    for (const entry of rawItems) {
      if (!entry.productId || !this.productService) continue;
      const qty = Math.max(1, parseInt(String(entry.qty || '1'), 10) || 1);
      const prod = await this.productService.getById(entry.productId);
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
      return res.redirect(
        `/admin/orders/new?error=${encodeURIComponent('Pilih minimal 1 produk/sparepart/mesin.')}`,
        302,
      );
    }

    const subtotal = items.reduce((sum, item) => sum + item.subtotal, 0);
    const discount = Math.min(subtotal, discountAmount);
    const total = Math.max(0, subtotal - discount);

    if (paymentMode === 'dp' && (dpAmount <= 0 || dpAmount >= total)) {
      return res.redirect(
        `/admin/orders/new?error=${encodeURIComponent('Untuk mode DP, nominal DP harus lebih dari Rp 0 dan kurang dari Total.')}`,
        302,
      );
    }

    const isDp = paymentMode === 'dp' && dpAmount > 0 && dpAmount < total;
    const effectiveDp = isDp ? dpAmount : 0;
    const targetPay = isDp ? effectiveDp : total;

    if (rawCash !== null && cashReceived < targetPay) {
      const msg = isDp
        ? 'Uang diterima tidak boleh kurang dari nominal DP.'
        : 'Uang pembayaran tidak boleh kurang dari total tagihan untuk pembayaran Lunas di Tempat.';
      return res.redirect(
        `/admin/orders/new?error=${encodeURIComponent(msg)}`,
        302,
      );
    }

    for (const item of items) {
      await this.productService?.deductStock(item.productId, undefined, item.qty);
    }

    const remainingAmount = isDp ? Math.max(0, total - effectiveDp) : 0;
    const status: 'completed' | 'paid' = isDp ? 'paid' : 'completed';
    const changeAmount = rawCash !== null ? Math.max(0, cashReceived - targetPay) : 0;

    let linkedCustomerId: string | undefined;
    if (customerPhone && typeof this.authService.upsertGuestCustomer === 'function') {
      try {
        const linkedCustomer = await this.authService.upsertGuestCustomer({
          name: customerName,
          phone: customerPhone,
          defaultPassword: '12345678',
        });
        if (linkedCustomer?.id) linkedCustomerId = linkedCustomer.id;
      } catch (err) {
        console.warn('[admin-orders] Failed to link in-store customer:', err);
      }
    }

    const created = await this.orderService.create({
      customerId: linkedCustomerId,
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
      title: `Pembelian di Toko #${created.orderNumber}`,
      body: `${customerName} · Rp ${total.toLocaleString('id-ID')}`,
      url: `/admin/orders/${created.id}`,
      meta: { orderId: created.id },
    });

    if (customerPhone && this.waGatewayService?.notifyInStoreOrder) {
      try {
        const storeName = (await this.settingsService?.get('store_name')) || 'RuangUsaha';
        await this.waGatewayService.notifyInStoreOrder(created, {
          storeName,
          baseUrl: this.getBaseUrl(req),
        });
      } catch (err) {
        console.warn('[admin-orders] Failed to send WA in-store order notification:', err);
      }
    }

    return res.redirect(`/invoice/order/${created.id}`, 302);
  }

  @Get('/orders/:id')
  async orderDetail(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    let order = await this.orderService.getById(id);
    if (!order) return res.status(404).send('Order not found');

    order = await this.orderService.checkExpiry(order);
    const addr = (order.shippingAddress || {}) as Record<string, any>;
    const settingsMap = typeof this.settingsService?.getMany === 'function'
      ? await this.settingsService.getMany(['store_name', 'store_phone', 'whatsapp_number', 'store_address', 'pickup_store_address'])
      : {};
    const paymentConfirmations = typeof this.paymentConfirmationService?.listByOrderId === 'function'
      ? await this.paymentConfirmationService.listByOrderId(order.id)
      : [];

    const q = (req.query || {}) as Record<string, string>;
    return res.view('admin/order-detail.ejs', {
      pageTitle: `Order ${order.orderNumber} — Admin`,
      userName: user?.name || 'Admin',
      adminPage: 'orders',
      order: { ...order, customerName: addr.recipientName || 'Guest', customerEmail: addr.email || null, taxTotal: order.taxTotal },
      paymentConfirmations,
      error: q.error || null,
      success: q.success || null,
      storeInfo: {
        name: settingsMap.store_name || 'RuangUsaha',
        phone: settingsMap.store_phone || settingsMap.whatsapp_number || '',
        address: settingsMap.store_address || settingsMap.pickup_store_address || '',
      },
    });
  }

  @Post('/orders/:id/settle-dp')
  async settleOrderDp(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    if (typeof this.orderService.settleDp === 'function') {
      await this.orderService.settleDp(id);
    }

    return res.redirect(
      `/admin/orders/${id}?success=${encodeURIComponent('Pelunasan DP berhasil dikonfirmasi. Status pembayaran kini LUNAS.')}`,
      302,
    );
  }

  @Post('/orders/:id/status')
  async updateStatus(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const { status, settleDp } = (req.body || {}) as Record<string, string>;

    if (status === 'completed' && typeof this.orderService.getById === 'function') {
      const existing = await this.orderService.getById(id);
      if (existing && (existing as any).isDp && Number((existing as any).dpAmount || 0) > 0 && !(existing as any).dpSettled) {
        if (settleDp === '1') {
          if (typeof this.orderService.settleDp === 'function') {
            await this.orderService.settleDp(id);
          }
        } else {
          return res.redirect(`/admin/orders/${id}?error=dp_unsettled`, 302);
        }
      }
    }

    const order = await this.orderService.updateStatus(id, status);

    if (order) {
      this.realtimeEvents?.emit({
        type: 'order:updated',
        title: `Status Pesanan #${order.orderNumber}`,
        body: `Diubah menjadi ${status}`,
        url: `/admin/orders/${order.id}`,
        meta: { orderId: order.id, status },
      });
      const addr = (order.shippingAddress || {}) as Record<string, any>;
      const customerEmail = addr.email || '';
      if (status === 'cancelled') {
        await this.emailService.sendOrderCancelled({ orderNumber: order.orderNumber, total: order.total }, customerEmail);
      } else if (status === 'shipped') {
        await this.emailService.sendOrderShipped(
          { orderNumber: order.orderNumber, courier: order.courier, courierService: order.courierService, trackingNumber: order.trackingNumber },
          customerEmail,
        );
      }

      if (status !== 'pending') {
        this.waGatewayService?.cancelManualTransferReminder?.(id);
      }

      if (this.waGatewayService && ['waiting_confirmation', 'paid', 'processing', 'shipped', 'completed', 'cancelled'].includes(status)) {
        try {
          const storeName = (await this.settingsService?.get('store_name')) || 'RuangUsaha';
          await this.waGatewayService.notifyOrderStatusChanged?.(order, status, {
            storeName,
            baseUrl: this.getBaseUrl(req),
          });
        } catch (err) {
          console.warn('[admin-orders] Failed to send WA status notification:', err);
        }
      }
    }

    return res.redirect(`/admin/orders/${id}`, 302);
  }

  @Post('/orders/:id/tracking')
  async setTracking(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const { trackingNumber } = req.body as Record<string, string>;
    await this.orderService.setTracking(id, trackingNumber);

    const order = await this.orderService.getById(id);
    if (order) {
      const addr = (order.shippingAddress || {}) as Record<string, any>;
      await this.emailService.sendOrderShipped(
        { orderNumber: order.orderNumber, courier: order.courier, courierService: order.courierService, trackingNumber: order.trackingNumber },
        addr.email || '',
      );

      if (this.waGatewayService) {
        try {
          const storeName = (await this.settingsService?.get('store_name')) || 'RuangUsaha';
          await this.waGatewayService.notifyOrderStatusChanged?.(order, 'shipped', {
            storeName,
            baseUrl: this.getBaseUrl(req),
          });
        } catch (err) {
          console.warn('[admin-orders] Failed to send WA tracking notification:', err);
        }
      }
    }

    return res.redirect(`/admin/orders/${id}`, 302);
  }

  @Get('/payments/confirmations')
  async paymentConfirmations(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const status = (req.query as any).status || '';
    const confirmations = await this.paymentConfirmationService.list(status || undefined);

    return res.view('admin/payment-confirmations.ejs', {
      pageTitle: 'Payment Confirmations — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'payments',
      paymentConfirmations: confirmations,
      filterStatus: status,
    });
  }

  @Post('/payments/:id/approve')
  async approvePayment(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const pc = await this.paymentConfirmationService.approve(id);
    if (pc) {
      this.waGatewayService?.cancelManualTransferReminder?.(pc.orderId);
      const order = await this.orderService.getById(pc.orderId);
      if (order) {
        this.realtimeEvents?.emit({
          type: 'order:updated',
          title: `Pembayaran Disetujui #${order.orderNumber}`,
          body: 'Konfirmasi transfer bank disetujui',
          url: `/admin/orders/${order.id}`,
          meta: { orderId: order.id, status: order.status },
        });
        const addr = (order.shippingAddress || {}) as Record<string, any>;
        await this.emailService.sendPaymentConfirmed(
          { orderNumber: order.orderNumber, total: order.total, currency: order.currency },
          addr.email || '',
        );

        if (this.waGatewayService) {
          try {
            const storeName = (await this.settingsService?.get('store_name')) || 'RuangUsaha';
            await this.waGatewayService.notifyOrderPaymentConfirmed?.(order, {
              storeName,
              baseUrl: this.getBaseUrl(req),
            });
          } catch (err) {
            console.warn('[admin-orders] Failed to send WA approve notification:', err);
          }
        }
      }
    }

    const body = (req.body || {}) as Record<string, string>;
    const redirectTo = typeof body.redirectTo === 'string' && body.redirectTo.startsWith('/admin/orders/')
      ? body.redirectTo
      : '/admin/payments/confirmations';
    return res.redirect(redirectTo, 302);
  }

  @Post('/payments/:id/reject')
  async rejectPayment(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body || {}) as Record<string, string>;
    const reason = body.reason;
    await this.paymentConfirmationService.reject(id, reason || 'Rejected');

    const order = await this.paymentConfirmationService.getOrderByConfirmationId(id);
    if (order) {
      this.realtimeEvents?.emit({
        type: 'order:updated',
        title: `Pembayaran Ditolak #${order.orderNumber}`,
        body: reason || 'Ditolak',
        url: `/admin/orders/${order.id}`,
        meta: { orderId: order.id },
      });
      const addr = (order.shippingAddress || {}) as Record<string, any>;
      await this.emailService.sendPaymentRejected(
        { orderNumber: order.orderNumber, total: order.total },
        addr.email || '',
        reason || 'Rejected',
      );

      if (this.waGatewayService) {
        try {
          const storeName = (await this.settingsService?.get('store_name')) || 'RuangUsaha';
          await this.waGatewayService.notifyOrderPaymentRejected?.(order, reason || 'Rejected', {
            storeName,
            baseUrl: this.getBaseUrl(req),
          });
        } catch (err) {
          console.warn('[admin-orders] Failed to send WA reject notification:', err);
        }
      }
    }

    const redirectTo = typeof body.redirectTo === 'string' && body.redirectTo.startsWith('/admin/orders/')
      ? body.redirectTo
      : '/admin/payments/confirmations';
    return res.redirect(redirectTo, 302);
  }

  @Post('/orders/:id/delete')
  async deleteOrder(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const cleanId = String(id || '').trim();
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (uuidRegex.test(cleanId)) {
      await this.orderService.delete(cleanId);
    }

    const referer = String(req.headers?.referer || '');
    try {
      if (referer) {
        const parsed = new URL(referer);
        if (parsed.pathname === '/admin/orders') {
          return res.redirect(`${parsed.pathname}${parsed.search}`, 302);
        }
      }
    } catch {}
    return res.redirect('/admin/orders', 302);
  }
}
