import { Controller, Get, NotFoundException, Optional, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { OrderService } from '../services/order.service';
import { ServiceOrderService } from '../services/service-order.service';
import { SettingsService } from '../services/settings.service';
import { InvoicePdfService, StoreReceiptInfo } from '../services/invoice-pdf.service';
import { AuthService } from '../services/auth.service';
import { getAuthFromRequest } from '../common/auth.helper';

@Controller()
export class InvoiceController {
  constructor(
    private readonly orderService: OrderService,
    private readonly serviceOrderService: ServiceOrderService,
    private readonly settingsService: SettingsService,
    private readonly invoicePdfService: InvoicePdfService,
    @Optional() private readonly authService?: AuthService,
  ) {}

  private async getStoreInfo(): Promise<StoreReceiptInfo> {
    const settingsMap = typeof this.settingsService?.getMany === 'function'
      ? await this.settingsService.getMany([
        'store_name',
        'store_phone',
        'whatsapp_number',
        'store_address',
        'pickup_store_address',
      ])
      : {};
    return {
      name: settingsMap.store_name || 'RuangUsaha',
      phone: settingsMap.store_phone || settingsMap.whatsapp_number || '',
      whatsappNumber: settingsMap.whatsapp_number || '',
      address: settingsMap.store_address || settingsMap.pickup_store_address || '',
    };
  }

  @Get('/invoice/order/:id/pdf')
  async orderInvoicePdf(
    @Param('id') id: string,
    @Res() res: FastifyReply,
  ) {
    const order = await this.orderService.getById(id);
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const storeInfo = await this.getStoreInfo();
    const pdfBuffer = await this.invoicePdfService.generateOrderInvoicePdf(order, storeInfo);
    const safeName = this.invoicePdfService.sanitizeFilename(order.orderNumber || order.id);

    res.header('Content-Type', 'application/pdf');
    res.header('Content-Length', String(pdfBuffer.length));
    res.header('Cache-Control', 'no-store');
    res.header('Content-Disposition', `attachment; filename="Invoice-${safeName}.pdf"`);
    return res.send(pdfBuffer);
  }

  @Get('/invoice/order/:id')
  async orderInvoicePage(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const order = await this.orderService.getById(id);
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const storeInfo = await this.getStoreInfo();
    return res.view('storefront/order-invoice.ejs', {
      pageTitle: `Invoice #${order.orderNumber || order.id}`,
      order,
      storeInfo,
    });
  }

  @Get('/invoice/service/:invoiceNumber/pdf')
  async serviceInvoicePdf(
    @Param('invoiceNumber') invoiceNumber: string,
    @Res() res: FastifyReply,
    @Req() req?: FastifyRequest,
  ) {
    const service = await this.serviceOrderService.getByInvoiceNumber(invoiceNumber);
    if (!service) {
      throw new NotFoundException('Invoice not found');
    }

    const auth = (this.authService && req) ? getAuthFromRequest(req, this.authService) : null;
    const isAdmin = auth?.role === 'seller';
    const isBooking = (service as any).serviceType === 'booking';
    const invoiceReady = !isBooking || service.status === 'completed' || service.status === 'paid';
    if (!invoiceReady && !isAdmin) {
      return res.status(403).send('Invoice belum tersedia sebelum service dinyatakan selesai oleh admin.');
    }

    const storeInfo = await this.getStoreInfo();
    const pdfBuffer = await this.invoicePdfService.generateServiceInvoicePdf(service, storeInfo);
    const safeName = this.invoicePdfService.sanitizeFilename(service.invoiceNumber);

    res.header('Content-Type', 'application/pdf');
    res.header('Content-Length', String(pdfBuffer.length));
    res.header('Cache-Control', 'no-store');
    res.header('Content-Disposition', `attachment; filename="Invoice-Service-${safeName}.pdf"`);
    return res.send(pdfBuffer);
  }

  @Post('/api/admin/orders/:id/discount')
  async updateOrderDiscount(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ) {
    const auth = this.authService ? getAuthFromRequest(req, this.authService) : null;
    if (!auth || auth.role !== 'seller') {
      return res.status(403).send({ error: 'Forbidden' });
    }

    const body = (req.body as Record<string, any>) || {};
    const updated = await this.orderService.applyAdminDiscount(id, Number(body.discountAmount || 0));
    if (!updated) {
      return res.status(404).send({ error: 'Order not found' });
    }

    return res.send({
      ok: true,
      discountAmount: Number((updated as any).discountAmount || 0),
      total: Number(updated.total || 0),
    });
  }

  @Post('/api/admin/services/:id/discount')
  async updateServiceDiscount(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ) {
    const auth = this.authService ? getAuthFromRequest(req, this.authService) : null;
    if (!auth || auth.role !== 'seller') {
      return res.status(403).send({ error: 'Forbidden' });
    }

    const body = (req.body as Record<string, any>) || {};
    const updated = await this.serviceOrderService.applyAdminDiscount(id, Number(body.discountAmount || 0));
    if (!updated) {
      return res.status(404).send({ error: 'Service invoice not found' });
    }

    return res.send({
      ok: true,
      discountAmount: Number((updated as any).discountAmount || 0),
      total: Number(updated.total || 0),
    });
  }
}
