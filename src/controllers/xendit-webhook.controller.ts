import { Controller, Optional, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SettingsService } from '../services/settings.service';
import { OrderService } from '../services/order.service';
import { EmailService } from '../services/email.service';
import { WhatsappGatewayService } from '../services/whatsapp-gateway.service';
import { RealtimeEventsService } from '../services/realtime-events.service';
import { resolveBaseUrl } from '../common/url.helper';

@Controller()
export class XenditWebhookController {
  constructor(
    private readonly settingsService: SettingsService,
    private readonly orderService: OrderService,
    private readonly emailService: EmailService,
    @Optional() private readonly waGatewayService?: WhatsappGatewayService,
    @Optional() private readonly realtimeEvents?: RealtimeEventsService,
  ) {}

  @Post('/xendit/webhook')
  async handleWebhook(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const callbackToken = (req.headers as any)['x-callback-token'];
    const storedToken = await this.settingsService.get('xendit_callback_token');

    // Fail closed: refuse all requests if callback token is not configured.
    // Without this, anyone could POST to /xendit/webhook and mark orders as paid.
    if (!storedToken) {
      console.error(
        '[Xendit Webhook] Rejected: xendit_callback_token is not configured in settings. Set it at /admin/settings to enable webhooks.',
      );
      return res.status(503).send({
        error: 'Webhook disabled: callback token not configured',
      });
    }

    if (callbackToken !== storedToken) {
      return res.status(403).send({ error: 'Invalid callback token' });
    }

    const body = req.body as Record<string, any>;
    if (!body || !body.external_id || !body.status) {
      return res.status(400).send({ error: 'Invalid payload' });
    }

    const { external_id: orderNumber, status } = body;

    // Find order by order number
    const { orders: matches } = await this.orderService.list({ search: orderNumber, limit: 1 });
    const order = matches.find((o) => o.orderNumber === orderNumber);

    if (!order) {
      return res.status(404).send({ error: 'Order not found' });
    }

    const baseUrl = resolveBaseUrl(req);

    // Handle payment status
    switch (status) {
      case 'PAID':
      case 'SETTLED':
        if (order.status === 'pending' || order.status === 'waiting_confirmation') {
          await this.orderService.updateStatus(order.id, 'paid');
          this.realtimeEvents?.emit({
            type: 'order:updated',
            title: `Pembayaran Lunas #${order.orderNumber}`,
            body: 'Pembayaran Xendit telah terkonfirmasi',
            url: `/admin/orders/${order.id}`,
            meta: { orderId: order.id, status: 'paid' },
          });
          const addr = (order.shippingAddress || {}) as Record<string, any>;
          await this.emailService.sendPaymentConfirmed(
            { orderNumber: order.orderNumber, total: order.total, currency: order.currency },
            addr.email || '',
          );
          if (this.waGatewayService) {
            try {
              const storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
              await this.waGatewayService.notifyOrderPaymentConfirmed?.(order, { storeName, baseUrl });
            } catch (err) {
              console.warn('[xendit-webhook] Failed to send WA paid notification:', err);
            }
          }
        }
        break;

      case 'EXPIRED':
        await this.orderService.updateStatus(order.id, 'expired');
        this.realtimeEvents?.emit({
          type: 'order:updated',
          title: `Pesanan Kedaluwarsa #${order.orderNumber}`,
          body: 'Pembayaran Xendit melewati batas waktu',
          url: `/admin/orders/${order.id}`,
          meta: { orderId: order.id, status: 'expired' },
        });
        if (this.waGatewayService) {
          try {
            const storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
            await this.waGatewayService.notifyOrderStatusChanged?.(order, 'expired', { storeName });
          } catch (err) {
            console.warn('[xendit-webhook] Failed to send WA expired notification:', err);
          }
        }
        break;
    }

    return res.send({ status: 'ok' });
  }
}
