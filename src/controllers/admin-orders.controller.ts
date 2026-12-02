import { Controller, Get, Optional, Post, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { OrderService } from '../services/order.service';
import { PaymentConfirmationService } from '../services/payment-confirmation.service';
import { EmailService } from '../services/email.service';
import { SettingsService } from '../services/settings.service';
import { WhatsappGatewayService } from '../services/whatsapp-gateway.service';
import { RealtimeEventsService } from '../services/realtime-events.service';
import { requireAdmin } from '../common/auth.helper';
import { resolveBaseUrl } from '../common/url.helper';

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
}
