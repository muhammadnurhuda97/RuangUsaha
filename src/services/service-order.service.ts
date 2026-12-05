import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { db } from '../db';
import { serviceOrders, products, type ServiceProductItem } from '../db/schema';
import { eq, ne, desc, and, or, like, ilike, inArray, isNotNull, isNull, sql, SQL } from 'drizzle-orm';
import { SettingsService } from './settings.service';
import { WhatsappGatewayService } from './whatsapp-gateway.service';

@Injectable()
export class ServiceOrderService implements OnModuleInit, OnModuleDestroy {
  private reminderTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Optional() private readonly settingsService?: SettingsService,
    @Optional() private readonly waGatewayService?: WhatsappGatewayService,
  ) {}

  onModuleInit() {
    if (process.env.VITEST) return;
    this.sendUpcomingAdminReminders().catch((err) => {
      console.warn('[service-reminder] Initial sweep failed:', err);
    });
    this.reminderTimer = setInterval(() => {
      this.sendUpcomingAdminReminders().catch((err) => {
        console.warn('[service-reminder] Periodic sweep failed:', err);
      });
    }, 60 * 1000);
    if (typeof (this.reminderTimer as any).unref === 'function') {
      (this.reminderTimer as any).unref();
    }
  }

  onModuleDestroy() {
    if (this.reminderTimer) {
      clearInterval(this.reminderTimer);
      this.reminderTimer = null;
    }
  }
  async list(opts: { search?: string; status?: string; serviceType?: 'outlet' | 'booking'; page?: number; limit?: number } = {}) {
    const { search, status, serviceType, page = 1, limit = 20 } = opts;
    const offset = (page - 1) * limit;

    const conditions: SQL[] = [];
    if (status) conditions.push(eq(serviceOrders.status, status as any));
    if (serviceType) conditions.push(eq(serviceOrders.serviceType, serviceType));
    if (search) {
      const pattern = `%${search}%`;
      const searchCond = or(
        ilike(serviceOrders.invoiceNumber, pattern),
        ilike(serviceOrders.customerName, pattern),
        ilike(serviceOrders.customerPhone, pattern),
      );
      if (searchCond) conditions.push(searchCond);
    }

    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const rows = await db.select()
      .from(serviceOrders)
      .where(where)
      .orderBy(desc(serviceOrders.createdAt))
      .limit(limit)
      .offset(offset);

    const [countResult] = await db.select({ count: sql<number>`count(*)` })
      .from(serviceOrders)
      .where(where);

    return {
      services: rows,
      total: Number(countResult.count),
      pages: Math.ceil(Number(countResult.count) / limit),
      page,
    };
  }

  normalizePhoneDigits(raw?: string | null): string {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('0')) return `62${digits.slice(1)}`;
    if (digits.startsWith('620')) return `62${digits.slice(3)}`;
    if (digits.startsWith('8')) return `62${digits}`;
    return digits;
  }

  async listByCustomerPhone(phone?: string | null) {
    const target = this.normalizePhoneDigits(phone);
    if (!target) return [];

    const rows = await db.select()
      .from(serviceOrders)
      .orderBy(desc(serviceOrders.createdAt))
      .limit(200);

    return rows.filter((row) => this.normalizePhoneDigits(row.customerPhone) === target);
  }

  async getById(id: string) {
    const [row] = await db.select()
      .from(serviceOrders)
      .where(eq(serviceOrders.id, id))
      .limit(1);
    return row || null;
  }

  async getByInvoiceNumber(invoiceNumber: string) {
    const [row] = await db.select()
      .from(serviceOrders)
      .where(eq(serviceOrders.invoiceNumber, invoiceNumber))
      .limit(1);
    return row || null;
  }

  async generateInvoiceNumber(minNextSeq?: number): Promise<string> {
    const today = new Date();
    const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '');
    const prefix = `SRV-${dateStr}-`;

    const existingRows = await db.select({ invoiceNumber: serviceOrders.invoiceNumber })
      .from(serviceOrders)
      .where(like(serviceOrders.invoiceNumber, `${prefix}%`));

    let maxSeq = 0;
    for (const row of existingRows) {
      const inv = String(row.invoiceNumber || '');
      if (!inv.startsWith(prefix)) continue;
      const num = parseInt(inv.slice(prefix.length), 10);
      if (Number.isFinite(num) && num > maxSeq) {
        maxSeq = num;
      }
    }

    const nextSeq = Math.max(maxSeq + 1, minNextSeq || 1);
    return `${prefix}${String(nextSeq).padStart(3, '0')}`;
  }

  private isUniqueViolation(err: any, constraintHint?: string): boolean {
    const code = err?.code || err?.cause?.code;
    const msg = String(err?.message || err?.cause?.message || '');
    return code === '23505' || (constraintHint ? msg.includes(constraintHint) : false);
  }

  async create(data: {
    customerName: string;
    customerPhone: string;
    machineType?: string | null;
    customerAddress?: string;
    customerLat?: string | null;
    customerLng?: string | null;
    serviceNotes?: string;
    scheduledDate?: string | null;
    scheduledTime?: string | null;
    serviceType?: 'outlet' | 'booking';
    servicePrice: number;
    transportFee?: number;
    dpAmount?: number;
    status?: 'pending' | 'in_progress' | 'completed';
    items: ServiceProductItem[];
  }) {
    const servicePrice = Math.max(0, Math.round(data.servicePrice || 0));
    const transportFee = Math.max(0, Math.round(data.transportFee || 0));
    const items = (data.items || []).map((item) => {
      const qty = Math.max(1, Math.round(item.qty || 1));
      const price = Math.max(0, Math.round(item.price || 0));
      return {
        productId: item.productId,
        name: item.name,
        price,
        qty,
        subtotal: price * qty,
      };
    });

    const productsTotal = items.reduce((sum, item) => sum + item.price * item.qty, 0);
    const subtotal = servicePrice + transportFee + productsTotal;
    const total = subtotal;
    const dpAmount = Math.max(0, Math.round(data.dpAmount || 0));
    const remainingAmount = Math.max(0, total - dpAmount);

    let minNextSeq = 1;
    for (let attempt = 0; attempt < 5; attempt++) {
      const invoiceNumber = await this.generateInvoiceNumber(minNextSeq);
      try {
        const [created] = await db.insert(serviceOrders).values({
          invoiceNumber,
          customerName: data.customerName,
          customerPhone: data.customerPhone,
          machineType: data.machineType ? String(data.machineType).trim() || null : null,
          customerAddress: data.customerAddress || null,
          customerLat: data.customerLat ? String(data.customerLat).trim() || null : null,
          customerLng: data.customerLng ? String(data.customerLng).trim() || null : null,
          serviceNotes: data.serviceNotes || null,
          scheduledDate: data.scheduledDate ? String(data.scheduledDate).trim() || null : null,
          scheduledTime: data.scheduledTime ? String(data.scheduledTime).trim() || null : null,
          serviceType: data.serviceType === 'booking' ? 'booking' : 'outlet',
          servicePrice,
          transportFee,
          items,
          subtotal,
          dpAmount,
          remainingAmount,
          total,
          status: data.status || 'pending',
        }).returning();

        return created;
      } catch (err) {
        if (attempt < 4 && this.isUniqueViolation(err, 'service_orders_invoice_number_unique')) {
          const parsed = parseInt(invoiceNumber.split('-').pop() || '0', 10);
          minNextSeq = Math.max(minNextSeq + 1, Number.isFinite(parsed) ? parsed + 1 : 2);
          continue;
        }
        throw err;
      }
    }

    throw new Error('Failed to generate unique service invoice number');
  }

  async update(
    id: string,
    data: {
      customerName: string;
      customerPhone: string;
      machineType?: string | null;
      customerAddress?: string;
      customerLat?: string | null;
      customerLng?: string | null;
      serviceNotes?: string;
      scheduledDate?: string | null;
      scheduledTime?: string | null;
      serviceType?: 'outlet' | 'booking';
      servicePrice: number;
      transportFee?: number;
      dpAmount?: number;
      items: ServiceProductItem[];
      status?: string;
    },
  ) {
    const existing = await this.getById(id);
    if (!existing) return null;

    const servicePrice = Math.max(0, Math.round(data.servicePrice || 0));
    const transportFee = data.transportFee !== undefined
      ? Math.max(0, Math.round(data.transportFee || 0))
      : Math.max(0, Number((existing as any).transportFee || 0));
    const items = (data.items || []).map((item) => {
      const qty = Math.max(1, Math.round(item.qty || 1));
      const price = Math.max(0, Math.round(item.price || 0));
      return {
        productId: item.productId,
        name: item.name,
        price,
        qty,
        subtotal: price * qty,
      };
    });

    const productsTotal = items.reduce((sum, item) => sum + item.price * item.qty, 0);
    const subtotal = servicePrice + transportFee + productsTotal;
    const discountAmount = Math.min(subtotal, Math.max(0, Number((existing as any).discountAmount || 0)));
    const total = Math.max(0, subtotal - discountAmount);
    const dpAmount = data.dpAmount !== undefined
      ? Math.max(0, Math.round(data.dpAmount || 0))
      : Math.max(0, Number((existing as any).dpAmount || 0));
    const remainingAmount = Math.max(0, total - dpAmount);

    const nextScheduledDate = data.scheduledDate !== undefined
      ? (data.scheduledDate ? String(data.scheduledDate).trim() || null : null)
      : (existing as any).scheduledDate ?? null;
    const nextScheduledTime = data.scheduledTime !== undefined
      ? (data.scheduledTime ? String(data.scheduledTime).trim() || null : null)
      : (existing as any).scheduledTime ?? null;
    const scheduleChanged = nextScheduledDate !== ((existing as any).scheduledDate ?? null)
      || nextScheduledTime !== ((existing as any).scheduledTime ?? null);

    const [updated] = await db.update(serviceOrders)
      .set({
        customerName: data.customerName,
        customerPhone: data.customerPhone,
        machineType: data.machineType !== undefined
          ? (data.machineType ? String(data.machineType).trim() || null : null)
          : (existing as any).machineType ?? null,
        customerAddress: data.customerAddress || null,
        customerLat: data.customerLat !== undefined
          ? (data.customerLat ? String(data.customerLat).trim() || null : null)
          : (existing as any).customerLat ?? null,
        customerLng: data.customerLng !== undefined
          ? (data.customerLng ? String(data.customerLng).trim() || null : null)
          : (existing as any).customerLng ?? null,
        serviceNotes: data.serviceNotes || null,
        scheduledDate: nextScheduledDate,
        scheduledTime: nextScheduledTime,
        reminderSentAt: scheduleChanged ? null : ((existing as any).reminderSentAt ?? null),
        serviceType: data.serviceType
          ? (data.serviceType === 'booking' ? 'booking' : 'outlet')
          : ((existing as any).serviceType || 'outlet'),
        servicePrice,
        transportFee,
        items,
        subtotal,
        discountAmount,
        dpAmount,
        remainingAmount,
        total,
        status: (data.status || existing.status) as any,
        updatedAt: new Date(),
      })
      .where(eq(serviceOrders.id, id))
      .returning();

    return updated;
  }

  async applyAdminDiscount(id: string, rawDiscount: number) {
    const existing = await this.getById(id);
    if (!existing) return null;

    const grossTotal = Math.max(0, Number(existing.subtotal || 0));
    const discountAmount = Math.max(0, Math.min(grossTotal, Math.round(Number(rawDiscount) || 0)));
    const total = Math.max(0, grossTotal - discountAmount);
    const dpAmount = Math.max(0, Number((existing as any).dpAmount || 0));
    const remainingAmount = Math.max(0, total - dpAmount);

    const [updated] = await db.update(serviceOrders)
      .set({
        discountAmount,
        total,
        remainingAmount,
        updatedAt: new Date(),
      })
      .where(eq(serviceOrders.id, id))
      .returning();

    return updated || null;
  }

  async restoreItemStock(productId: string, qty: number) {
    if (productId && qty > 0) {
      await db.update(products)
        .set({ stock: sql`${products.stock} + ${qty}` })
        .where(eq(products.id, productId));
    }
  }

  async updateStatus(id: string, status: string) {
    const existing = await this.getById(id);
    if (!existing) return null;

    const [updated] = await db.update(serviceOrders)
      .set({ status: status as any, updatedAt: new Date() })
      .where(eq(serviceOrders.id, id))
      .returning();

    if (status === 'cancelled' && existing.status !== 'cancelled') {
      await this.restoreStock(existing);
    }

    return updated;
  }

  async delete(id: string) {
    await db.delete(serviceOrders).where(eq(serviceOrders.id, id));
  }

  normalizePhone(phone: string): string {
    let digits = (phone || '').replace(/\D/g, '');
    if (digits.startsWith('0')) {
      digits = '62' + digits.slice(1);
    }
    return digits;
  }

  buildWhatsAppInvoiceUrl(
    service: typeof serviceOrders.$inferSelect,
    invoiceUrl: string,
    storeName = 'RuangUsaha',
  ): string {
    const cleanPhone = this.normalizePhone(service.customerPhone);
    const formatRp = (n: number) => 'Rp ' + new Intl.NumberFormat('id-ID').format(n || 0);
    const items = (service.items || []) as ServiceProductItem[];

    const lines: string[] = [
      `Halo *${service.customerName}*, berikut rincian invoice layanan service dari *${storeName}*:`,
      '',
      `No. Invoice: *#${service.invoiceNumber}*`,
    ];

    if (service.serviceNotes) {
      lines.push(`Keterangan: ${service.serviceNotes}`);
    }

    lines.push('');
    lines.push(`• Biaya Service: ${formatRp(service.servicePrice)}`);
    const transportFee = Math.max(0, Number((service as any).transportFee || 0));
    if (transportFee > 0) {
      lines.push(`• Biaya Transportasi: ${formatRp(transportFee)}`);
    }

    if (items.length > 0) {
      lines.push('• Additional Product / Sparepart:');
      for (const item of items) {
        lines.push(`  - ${item.name} (${item.qty}x @ ${formatRp(item.price)}) = ${formatRp(item.subtotal)}`);
      }
    }

    lines.push('');
    lines.push(`Sub Total: ${formatRp(service.subtotal)}`);
    lines.push(`*Total: ${formatRp(service.total)}*`);
    const svcDp = Math.max(0, Number((service as any).dpAmount || 0));
    if (svcDp > 0) {
      const svcRemain = Math.max(0, Number(service.total || 0) - svcDp);
      lines.push(`• DP (Dibayar): ${formatRp(svcDp)}`);
      lines.push(`*Sisa / Kurang: ${formatRp(svcRemain)}*`);
    }
    lines.push('');
    lines.push(`Lihat detail invoice di sini:`);
    lines.push(invoiceUrl);

    const text = encodeURIComponent(lines.join('\n'));
    return cleanPhone ? `https://wa.me/${cleanPhone}?text=${text}` : `https://wa.me/?text=${text}`;
  }

  async countByType(): Promise<{ outlet: number; booking: number }> {
    const rows = await db.select({
      serviceType: serviceOrders.serviceType,
      count: sql<number>`count(*)`,
    })
      .from(serviceOrders)
      .groupBy(serviceOrders.serviceType);

    let outlet = 0;
    let booking = 0;
    for (const row of rows) {
      if (row.serviceType === 'booking') booking = Number(row.count || 0);
      else outlet += Number(row.count || 0);
    }
    return { outlet, booking };
  }

  async getBookedSlotsByMonth(monthPrefix: string): Promise<Record<string, string[]>> {
    const cleanMonth = String(monthPrefix || '').trim();
    if (!/^\d{4}-\d{2}$/.test(cleanMonth)) return {};
    const rows = await db.select({
      scheduledDate: serviceOrders.scheduledDate,
      scheduledTime: serviceOrders.scheduledTime,
    })
      .from(serviceOrders)
      .where(and(
        like(serviceOrders.scheduledDate, `${cleanMonth}-%`),
        inArray(serviceOrders.status, ['pending', 'in_progress']),
      ));

    const map: Record<string, string[]> = {};
    for (const row of rows) {
      if (!row.scheduledDate || !row.scheduledTime) continue;
      if (!map[row.scheduledDate]) map[row.scheduledDate] = [];
      if (!map[row.scheduledDate].includes(row.scheduledTime)) {
        map[row.scheduledDate].push(row.scheduledTime);
      }
    }
    for (const key of Object.keys(map)) {
      map[key].sort();
    }
    return map;
  }

  private parseTimeToMinutes(raw?: string | null): number | null {
    const m = /^(\d{2}):(\d{2})$/.exec(String(raw || '').trim());
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return hh * 60 + mm;
  }

  async isSlotBooked(
    scheduledDate: string,
    scheduledTime: string,
    excludeId?: string,
    durationMinutes = 60,
  ): Promise<boolean> {
    const d = String(scheduledDate || '').trim();
    const t = String(scheduledTime || '').trim();
    if (!d || !t) return false;
    const conditions: SQL[] = [
      eq(serviceOrders.scheduledDate, d),
      inArray(serviceOrders.status, ['pending', 'in_progress']),
    ];
    if (excludeId) {
      conditions.push(ne(serviceOrders.id, excludeId));
    }
    const rows = await db.select({
      id: serviceOrders.id,
      scheduledTime: serviceOrders.scheduledTime,
    })
      .from(serviceOrders)
      .where(and(...conditions));

    const reqMin = this.parseTimeToMinutes(t);
    for (const row of rows) {
      const existingTime = String(row.scheduledTime || '').trim();
      if (!existingTime) continue;
      if (existingTime === t) return true;
      const existingMin = this.parseTimeToMinutes(existingTime);
      if (reqMin !== null && existingMin !== null && Math.abs(reqMin - existingMin) < durationMinutes) {
        return true;
      }
    }
    return false;
  }

  async sendUpcomingAdminReminders(now = new Date()): Promise<number> {
    if (!this.waGatewayService || typeof this.waGatewayService.notifyAdminServiceReminder !== 'function') {
      return 0;
    }

    const candidates = await db.select()
      .from(serviceOrders)
      .where(and(
        isNotNull(serviceOrders.scheduledDate),
        isNotNull(serviceOrders.scheduledTime),
        isNull(serviceOrders.reminderSentAt),
        inArray(serviceOrders.status, ['pending', 'in_progress']),
      ));

    if (!candidates.length) return 0;

    const storeName = this.settingsService
      ? ((await this.settingsService.get('store_name')) || 'RuangUsaha')
      : 'RuangUsaha';

    let sentCount = 0;
    for (const svc of candidates) {
      if (!svc.scheduledDate || !svc.scheduledTime) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(svc.scheduledDate) || !/^\d{2}:\d{2}$/.test(svc.scheduledTime)) continue;
      const targetMs = Date.parse(`${svc.scheduledDate}T${svc.scheduledTime}:00+07:00`);
      if (Number.isNaN(targetMs)) continue;

      const diffMinutes = (targetMs - now.getTime()) / 60000;
      if (diffMinutes > 0 && diffMinutes <= 60) {
        const logTime = new Intl.DateTimeFormat('sv-SE', {
          timeZone: 'Asia/Jakarta',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }).format(now) + ' WIB';
        try {
          const res = await this.waGatewayService.notifyAdminServiceReminder(svc, {
            storeName,
            minutesLeft: Math.max(1, Math.round(diffMinutes)),
          });
          if (res?.ok) {
            await db.update(serviceOrders)
              .set({ reminderSentAt: new Date() })
              .where(eq(serviceOrders.id, svc.id));
            console.log(`[${logTime}] [service-reminder] Sent reminder for ${svc.invoiceNumber} (${svc.scheduledDate} ${svc.scheduledTime} WIB): ${res.message}`);
            sentCount++;
          } else {
            console.warn(`[${logTime}] [service-reminder] Reminder not sent for ${svc.invoiceNumber} (${svc.scheduledDate} ${svc.scheduledTime} WIB): ${res?.message || 'unknown'}`);
          }
        } catch (err) {
          console.warn(`[${logTime}] [service-reminder] Failed to send reminder for ${svc.invoiceNumber} (${svc.scheduledDate} ${svc.scheduledTime} WIB):`, err);
        }
      }
    }

    return sentCount;
  }

  async getDashboardSummary(limit = 12) {
    const wibNow = new Date(Date.now() + 7 * 3600 * 1000);
    const todayIso = wibNow.toISOString().slice(0, 10);

    const activeRows = await db.select()
      .from(serviceOrders)
      .where(inArray(serviceOrders.status, ['pending', 'in_progress']))
      .orderBy(desc(serviceOrders.createdAt));

    const bookings = activeRows.filter((r) => r.serviceType === 'booking');
    const outletActiveCount = activeRows.length - bookings.length;

    bookings.sort((a, b) => {
      const da = a.scheduledDate || '9999-99-99';
      const dbDate = b.scheduledDate || '9999-99-99';
      if (da !== dbDate) return da.localeCompare(dbDate);
      const ta = a.scheduledTime || '99:99';
      const tb = b.scheduledTime || '99:99';
      if (ta !== tb) return ta.localeCompare(tb);
      return (b.createdAt ? new Date(b.createdAt).getTime() : 0) - (a.createdAt ? new Date(a.createdAt).getTime() : 0);
    });

    const todayBookingCount = bookings.filter((b) => b.scheduledDate === todayIso).length;

    return {
      todayIso,
      bookingActiveCount: bookings.length,
      outletActiveCount,
      todayBookingCount,
      upcomingBookings: bookings.slice(0, Math.max(1, limit)).map((b) => ({
        id: b.id,
        invoiceNumber: b.invoiceNumber,
        customerName: b.customerName,
        customerPhone: b.customerPhone,
        machineType: b.machineType,
        customerAddress: b.customerAddress,
        customerLat: b.customerLat,
        customerLng: b.customerLng,
        scheduledDate: b.scheduledDate,
        scheduledTime: b.scheduledTime,
        status: b.status,
        serviceNotes: b.serviceNotes,
      })),
    };
  }

  private async restoreStock(service: typeof serviceOrders.$inferSelect) {
    const items = (service.items || []) as ServiceProductItem[];
    for (const item of items) {
      if (item.productId && item.qty > 0) {
        await db.update(products)
          .set({ stock: sql`${products.stock} + ${item.qty}` })
          .where(eq(products.id, item.productId));
      }
    }
  }
}
