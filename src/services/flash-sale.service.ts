import { Injectable } from '@nestjs/common';
import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { db } from '../db';
import { flashSales, type FlashSaleItemConfig } from '../db/schema';

export type FlashSaleDiscountType = 'percent' | 'fixed';

export interface ActiveFlashSaleRule {
  flashSaleId: string;
  eventName: string;
  discountType: FlashSaleDiscountType;
  discountValue: number;
  customFlashPrice: number | null;
  startsAt: Date;
  endsAt: Date;
}

export interface ComputedFlashSale {
  flashSaleId: string;
  eventName: string;
  originalPrice: number;
  finalPrice: number;
  discountPercent: number;
  endsAt: Date;
}

export type FlashSaleStatus = 'active' | 'scheduled' | 'ended' | 'inactive';

/**
 * Compute discounted price for a single product under a flash sale rule.
 * Returns null if the rule produces no effective price reduction.
 */
export function computeFlashSalePrice(
  basePrice: number,
  rule: ActiveFlashSaleRule,
): ComputedFlashSale | null {
  const original = Math.max(0, Math.round(Number(basePrice) || 0));
  if (original <= 0) return null;

  let finalPrice = original;
  if (rule.customFlashPrice != null && Number.isFinite(rule.customFlashPrice) && rule.customFlashPrice >= 0) {
    finalPrice = Math.round(rule.customFlashPrice);
  } else if (rule.discountType === 'percent') {
    const pct = Math.min(100, Math.max(0, Number(rule.discountValue) || 0));
    finalPrice = Math.max(0, Math.round(original * (1 - pct / 100)));
  } else {
    const cut = Math.max(0, Math.round(Number(rule.discountValue) || 0));
    finalPrice = Math.max(0, original - cut);
  }

  if (finalPrice >= original) return null;

  const discountPercent = Math.max(1, Math.round(((original - finalPrice) / original) * 100));
  return {
    flashSaleId: rule.flashSaleId,
    eventName: rule.eventName,
    originalPrice: original,
    finalPrice,
    discountPercent,
    endsAt: rule.endsAt,
  };
}

/**
 * Determine current lifecycle status of a flash sale event.
 */
export function getFlashSaleStatus(
  sale: { isActive: boolean; startsAt: Date; endsAt: Date },
  now: Date = new Date(),
): FlashSaleStatus {
  if (!sale.isActive) return 'inactive';
  const start = new Date(sale.startsAt).getTime();
  const end = new Date(sale.endsAt).getTime();
  const current = now.getTime();
  if (current < start) return 'scheduled';
  if (current > end) return 'ended';
  return 'active';
}

@Injectable()
export class FlashSaleService {
  async list() {
    return db.select().from(flashSales).orderBy(desc(flashSales.startsAt), desc(flashSales.createdAt));
  }

  async getById(id: string) {
    const rows = await db.select().from(flashSales).where(eq(flashSales.id, id));
    return rows[0] || null;
  }

  async create(data: {
    name: string;
    description?: string | null;
    discountType: FlashSaleDiscountType;
    discountValue: number;
    startsAt: Date;
    endsAt: Date;
    isActive: boolean;
    items: FlashSaleItemConfig[];
  }) {
    const [created] = await db
      .insert(flashSales)
      .values({
        name: data.name,
        description: data.description || null,
        discountType: data.discountType,
        discountValue: data.discountValue,
        startsAt: data.startsAt,
        endsAt: data.endsAt,
        isActive: data.isActive,
        items: data.items,
      })
      .returning();
    return created;
  }

  async update(
    id: string,
    data: {
      name: string;
      description?: string | null;
      discountType: FlashSaleDiscountType;
      discountValue: number;
      startsAt: Date;
      endsAt: Date;
      isActive: boolean;
      items: FlashSaleItemConfig[];
    },
  ) {
    const [updated] = await db
      .update(flashSales)
      .set({
        name: data.name,
        description: data.description || null,
        discountType: data.discountType,
        discountValue: data.discountValue,
        startsAt: data.startsAt,
        endsAt: data.endsAt,
        isActive: data.isActive,
        items: data.items,
        updatedAt: new Date(),
      })
      .where(eq(flashSales.id, id))
      .returning();
    return updated || null;
  }

  async toggleActive(id: string) {
    const existing = await this.getById(id);
    if (!existing) return null;
    const [updated] = await db
      .update(flashSales)
      .set({ isActive: !existing.isActive, updatedAt: new Date() })
      .where(eq(flashSales.id, id))
      .returning();
    return updated || null;
  }

  async delete(id: string) {
    await db.delete(flashSales).where(eq(flashSales.id, id));
  }

  async getActiveSales(now: Date = new Date()) {
    return db
      .select()
      .from(flashSales)
      .where(and(eq(flashSales.isActive, true), lte(flashSales.startsAt, now), gte(flashSales.endsAt, now)));
  }

  async getActiveRulesByProduct(now: Date = new Date()): Promise<Map<string, ActiveFlashSaleRule[]>> {
    const activeSales = await this.getActiveSales(now);
    const map = new Map<string, ActiveFlashSaleRule[]>();

    for (const sale of activeSales) {
      const items = Array.isArray(sale.items) ? sale.items : [];
      const discountType: FlashSaleDiscountType = sale.discountType === 'fixed' ? 'fixed' : 'percent';
      for (const item of items) {
        if (!item?.productId) continue;
        const rule: ActiveFlashSaleRule = {
          flashSaleId: sale.id,
          eventName: sale.name,
          discountType,
          discountValue: sale.discountValue,
          customFlashPrice: item.flashPrice != null ? Number(item.flashPrice) : null,
          startsAt: new Date(sale.startsAt),
          endsAt: new Date(sale.endsAt),
        };
        const existing = map.get(item.productId);
        if (existing) {
          existing.push(rule);
        } else {
          map.set(item.productId, [rule]);
        }
      }
    }

    return map;
  }

  resolveBestFlashSale(
    productId: string,
    basePrice: number,
    rulesMap: Map<string, ActiveFlashSaleRule[]>,
  ): ComputedFlashSale | null {
    const rules = rulesMap.get(productId);
    if (!rules || rules.length === 0) return null;

    let best: ComputedFlashSale | null = null;
    for (const rule of rules) {
      const candidate = computeFlashSalePrice(basePrice, rule);
      if (!candidate) continue;
      if (!best || candidate.finalPrice < best.finalPrice) {
        best = candidate;
      }
    }
    return best;
  }
}
