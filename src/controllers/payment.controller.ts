import { Controller, Get, Optional, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { SessionService } from '../services/session.service';
import { SettingsService } from '../services/settings.service';
import { OrderService } from '../services/order.service';
import { PaymentConfirmationService } from '../services/payment-confirmation.service';
import { EmailService } from '../services/email.service';
import { UploadService } from '../services/upload.service';
import { WhatsappGatewayService } from '../services/whatsapp-gateway.service';
import { RealtimeEventsService } from '../services/realtime-events.service';
import { getAuthFromRequest } from '../common/auth.helper';
import { i18nContext } from '../common/view.helper';
import { getBankLogoDataUri } from '../common/indonesian-banks';
import { resolveBaseUrl } from '../common/url.helper';

@Controller()
export class PaymentController {
  constructor(
    private readonly authService: AuthService,
    private readonly sessionService: SessionService,
    private readonly settingsService: SettingsService,
    private readonly orderService: OrderService,
    private readonly paymentConfirmationService: PaymentConfirmationService,
    private readonly emailService: EmailService,
    private readonly uploadService: UploadService,
    @Optional() private readonly waGatewayService?: WhatsappGatewayService,
    @Optional() private readonly realtimeEvents?: RealtimeEventsService,
  ) {}

  private getAuth(req: FastifyRequest) {
    return getAuthFromRequest(req, this.authService);
  }

  private resolveOrderBanks(order: any, bankAccounts: any[]) {
    const withLogo = (b: any) => ({ ...b, logoUrl: b.logoUrl || getBankLogoDataUri(b.bankName) });
    const activeBanks = bankAccounts.filter((b) => b.isActive).map(withLogo);
    const selectedId = String((order?.shippingAddress as any)?.selectedBankAccountId || '').trim();
    if (selectedId) {
      const matched = activeBanks.find((b) => String(b.id) === selectedId)
        || bankAccounts.filter((b) => String(b.id) === selectedId).map(withLogo)[0];
      if (matched) return [matched];
    }
    return activeBanks;
  }

  @Get('/payment/confirm/:id')
  async paymentConfirmPage(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const order = await this.orderService.getById(id);
    if (!order) return res.status(404).send('Order not found');

    const bankAccounts = await this.settingsService.getBankAccounts();
    const displayBanks = this.resolveOrderBanks(order, bankAccounts);
    const { cart } = await this.sessionService.getCart(req, res, auth?.sub);

    const isDp = Boolean((order as any).isDp && Number((order as any).dpAmount || 0) > 0);
    const dpAmount = Number((order as any).dpAmount || 0);
    const remainingAmount = Number((order as any).remainingAmount || 0);
    const amountToPay = isDp ? dpAmount : order.total;

    return res.view('storefront/payment-confirmation.ejs', {
      pageTitle: 'Payment Confirmation',
      orderNumber: order.orderNumber,
      orderId: order.id,
      total: order.total,
      isDp,
      dpAmount,
      remainingAmount,
      amountToPay,
      bankAccounts: displayBanks,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      isLoggedIn: !!auth,
      error: null,
      success: false,
      ...i18nContext(req),
    });
  }

  @Post('/payment/confirm/:id')
  async paymentConfirmSubmit(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const order = await this.orderService.getById(id);
    if (!order) return res.status(404).send('Order not found');

    const parts = (req as any).parts();
    const fields: Record<string, string> = {};
    let receiptImageUrl: string | null = null;

    for await (const part of parts) {
      if (part.type === 'file' && (part.fieldname === 'receiptImage' || part.fieldname === 'receipt')) {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          receiptImageUrl = await this.uploadService.uploadBuffer(buffer, 'receipts', part.mimetype || 'image/jpeg');
        }
      } else if (part.type === 'field') {
        fields[part.fieldname] = part.value;
      }
    }

    const amountValue = fields.amount || fields.transferAmount;
    const parsedAmount = parseInt(amountValue || '', 10);
    if (!receiptImageUrl || !fields.senderBank || !fields.senderName || !amountValue || Number.isNaN(parsedAmount) || !fields.transferDate) {
      const bankAccounts = await this.settingsService.getBankAccounts();
      const { cart } = await this.sessionService.getCart(req, res, auth?.sub);
      const isDp = Boolean((order as any).isDp && Number((order as any).dpAmount || 0) > 0);
      const dpAmount = Number((order as any).dpAmount || 0);
      const remainingAmount = Number((order as any).remainingAmount || 0);
      return res.view('storefront/payment-confirmation.ejs', {
        pageTitle: 'Payment Confirmation',
        orderNumber: order.orderNumber,
        orderId: order.id,
        total: order.total,
        isDp,
        dpAmount,
        remainingAmount,
        amountToPay: isDp ? dpAmount : order.total,
        bankAccounts: this.resolveOrderBanks(order, bankAccounts),
        cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
        isLoggedIn: !!auth,
        error: 'Please fill all required fields and upload receipt image.',
        success: false,
        ...i18nContext(req),
      });
    }

    await this.paymentConfirmationService.create({
      orderId: order.id,
      senderBank: fields.senderBank,
      senderName: fields.senderName,
      amount: parsedAmount,
      transferDate: fields.transferDate,
      receiptImage: receiptImageUrl,
      notes: fields.notes || null,
    });

    await this.orderService.updateStatus(order.id, 'waiting_confirmation');

    this.realtimeEvents?.emit({
      type: 'payment:uploaded',
      title: `Bukti Transfer #${order.orderNumber}`,
      body: `${fields.senderName || 'Pelanggan'} mengunggah bukti transfer (${fields.senderBank || 'Bank'})`,
      url: `/admin/orders/${order.id}`,
      meta: { orderId: order.id, orderNumber: order.orderNumber },
    });

    this.waGatewayService?.cancelManualTransferReminder?.(order.id);

    try {
      await this.emailService.sendPaymentProofUploaded(
        { orderNumber: order.orderNumber, total: order.total, id: order.id },
        { senderBank: fields.senderBank, senderName: fields.senderName, amount: parsedAmount },
      );
    } catch (err) {
      console.warn('[payment] Failed to send email, continuing silently:', err);
    }

    if (this.waGatewayService) {
      try {
        const storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
        await this.waGatewayService.notifyOrderPaymentProofReceived?.(order, {
          storeName,
          baseUrl: resolveBaseUrl(req),
        });
        await this.waGatewayService.notifyAdminPaymentProofUploaded?.(
          order,
          { senderBank: fields.senderBank, senderName: fields.senderName, amount: parsedAmount },
          { storeName },
        );
      } catch (err) {
        console.warn('[payment] Failed to send WA notification:', err);
      }
    }

    const bankAccounts = await this.settingsService.getBankAccounts();
    const { cart } = await this.sessionService.getCart(req, res, auth?.sub);
    return res.view('storefront/payment-confirmation.ejs', {
      pageTitle: 'Payment Confirmation',
      orderNumber: order.orderNumber,
      orderId: order.id,
      total: order.total,
      bankAccounts: this.resolveOrderBanks(order, bankAccounts),
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      isLoggedIn: !!auth,
      error: null,
      success: true,
      ...i18nContext(req),
    });
  }
}
