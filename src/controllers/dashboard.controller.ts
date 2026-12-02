import { Controller, Get, Optional, Post, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { OrderService } from '../services/order.service';
import { AddressService } from '../services/address.service';
import { SessionService } from '../services/session.service';
import { SettingsService } from '../services/settings.service';
import { ServiceOrderService } from '../services/service-order.service';
import { WhatsappGatewayService } from '../services/whatsapp-gateway.service';
import { RealtimeEventsService } from '../services/realtime-events.service';
import { getAuthFromRequest } from '../common/auth.helper';
import { i18nContext } from '../common/view.helper';

@Controller('/dashboard')
export class DashboardController {
  constructor(
    private readonly authService: AuthService,
    private readonly orderService: OrderService,
    private readonly addressService: AddressService,
    private readonly sessionService: SessionService,
    @Optional() private readonly settingsService?: SettingsService,
    @Optional() private readonly serviceOrderService?: ServiceOrderService,
    @Optional() private readonly waGatewayService?: WhatsappGatewayService,
    @Optional() private readonly realtimeEvents?: RealtimeEventsService,
  ) {}

  private async guard(req: FastifyRequest, res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) { res.redirect('/auth/login', 302); return null; }
    if (auth.role === 'seller') { res.redirect('/admin', 302); return null; }
    return auth;
  }

  @Get()
  async dashboardPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const { orders: recentOrders } = await this.orderService.listByCustomer(auth.sub, { limit: 5 });
    const { total: totalOrders } = await this.orderService.listByCustomer(auth.sub);
    const { cart } = await this.sessionService.getCart(req, res, auth.sub);

    const pendingOrders = recentOrders.filter((o) => o.status === 'pending' || o.status === 'waiting_confirmation').length;
    const completedOrders = recentOrders.filter((o) => o.status === 'completed').length;

    return res.view('dashboard/index.ejs', {
      pageTitle: 'My Dashboard',
      isLoggedIn: true,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      userName: user?.name || 'Customer',
      recentOrders: recentOrders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        total: o.total,
        items: (o.items as any[])?.length || 0,
        createdAt: o.createdAt,
      })),
      stats: { totalOrders, pendingOrders, completedOrders },
      ...i18nContext(req),
    });
  }

  @Get('/orders')
  async ordersPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const page = parseInt((req.query as any).page || '1', 10);
    const result = await this.orderService.listByCustomer(auth.sub, { page });
    const { cart } = await this.sessionService.getCart(req, res, auth.sub);

    return res.view('dashboard/orders.ejs', {
      pageTitle: 'My Orders',
      isLoggedIn: true,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      userName: user?.name || 'Customer',
      orders: result.orders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        total: o.total,
        items: (o.items as any[])?.length || 0,
        createdAt: o.createdAt,
      })),
      page: result.page,
      pages: result.pages,
      ...i18nContext(req),
    });
  }

  @Get('/orders/:id')
  async orderDetailPage(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    let order = await this.orderService.getById(id);
    if (!order || (order.customerId && order.customerId !== auth.sub)) {
      return res.status(404).send('Order not found');
    }

    // Check expiry
    order = await this.orderService.checkExpiry(order);

    const addr = (order.shippingAddress || {}) as Record<string, any>;
    const { cart } = await this.sessionService.getCart(req, res, auth.sub);
    const query = (req.query as Record<string, string>) || {};
    const settingsMap = typeof this.settingsService?.getMany === 'function'
      ? await this.settingsService.getMany(['store_name', 'store_phone', 'whatsapp_number', 'store_address', 'pickup_store_address'])
      : {};

    return res.view('dashboard/order-detail.ejs', {
      pageTitle: `Order ${order.orderNumber}`,
      isLoggedIn: true,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      userName: user?.name || 'Customer',
      order: {
        ...order,
        shippingAddress: addr,
      },
      storeInfo: {
        name: settingsMap.store_name || 'RuangUsaha',
        phone: settingsMap.store_phone || settingsMap.whatsapp_number || '',
        address: settingsMap.store_address || settingsMap.pickup_store_address || '',
      },
      cancelled: query.cancelled === '1',
      cancelError: query.cancelError === '1',
      ...i18nContext(req),
    });
  }

  @Post('/orders/:id/cancel')
  async cancelOrder(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const order = await this.orderService.getById(id);
    if (!order || (order.customerId && order.customerId !== auth.sub)) {
      return res.status(404).send('Order not found');
    }

    if (order.status !== 'pending' && order.status !== 'waiting_confirmation') {
      return res.redirect(`/dashboard/orders/${id}?cancelError=1`, 302);
    }

    await this.orderService.updateStatus(id, 'cancelled');
    return res.redirect(`/dashboard/orders/${id}?cancelled=1`, 302);
  }

  /* ── Service Bookings ────────────────────────── */

  private normalizePhoneDigits(raw?: string | null): string {
    if (this.serviceOrderService && typeof this.serviceOrderService.normalizePhoneDigits === 'function') {
      return this.serviceOrderService.normalizePhoneDigits(raw);
    }
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('0')) return `62${digits.slice(1)}`;
    if (digits.startsWith('620')) return `62${digits.slice(3)}`;
    if (digits.startsWith('8')) return `62${digits}`;
    return digits;
  }

  @Get('/service')
  async serviceAliasRedirect(@Res({ passthrough: true }) res: FastifyReply) {
    return res.redirect('/dashboard/services', 302);
  }

  @Get('/services')
  async servicesPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const { cart } = await this.sessionService.getCart(req, res, auth.sub);
    const services = this.serviceOrderService && typeof this.serviceOrderService.listByCustomerPhone === 'function'
      ? await this.serviceOrderService.listByCustomerPhone(user?.phone || '')
      : [];
    const query = (req.query as Record<string, string>) || {};

    return res.view('dashboard/services.ejs', {
      pageTitle: 'Booking Service Saya',
      isLoggedIn: true,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      userName: user?.name || 'Customer',
      services,
      cancelled: query.cancelled === '1',
      cancelError: query.cancelError || null,
      ...i18nContext(req),
    });
  }

  @Get('/services/:id')
  async serviceDetailRedirect(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const service = this.serviceOrderService ? await this.serviceOrderService.getById(id) : null;
    const ownerPhone = this.normalizePhoneDigits(user?.phone || '');
    const svcPhone = this.normalizePhoneDigits(service?.customerPhone || '');

    if (service && ownerPhone && svcPhone === ownerPhone) {
      const invoiceReady = (service as any).serviceType !== 'booking' || service.status === 'completed' || service.status === 'paid';
      if (invoiceReady && service.invoiceNumber) {
        return res.redirect(`/${service.invoiceNumber}`, 302);
      }
    }

    return res.redirect('/dashboard/services', 302);
  }

  @Post('/services/:id/cancel')
  async cancelService(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const service = this.serviceOrderService ? await this.serviceOrderService.getById(id) : null;
    const ownerPhone = this.normalizePhoneDigits(user?.phone || '');
    const svcPhone = this.normalizePhoneDigits(service?.customerPhone || '');

    if (!service || !ownerPhone || svcPhone !== ownerPhone) {
      return res.status(404).send('Service booking not found');
    }

    if (service.status !== 'pending') {
      return res.redirect('/dashboard/services?cancelError=in_progress', 302);
    }

    await this.serviceOrderService!.updateStatus(id, 'cancelled');

    this.realtimeEvents?.emit({
      type: 'service:cancelled',
      title: `Booking Dibatalkan #${service.invoiceNumber}`,
      body: `${service.customerName} membatalkan jadwal servis`,
      url: `/admin/services/${service.id}/edit`,
      meta: { serviceId: service.id, invoiceNumber: service.invoiceNumber },
    });

    if (this.waGatewayService && typeof this.waGatewayService.notifyServiceCancelled === 'function') {
      const storeName = (await this.settingsService?.get?.('store_name')) || 'RuangUsaha';
      this.waGatewayService.notifyServiceCancelled(service, {
        storeName,
        cancelledBy: 'Pelanggan',
      }).catch((err) => {
        console.warn('[dashboard] Failed to send WA service cancellation notification:', err);
      });
    }

    return res.redirect('/dashboard/services?cancelled=1', 302);
  }

  /* ── Addresses ───────────────────────────────── */

  @Get('/addresses')
  async addressesPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const addresses = await this.addressService.listByUser(auth.sub);
    const { cart } = await this.sessionService.getCart(req, res, auth.sub);

    return res.view('dashboard/addresses.ejs', {
      pageTitle: 'My Addresses',
      isLoggedIn: true,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      userName: user?.name || 'Customer',
      addresses,
      ...i18nContext(req),
    });
  }

  @Get('/addresses/add')
  async addAddressPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const { cart } = await this.sessionService.getCart(req, res, auth.sub);

    return res.view('dashboard/address-form.ejs', {
      pageTitle: 'Tambah Alamat',
      isLoggedIn: true,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      userName: user?.name || 'Customer',
      address: {
        recipientName: user?.name || '',
        phone: user?.phone || '',
      },
      isEdit: false,
      ...i18nContext(req),
    });
  }

  @Get('/addresses/:id/edit')
  async editAddressPage(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const address = await this.addressService.getById(id, auth.sub);
    if (!address) return res.redirect('/dashboard/addresses', 302);

    const user = await this.authService.getUserById(auth.sub);
    const { cart } = await this.sessionService.getCart(req, res, auth.sub);

    return res.view('dashboard/address-form.ejs', {
      pageTitle: 'Edit Alamat',
      isLoggedIn: true,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      userName: user?.name || 'Customer',
      address,
      isEdit: true,
      ...i18nContext(req),
    });
  }

  @Post('/addresses')
  async addAddress(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const body = req.body as Record<string, string>;
    if (body.label && body.recipientName && body.phone && body.addressLine && body.city) {
      await this.addressService.create(auth.sub, {
        label: body.label,
        recipientName: body.recipientName,
        phone: body.phone,
        addressLine: body.addressLine,
        city: body.city,
        province: body.province || '',
        postalCode: body.postalCode || '',
        latitude: body.latitude || null,
        longitude: body.longitude || null,
        isDefault: body.isDefault === '1',
      });
    }

    return res.redirect('/dashboard/addresses', 302);
  }

  @Post('/addresses/:id')
  async editAddress(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    const body = req.body as Record<string, string>;
    await this.addressService.update(id, auth.sub, {
      label: body.label,
      recipientName: body.recipientName,
      phone: body.phone,
      addressLine: body.addressLine,
      city: body.city,
      province: body.province,
      postalCode: body.postalCode,
      latitude: body.latitude !== undefined ? (body.latitude || null) : undefined,
      longitude: body.longitude !== undefined ? (body.longitude || null) : undefined,
      isDefault: body.isDefault === '1',
    });

    return res.redirect('/dashboard/addresses', 302);
  }

  @Post('/addresses/:id/delete')
  async deleteAddress(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guard(req, res);
    if (!auth) return;

    await this.addressService.delete(id, auth.sub);
    return res.redirect('/dashboard/addresses', 302);
  }
}
