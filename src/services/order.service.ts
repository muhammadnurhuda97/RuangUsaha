import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { db } from '../db';
import { orders, paymentConfirmations, products, productVariants, settings } from '../db/schema';
import { eq, desc, and, like, ilike, lt, sql, SQL } from 'drizzle-orm';
import { SettingsService } from './settings.service';
import { WhatsappGatewayService } from './whatsapp-gateway.service';

@Injectable()
export class OrderService implements OnModuleInit, OnModuleDestroy {
  private expiryTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Optional() private readonly settingsService?: SettingsService,
    @Optional() private readonly waGatewayService?: WhatsappGatewayService,
  ) {}

  onModuleInit() {
    if (process.env.VITEST) return;
    this.expireOverdueOrders().catch((err) => {
      console.warn('[order-expiry] Initial sweep failed:', err);
    });
    this.expiryTimer = setInterval(() => {
      this.expireOverdueOrders().catch((err) => {
        console.warn('[order-expiry] Periodic sweep failed:', err);
      });
    }, 5 * 60 * 1000);
    if (typeof (this.expiryTimer as any).unref === 'function') {
      (this.expiryTimer as any).unref();
    }
  }

  onModuleDestroy() {
    if (this.expiryTimer) {
      clearInterval(this.expiryTimer);
      this.expiryTimer = null;
    }
  }
  async list(opts: { search?: string; status?: string; page?: number; limit?: number } = {}) {
    const { search, status, page = 1, limit = 20 } = opts;
    const offset = (page - 1) * limit;

    const conditions: SQL[] = [];
    if (status) conditions.push(eq(orders.status, status as any));
    if (search && search.trim()) {
      const escaped = search.trim().replace(/[\\%_]/g, '\\$&');
      conditions.push(ilike(orders.orderNumber, `%${escaped}%`));
    }

    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const rows = await db.select()
      .from(orders)
      .where(where)
      .orderBy(desc(orders.createdAt))
      .limit(limit)
      .offset(offset);

    const [countResult] = await db.select({ count: sql<number>`count(*)` })
      .from(orders)
      .where(where);

    return {
      orders: rows,
      total: Number(countResult.count),
      pages: Math.ceil(Number(countResult.count) / limit),
      page,
    };
  }

  async getById(id: string) {
    const [order] = await db.select()
      .from(orders)
      .where(eq(orders.id, id))
      .limit(1);
    return order || null;
  }

  async generateOrderNumber(minNextSeq?: number): Promise<string> {
    const [prefixRow] = await db.select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, 'invoice_prefix'))
      .limit(1);
    const prefix = prefixRow?.value || 'INV';

    const today = new Date();
    const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '');
    const fullPrefix = `${prefix}/${dateStr}/`;

    const existingRows = await db.select({ orderNumber: orders.orderNumber })
      .from(orders)
      .where(like(orders.orderNumber, `${fullPrefix}%`));

    let maxSeq = 0;
    for (const row of existingRows) {
      const ord = String(row.orderNumber || '');
      if (!ord.startsWith(fullPrefix)) continue;
      const num = parseInt(ord.slice(fullPrefix.length), 10);
      if (Number.isFinite(num) && num > maxSeq) {
        maxSeq = num;
      }
    }

    const nextSeq = Math.max(maxSeq + 1, minNextSeq || 1);
    return `${fullPrefix}${String(nextSeq).padStart(3, '0')}`;
  }

  private isUniqueViolation(err: any, constraintHint?: string): boolean {
    const code = err?.code || err?.cause?.code;
    const msg = String(err?.message || err?.cause?.message || '');
    return code === '23505' || (constraintHint ? msg.includes(constraintHint) : false);
  }

  async create(data: {
    customerId?: string;
    paymentMethod: 'xendit' | 'manual_transfer' | 'whatsapp';
    subtotal: number;
    taxTotal: number;
    shippingCost: number;
    discountAmount?: number;
    total: number;
    status?: 'pending' | 'waiting_confirmation' | 'paid' | 'processing' | 'shipped' | 'completed' | 'cancelled' | 'expired';
    isDp?: boolean;
    dpAmount?: number;
    remainingAmount?: number;
    currency: string;
    items: unknown[];
    shippingAddress: Record<string, unknown>;
    courier?: string;
    courierService?: string;
    expiresInHours?: number;
    paymentInvoiceId?: string | null;
    paymentUrl?: string | null;
  }) {
    const hours = data.expiresInHours || 24;
    const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);
    const isDp = Boolean(data.isDp);
    const dpAmount = isDp ? Math.max(0, Number(data.dpAmount || 0)) : 0;
    const productNetTotal = Math.max(0, Number(data.total || 0) - Number(data.shippingCost || 0));
    const remainingAmount = isDp
      ? Math.max(0, Number(data.remainingAmount ?? (productNetTotal - dpAmount)))
      : 0;

    let minNextSeq = 1;
    for (let attempt = 0; attempt < 5; attempt++) {
      const orderNumber = await this.generateOrderNumber(minNextSeq);
      try {
        const [order] = await db.insert(orders).values({
          orderNumber,
          customerId: data.customerId || null,
          paymentMethod: data.paymentMethod,
          subtotal: data.subtotal,
          taxTotal: data.taxTotal,
          shippingCost: data.shippingCost,
          discountAmount: Math.max(0, Number(data.discountAmount || 0)),
          total: data.total,
          status: data.status || 'pending',
          isDp,
          dpAmount,
          remainingAmount,
          currency: data.currency,
          items: data.items,
          shippingAddress: data.shippingAddress,
          courier: data.courier || null,
          courierService: data.courierService || null,
          paymentInvoiceId: data.paymentInvoiceId || null,
          paymentUrl: data.paymentUrl || null,
          expiresAt,
        }).returning();

        return order;
      } catch (err) {
        if (attempt < 4 && this.isUniqueViolation(err, 'orders_order_number_unique')) {
          const parsed = parseInt(orderNumber.split('/').pop() || '0', 10);
          minNextSeq = Math.max(minNextSeq + 1, Number.isFinite(parsed) ? parsed + 1 : 2);
          continue;
        }
        throw err;
      }
    }

    throw new Error('Failed to generate unique order number');
  }

  async updateStatus(id: string, status: string) {
    const [order] = await db.update(orders)
      .set({ status: status as any, updatedAt: new Date() })
      .where(eq(orders.id, id))
      .returning();

    // Restore stock if cancelled or expired
    if (status === 'cancelled' || status === 'expired') {
      await this.restoreStock(order);
    }

    return order;
  }

  async setTracking(id: string, trackingNumber: string) {
    await db.update(orders)
      .set({ trackingNumber, updatedAt: new Date() })
      .where(eq(orders.id, id));
  }

  async delete(id: string): Promise<boolean> {
    const existing = await this.getById(id);
    if (!existing) return false;

    if (existing.status !== 'cancelled' && existing.status !== 'expired') {
      await this.restoreStock(existing);
    }

    this.waGatewayService?.cancelManualTransferReminder?.(id);
    await db.delete(paymentConfirmations).where(eq(paymentConfirmations.orderId, id));
    await db.delete(orders).where(eq(orders.id, id));
    return true;
  }

  async updatePaymentInfo(id: string, paymentInvoiceId: string, paymentUrl: string) {
    await db.update(orders)
      .set({ paymentInvoiceId, paymentUrl, updatedAt: new Date() })
      .where(eq(orders.id, id));
  }

  async checkExpiry(order: typeof orders.$inferSelect) {
    if (order.status === 'pending' && order.expiresAt < new Date()) {
      const updated = await this.updateStatus(order.id, 'expired');
      this.waGatewayService?.cancelManualTransferReminder?.(order.id);
      if (this.waGatewayService) {
        try {
          const storeName = (await this.settingsService?.get('store_name')) || 'RuangUsaha';
          await this.waGatewayService.notifyOrderStatusChanged?.(updated || order, 'expired', { storeName });
        } catch (err) {
          console.warn('[order-expiry] WA notification failed:', err);
        }
      }
      return updated;
    }
    return order;
  }

  /**
   * Auto-cancel orders still in `pending` past their 24h expiry (`expiresAt < now`).
   */
  async expireOverdueOrders(): Promise<number> {
    const overdue = await db.select()
      .from(orders)
      .where(and(eq(orders.status, 'pending'), lt(orders.expiresAt, new Date())));

    if (!Array.isArray(overdue) || overdue.length === 0) return 0;

    let storeName = 'RuangUsaha';
    if (this.waGatewayService && typeof this.settingsService?.get === 'function') {
      try {
        storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
      } catch {
        storeName = 'RuangUsaha';
      }
    }

    let cancelledCount = 0;
    for (const o of overdue) {
      const cancelled = await this.updateStatus(o.id, 'cancelled');
      this.waGatewayService?.cancelManualTransferReminder?.(o.id);
      if (this.waGatewayService) {
        try {
          await this.waGatewayService.notifyOrderStatusChanged?.(cancelled || o, 'expired', { storeName });
        } catch (err) {
          console.warn('[order-expiry] Failed to send WA auto-cancel notification:', err);
        }
      }
      cancelledCount += 1;
    }
    return cancelledCount;
  }

  private async restoreStock(order: typeof orders.$inferSelect) {
    const items = order.items as Array<{ productId?: string; variantId?: string; qty: number }>;
    for (const item of items) {
      if (item.variantId) {
        await db.update(productVariants)
          .set({ stock: sql`${productVariants.stock} + ${item.qty}` })
          .where(eq(productVariants.id, item.variantId));
      } else if (item.productId) {
        await db.update(products)
          .set({ stock: sql`${products.stock} + ${item.qty}` })
          .where(eq(products.id, item.productId));
      }
    }
  }

  /** Get orders by customer ID */
  async listByCustomer(customerId: string, opts: { page?: number; limit?: number } = {}) {
    const { page = 1, limit = 20 } = opts;
    const offset = (page - 1) * limit;

    const rows = await db.select()
      .from(orders)
      .where(eq(orders.customerId, customerId))
      .orderBy(desc(orders.createdAt))
      .limit(limit)
      .offset(offset);

    const [countResult] = await db.select({ count: sql<number>`count(*)` })
      .from(orders)
      .where(eq(orders.customerId, customerId));

    return {
      orders: rows,
      total: Number(countResult.count),
      pages: Math.ceil(Number(countResult.count) / limit),
      page,
    };
  }

  async applyAdminDiscount(id: string, rawDiscount: number) {
    const existing = await this.getById(id);
    if (!existing) return null;

    const grossTotal = Math.max(
      0,
      Number(existing.subtotal || 0) + Number(existing.taxTotal || 0) + Number(existing.shippingCost || 0),
    );
    const discountAmount = Math.max(0, Math.min(grossTotal, Math.round(Number(rawDiscount) || 0)));
    const total = Math.max(0, grossTotal - discountAmount);
    const updateValues: Record<string, unknown> = {
      discountAmount,
      total,
      updatedAt: new Date(),
    };
    if ((existing as any).isDp && Number((existing as any).dpAmount || 0) > 0) {
      if ((existing as any).dpSettled) {
        updateValues.remainingAmount = 0;
      } else {
        const productNetTotal = Math.max(0, total - Number(existing.shippingCost || 0));
        updateValues.remainingAmount = Math.max(0, productNetTotal - Number((existing as any).dpAmount || 0));
      }
    }

    const [updated] = await db.update(orders)
      .set(updateValues)
      .where(eq(orders.id, id))
      .returning();

    return updated || null;
  }

  async settleDp(id: string) {
    const [updated] = await db.update(orders)
      .set({
        dpSettled: true,
        dpSettledAt: new Date(),
        remainingAmount: 0,
        updatedAt: new Date(),
      })
      .where(eq(orders.id, id))
      .returning();
    return updated || null;
  }

}
