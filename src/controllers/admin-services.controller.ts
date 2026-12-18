import { Controller, Get, Optional, Post, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { ServiceOrderService } from '../services/service-order.service';
import { ProductService } from '../services/product.service';
import { SettingsService } from '../services/settings.service';
import { WhatsappGatewayService } from '../services/whatsapp-gateway.service';
import { RealtimeEventsService } from '../services/realtime-events.service';
import { requireAdmin } from '../common/auth.helper';
import { resolveBaseUrl } from '../common/url.helper';
import { formatPhonePlus62 } from '../common/phone.helper';
import {
  SERVICE_BLOCKED_SCHEDULE_KEY,
  buildServiceTimeSlotsList,
  parseBlockedScheduleJson,
  type ServiceBlockedMap,
} from '../common/service-availability.helper';
import type { ServiceProductItem } from '../db/schema';

@Controller('/admin/services')
export class AdminServicesController {
  constructor(
    private readonly authService: AuthService,
    private readonly serviceOrderService: ServiceOrderService,
    private readonly productService: ProductService,
    private readonly settingsService: SettingsService,
    @Optional() private readonly waGatewayService?: WhatsappGatewayService,
    @Optional() private readonly realtimeEvents?: RealtimeEventsService,
  ) {}

  private async guardAdmin(req: FastifyRequest, res: FastifyReply) {
    return requireAdmin(req, res, this.authService);
  }

  private getBaseUrl(req: FastifyRequest): string {
    return resolveBaseUrl(req);
  }

  private parseTimeMinutes(hhmm: string): number | null {
    const m = String(hhmm || '').trim().match(/^(\d{2}):(\d{2})$/);
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  }

  private isWithinOperatingHours(hhmm: string, openTime: string, closeTime: string): boolean {
    const val = this.parseTimeMinutes(hhmm);
    const openMin = this.parseTimeMinutes(openTime);
    const closeMin = this.parseTimeMinutes(closeTime);
    if (val === null || openMin === null || closeMin === null) return false;
    return val >= openMin && val <= closeMin;
  }

  private getNowWibParts(): { date: string; minutes: number } {
    const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const y = wib.getUTCFullYear();
    const m = String(wib.getUTCMonth() + 1).padStart(2, '0');
    const d = String(wib.getUTCDate()).padStart(2, '0');
    return {
      date: `${y}-${m}-${d}`,
      minutes: wib.getUTCHours() * 60 + wib.getUTCMinutes(),
    };
  }

  private async getOperatingHours(): Promise<{ openTime: string; closeTime: string }> {
    const s = typeof this.settingsService.getMany === 'function'
      ? await this.settingsService.getMany(['store_open_time', 'store_close_time'])
      : {};
    const openTime = /^\d{2}:\d{2}$/.test(s.store_open_time || '') ? String(s.store_open_time) : '09:00';
    const closeTime = /^\d{2}:\d{2}$/.test(s.store_close_time || '') ? String(s.store_close_time) : '16:00';
    return { openTime, closeTime };
  }

  @Get()
  async serviceList(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const query = (req.query as any) || {};
    const q = query.q || '';
    const status = query.status || '';
    const activeTab: 'outlet' | 'booking' = query.tab === 'booking' ? 'booking' : 'outlet';
    const page = parseInt(query.page || '1', 10);

    const user = await this.authService.getUserById(auth.sub);
    const result = await this.serviceOrderService.list({
      search: q || undefined,
      status: status || undefined,
      serviceType: activeTab,
      page,
    });
    const tabCounts = typeof this.serviceOrderService.countByType === 'function'
      ? await this.serviceOrderService.countByType()
      : { outlet: 0, booking: 0 };
    const storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
    const baseUrl = this.getBaseUrl(req);

    return res.view('admin/services.ejs', {
      pageTitle: 'Services — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'services',
      activeTab,
      tabCounts,
      services: result.services.map((s) => {
        const invoiceUrl = `${baseUrl}/${s.invoiceNumber}`;
        const waUrl = this.serviceOrderService.buildWhatsAppInvoiceUrl(s, invoiceUrl, storeName);
        const isBooking = (s as any).serviceType === 'booking';
        const invoiceReady = !isBooking || s.status === 'completed' || s.status === 'paid';
        return {
          ...s,
          invoiceUrl,
          waUrl,
          invoiceReady,
        };
      }),
      search: q,
      filterStatus: status,
      page: result.page,
      pages: result.pages,
    });
  }

  @Get('/new')
  async newServicePage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const productResult = await this.productService.list({ activeOnly: true, limit: 500 });
    const query = (req.query as any) || {};
    const { openTime, closeTime } = await this.getOperatingHours();
    const todayIso = this.getNowWibParts().date;

    return res.view('admin/service-form.ejs', {
      pageTitle: 'Buat Service Baru — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'services',
      products: productResult.products,
      defaultServiceType: query.type === 'booking' ? 'booking' : 'outlet',
      operatingOpenTime: openTime,
      operatingCloseTime: closeTime,
      todayIso,
      error: query.error || null,
    });
  }

  @Post()
  async createService(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, string>) || {};
    const customerName = (body.customerName || '').trim();
    const customerPhone = formatPhonePlus62(body.customerPhone);
    const machineType = (body.machineType || '').trim();
    const customerAddress = (body.customerAddress || '').trim();
    const customerLat = (body.customerLat || '').trim();
    const customerLng = (body.customerLng || '').trim();
    const serviceNotes = (body.serviceNotes || '').trim();
    const scheduledDate = (body.scheduledDate || '').trim();
    const scheduledTime = (body.scheduledTime || '').trim();
    const serviceType: 'outlet' | 'booking' = body.serviceType === 'booking' ? 'booking' : 'outlet';
    const servicePrice = Math.max(0, parseInt(body.servicePrice || '0', 10) || 0);
    const transportFee = Math.max(0, parseInt(body.transportFee || '0', 10) || 0);
    const dpAmount = Math.max(0, parseInt(body.dpAmount || '0', 10) || 0);

    if (!customerName || !customerPhone) {
      return res.redirect('/admin/services/new?error=required', 302);
    }

    if (scheduledDate || scheduledTime) {
      const typeQuery = serviceType === 'booking' ? '&type=booking' : '';
      const { openTime, closeTime } = await this.getOperatingHours();
      if (scheduledTime && !this.isWithinOperatingHours(scheduledTime, openTime, closeTime)) {
        return res.redirect(`/admin/services/new?error=outside_hours${typeQuery}`, 302);
      }
      const nowWib = this.getNowWibParts();
      const reqMin = scheduledTime ? this.parseTimeMinutes(scheduledTime) : null;
      if ((scheduledDate && scheduledDate < nowWib.date) || (scheduledDate === nowWib.date && reqMin !== null && reqMin <= nowWib.minutes)) {
        return res.redirect(`/admin/services/new?error=past_time${typeQuery}`, 302);
      }
      if (serviceType === 'booking' && scheduledDate && scheduledTime && typeof this.serviceOrderService.isSlotBooked === 'function') {
        const taken = await this.serviceOrderService.isSlotBooked(scheduledDate, scheduledTime);
        if (taken) {
          return res.redirect(`/admin/services/new?error=slot_taken${typeQuery}`, 302);
        }
      }
    }

    let rawItems: Array<{ productId?: string; qty?: number }> = [];
    if (body.itemsJson) {
      try {
        const parsed = JSON.parse(body.itemsJson);
        if (Array.isArray(parsed)) rawItems = parsed;
      } catch {
        rawItems = [];
      }
    }

    const items: ServiceProductItem[] = [];
    for (const entry of rawItems) {
      if (!entry.productId) continue;
      const qty = Math.max(1, parseInt(String(entry.qty || '1'), 10) || 1);
      const prod = await this.productService.getById(entry.productId);
      if (!prod) continue;

      await this.productService.deductStock(prod.id, undefined, qty);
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
      (body.directService === '1' || body.directService === 'true');
    const effectiveTransportFee = isDirectService ? 0 : transportFee;
    const initialStatus: 'pending' | 'in_progress' | 'completed' = isDirectService
      ? servicePrice > 0 || itemsTotal > 0
        ? 'completed'
        : 'in_progress'
      : 'pending';

    if (typeof this.authService.upsertGuestCustomer === 'function') {
      try {
        await this.authService.upsertGuestCustomer({
          name: customerName,
          phone: customerPhone,
          defaultPassword: '12345678',
        });
      } catch (err) {
        console.warn('[admin-services] Failed to upsert service customer:', err);
      }
    }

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
      title: serviceType === 'booking' ? `Booking Service Baru #${created.invoiceNumber}` : `Servis Outlet Baru #${created.invoiceNumber}`,
      body: `${customerName} · ${machineType || 'Unit Servis'}`,
      url: `/admin/services/${created.id}/edit`,
      meta: { serviceId: created.id, invoiceNumber: created.invoiceNumber },
    });

    if (serviceType === 'booking') {
      return res.redirect('/admin/services?tab=booking', 302);
    }

    let waSent = false;
    if (this.waGatewayService) {
      try {
        const storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
        const waRes = isDirectService
          ? await this.waGatewayService.notifyServiceDirect?.(
              created,
              initialStatus as 'in_progress' | 'completed',
              {
                storeName,
                baseUrl: this.getBaseUrl(req),
              },
            )
          : await this.waGatewayService.notifyServiceCreated?.(created, { storeName });
        waSent = Boolean(waRes?.ok);
      } catch (err) {
        console.warn('[admin-services] Failed to send WA service notification:', err);
      }
    }

    return res.redirect(waSent ? `/${created.invoiceNumber}` : `/${created.invoiceNumber}?sendWa=1`, 302);
  }

  @Get('/availability')
  async availabilityPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const { openTime, closeTime } = await this.getOperatingHours();
    const timeSlots = buildServiceTimeSlotsList(openTime, closeTime);
    const rawBlocked = await this.settingsService.get(SERVICE_BLOCKED_SCHEDULE_KEY);
    const blockedMap = parseBlockedScheduleJson(rawBlocked);
    const todayIso = this.getNowWibParts().date;
    const query = (req.query as Record<string, string>) || {};
    const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(String(query.date || '').trim())
      ? String(query.date).trim()
      : todayIso;

    const blockedEntries = Object.entries(blockedMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, block]) => ({ date, ...block }));

    return res.view('admin/service-availability.ejs', {
      pageTitle: 'Atur Jadwal Tersedia Service — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'services',
      operatingOpenTime: openTime,
      operatingCloseTime: closeTime,
      timeSlots,
      todayIso,
      selectedDate,
      blockedMap,
      blockedEntries,
      saved: query.saved === '1',
      error: query.error || null,
    });
  }

  @Post('/availability')
  async saveAvailability(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, string>) || {};
    const date = String(body.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.redirect('/admin/services/availability?error=invalid_date', 302);
    }

    const rawBlocked = await this.settingsService.get(SERVICE_BLOCKED_SCHEDULE_KEY);
    const blockedMap: ServiceBlockedMap = parseBlockedScheduleJson(rawBlocked);
    const { openTime, closeTime } = await this.getOperatingHours();

    let slots: string[] = [];
    try {
      const parsed = JSON.parse(String(body.slotsJson || '[]'));
      if (Array.isArray(parsed)) {
        slots = parsed
          .map((s) => String(s || '').trim())
          .filter((s) => /^([01]\d|2[0-3]):([0-5]\d)$/.test(s) && this.isWithinOperatingHours(s, openTime, closeTime));
      }
    } catch {
      slots = [];
    }

    let ranges: Array<{ start: string; end: string }> = [];
    try {
      const parsed = JSON.parse(String(body.rangesJson || '[]'));
      if (Array.isArray(parsed)) {
        ranges = parsed
          .map((r: any) => ({ start: String(r?.start || '').trim(), end: String(r?.end || '').trim() }))
          .filter((r) =>
            /^([01]\d|2[0-3]):([0-5]\d)$/.test(r.start) &&
            /^([01]\d|2[0-3]):([0-5]\d)$/.test(r.end) &&
            r.start <= r.end &&
            this.isWithinOperatingHours(r.start, openTime, closeTime) &&
            this.isWithinOperatingHours(r.end, openTime, closeTime),
          );
      }
    } catch {
      ranges = [];
    }

    const note = String(body.note || '').trim();
    const uniqueSlots = Array.from(new Set(slots)).sort();

    if (uniqueSlots.length === 0 && ranges.length === 0) {
      delete blockedMap[date];
    } else {
      blockedMap[date] = {
        slots: uniqueSlots,
        ranges,
        ...(note ? { note } : {}),
      };
    }

    await this.settingsService.set(SERVICE_BLOCKED_SCHEDULE_KEY, JSON.stringify(blockedMap));
    return res.redirect(`/admin/services/availability?date=${encodeURIComponent(date)}&saved=1`, 302);
  }

  @Post('/availability/delete')
  async deleteAvailability(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, string>) || {};
    const date = String(body.date || '').trim();
    const rawBlocked = await this.settingsService.get(SERVICE_BLOCKED_SCHEDULE_KEY);
    const blockedMap = parseBlockedScheduleJson(rawBlocked);

    if (date && blockedMap[date]) {
      delete blockedMap[date];
      await this.settingsService.set(SERVICE_BLOCKED_SCHEDULE_KEY, JSON.stringify(blockedMap));
    }

    return res.redirect('/admin/services/availability?saved=1', 302);
  }

  @Get('/:id/edit')
  async editServicePage(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const service = await this.serviceOrderService.getById(id);
    if (!service) return res.status(404).send('Service order not found');

    const user = await this.authService.getUserById(auth.sub);
    const productResult = await this.productService.list({ activeOnly: true, limit: 500 });
    const query = (req.query as any) || {};
    const { openTime, closeTime } = await this.getOperatingHours();
    const todayIso = this.getNowWibParts().date;

    return res.view('admin/service-form.ejs', {
      pageTitle: `Edit ${service.invoiceNumber} — Admin`,
      userName: user?.name || 'Admin',
      adminPage: 'services',
      products: productResult.products,
      service,
      operatingOpenTime: openTime,
      operatingCloseTime: closeTime,
      todayIso,
      error: query.error || null,
    });
  }

  @Post('/:id')
  async updateService(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const existing = await this.serviceOrderService.getById(id);
    if (!existing) return res.status(404).send('Service order not found');

    const body = (req.body as Record<string, string>) || {};
    const customerName = (body.customerName || '').trim();
    const customerPhone = formatPhonePlus62(body.customerPhone);
    const machineType = (body.machineType || '').trim();
    const customerAddress = (body.customerAddress || '').trim();
    const customerLat = (body.customerLat || '').trim();
    const customerLng = (body.customerLng || '').trim();
    const serviceNotes = (body.serviceNotes || '').trim();
    const scheduledDate = (body.scheduledDate || '').trim();
    const scheduledTime = (body.scheduledTime || '').trim();
    const servicePrice = Math.max(0, parseInt(body.servicePrice || '0', 10) || 0);
    const transportFee = Math.max(0, parseInt(body.transportFee || '0', 10) || 0);
    const dpAmount = Math.max(0, parseInt(body.dpAmount || '0', 10) || 0);
    const status = (body.status || existing.status || 'pending').trim();
    const serviceType: 'outlet' | 'booking' = body.serviceType === 'booking'
      ? 'booking'
      : (body.serviceType === 'outlet' ? 'outlet' : (((existing as any).serviceType === 'booking') ? 'booking' : 'outlet'));

    if (!customerName || !customerPhone) {
      return res.redirect(`/admin/services/${id}/edit?error=required`, 302);
    }

    const scheduleChanged = scheduledDate !== (existing.scheduledDate || '') || scheduledTime !== (existing.scheduledTime || '');
    if (scheduleChanged && (scheduledDate || scheduledTime)) {
      const { openTime, closeTime } = await this.getOperatingHours();
      if (scheduledTime && !this.isWithinOperatingHours(scheduledTime, openTime, closeTime)) {
        return res.redirect(`/admin/services/${id}/edit?error=outside_hours`, 302);
      }
      const nowWib = this.getNowWibParts();
      const reqMin = scheduledTime ? this.parseTimeMinutes(scheduledTime) : null;
      if ((scheduledDate && scheduledDate < nowWib.date) || (scheduledDate === nowWib.date && reqMin !== null && reqMin <= nowWib.minutes)) {
        return res.redirect(`/admin/services/${id}/edit?error=past_time`, 302);
      }
      if (serviceType === 'booking' && scheduledDate && scheduledTime && typeof this.serviceOrderService.isSlotBooked === 'function') {
        const taken = await this.serviceOrderService.isSlotBooked(scheduledDate, scheduledTime, id);
        if (taken) {
          return res.redirect(`/admin/services/${id}/edit?error=slot_taken`, 302);
        }
      }
    }

    let rawItems: Array<{ productId?: string; qty?: number }> = [];
    if (body.itemsJson) {
      try {
        const parsed = JSON.parse(body.itemsJson);
        if (Array.isArray(parsed)) rawItems = parsed;
      } catch {
        rawItems = [];
      }
    }

    const oldItems = Array.isArray(existing.items) ? existing.items : [];
    const oldItemMap = new Map<string, ServiceProductItem>();
    const oldQtyMap = new Map<string, number>();
    for (const item of oldItems) {
      if (!item.productId) continue;
      oldItemMap.set(item.productId, item);
      oldQtyMap.set(item.productId, (oldQtyMap.get(item.productId) || 0) + (item.qty || 1));
    }

    const newItems: ServiceProductItem[] = [];
    const newQtyMap = new Map<string, number>();
    for (const entry of rawItems) {
      if (!entry.productId) continue;
      const qty = Math.max(1, parseInt(String(entry.qty || '1'), 10) || 1);
      const prod = await this.productService.getById(entry.productId);
      const fallback = oldItemMap.get(entry.productId);
      if (!prod && !fallback) continue;

      const name = prod ? prod.name : fallback!.name;
      const price = prod ? prod.price : fallback!.price;
      newItems.push({
        productId: entry.productId,
        name,
        price,
        qty,
        subtotal: price * qty,
      });
      newQtyMap.set(entry.productId, (newQtyMap.get(entry.productId) || 0) + qty);
    }

    const itemsTotal = newItems.reduce((sum, item) => sum + item.subtotal, 0);
    if (status === 'completed' && servicePrice <= 0 && transportFee <= 0 && itemsTotal <= 0) {
      return res.redirect(`/admin/services/${id}/edit?error=price_required`, 302);
    }

    if (existing.status !== 'cancelled') {
      if (status === 'cancelled') {
        for (const [pid, oldQty] of oldQtyMap.entries()) {
          await this.serviceOrderService.restoreItemStock(pid, oldQty);
        }
      } else {
        const allProductIds = new Set<string>([...oldQtyMap.keys(), ...newQtyMap.keys()]);
        for (const pid of allProductIds) {
          const diff = (newQtyMap.get(pid) || 0) - (oldQtyMap.get(pid) || 0);
          if (diff > 0) {
            await this.productService.deductStock(pid, undefined, diff);
          } else if (diff < 0) {
            await this.serviceOrderService.restoreItemStock(pid, Math.abs(diff));
          }
        }
      }
    }

    const updated = await this.serviceOrderService.update(id, {
      customerName,
      customerPhone,
      machineType: machineType || null,
      customerAddress: customerAddress || undefined,
      customerLat: customerLat || undefined,
      customerLng: customerLng || undefined,
      serviceNotes: serviceNotes || undefined,
      scheduledDate: scheduledDate || null,
      scheduledTime: scheduledTime || null,
      serviceType,
      servicePrice,
      transportFee,
      dpAmount,
      items: newItems,
      status,
    });

    if (updated) {
      this.realtimeEvents?.emit({
        type: status === 'cancelled' ? 'service:cancelled' : 'order:updated',
        title: `Update Servis #${updated.invoiceNumber}`,
        body: `Status servis: ${status}`,
        url: `/admin/services/${updated.id}/edit`,
        meta: { serviceId: updated.id, status },
      });
    }

    if (updated && status !== existing.status && this.waGatewayService) {
      try {
        const storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
        await this.waGatewayService.notifyServiceStatusChanged?.(updated, status, {
          storeName,
          baseUrl: this.getBaseUrl(req),
        });
        if (status === 'cancelled') {
          await this.waGatewayService.notifyAdminServiceCancelled?.(updated, {
            storeName,
            cancelledBy: 'Admin',
          });
        }
      } catch (err) {
        console.warn('[admin-services] Failed to send WA service status notification:', err);
      }
    }

    return res.redirect(`/admin/services?tab=${serviceType}`, 302);
  }

  @Post('/:id/status')
  async updateStatus(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, string>) || {};
    if (body.status) {
      if (body.status === 'completed') {
        const existing = await this.serviceOrderService.getById(id);
        if (!existing || Number(existing.total || 0) <= 0) {
          return res.redirect(`/admin/services/${id}/edit?error=price_required`, 302);
        }
      }
      const updated = await this.serviceOrderService.updateStatus(id, body.status);
      if (updated) {
        this.realtimeEvents?.emit({
          type: body.status === 'cancelled' ? 'service:cancelled' : 'order:updated',
          title: `Status Servis #${updated.invoiceNumber}`,
          body: `Diubah menjadi ${body.status}`,
          url: `/admin/services/${updated.id}/edit`,
          meta: { serviceId: updated.id, status: body.status },
        });
      }
      if (updated && this.waGatewayService) {
        try {
          const storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
          await this.waGatewayService.notifyServiceStatusChanged?.(updated, body.status, {
            storeName,
            baseUrl: this.getBaseUrl(req),
          });
          if (body.status === 'cancelled') {
            await this.waGatewayService.notifyAdminServiceCancelled?.(updated, {
              storeName,
              cancelledBy: 'Admin',
            });
          }
        } catch (err) {
          console.warn('[admin-services] Failed to send WA service status notification:', err);
        }
      }
    }

    const referer = req.headers.referer;
    if (referer) {
      return res.redirect(referer, 302);
    }
    return res.redirect('/admin/services', 302);
  }

  @Post('/:id/delete')
  async deleteService(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    await this.serviceOrderService.delete(id);
    this.realtimeEvents?.emit({
      type: 'service:cancelled',
      title: 'Data Servis Dihapus',
      body: 'Jadwal servis diperbarui',
      url: '/admin/services',
      meta: { serviceId: id },
    });
    return res.redirect('/admin/services', 302);
  }
}
