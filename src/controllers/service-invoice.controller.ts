import { Controller, Get, NotFoundException, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { ServiceOrderService } from '../services/service-order.service';
import { SettingsService } from '../services/settings.service';
import { getAuthFromRequest } from '../common/auth.helper';
import { i18nContext } from '../common/view.helper';
import { resolveBaseUrl } from '../common/url.helper';

@Controller()
export class ServiceInvoiceController {
  constructor(
    private readonly authService: AuthService,
    private readonly serviceOrderService: ServiceOrderService,
    private readonly settingsService: SettingsService,
  ) {}

  @Get('/:invoiceNumber')
  async invoicePage(
    @Param('invoiceNumber') invoiceNumber: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const service = await this.serviceOrderService.getByInvoiceNumber(invoiceNumber);
    if (!service) {
      throw new NotFoundException('Invoice not found');
    }

    const auth = getAuthFromRequest(req, this.authService);
    const isAdmin = auth?.role === 'seller';
    const isBooking = (service as any).serviceType === 'booking';
    const invoiceReady = !isBooking || service.status === 'completed' || service.status === 'paid';

    const settingsMap = await this.settingsService.getMany([
      'store_name',
      'store_phone',
      'whatsapp_number',
      'store_address',
      'pickup_store_address',
    ]);
    const storeName = settingsMap.store_name || 'RuangUsaha';

    const invoiceUrl = `${resolveBaseUrl(req)}/${service.invoiceNumber}`;
    const waCustomerUrl = this.serviceOrderService.buildWhatsAppInvoiceUrl(service, invoiceUrl, storeName);
    const query = (req.query as Record<string, string>) || {};

    return res.view('storefront/service-invoice.ejs', {
      pageTitle: `Invoice #${service.invoiceNumber} — ${storeName}`,
      service,
      invoiceReady,
      invoiceUrl,
      waCustomerUrl,
      autoOpenWa: query.sendWa === '1',
      isAdmin,
      isLoggedIn: !!auth,
      storeInfo: {
        name: storeName,
        phone: settingsMap.store_phone || settingsMap.whatsapp_number || '',
        whatsappNumber: settingsMap.whatsapp_number || '',
        address: settingsMap.store_address || settingsMap.pickup_store_address || '',
      },
      ...i18nContext(req),
    });
  }
}
