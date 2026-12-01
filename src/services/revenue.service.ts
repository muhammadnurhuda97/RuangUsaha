import { Injectable } from '@nestjs/common';
import { db } from '../db';
import { orders, serviceOrders, type ServiceProductItem } from '../db/schema';
import { and, sql } from 'drizzle-orm';

const VALID_STATUSES = ['pending', 'waiting_confirmation', 'paid', 'processing', 'shipped', 'completed', 'cancelled', 'expired'];

export interface RevenueStats {
  totalRevenue: number;
  productRevenue: number;
  orderProductRevenue: number;
  servicePartsRevenue: number;
  serviceRevenue: number;
  totalOrders: number;
  totalServices: number;
  totalTransactions: number;
  avgOrderValue: number;
}

@Injectable()
export class RevenueService {
  private getSince(period: 'daily' | 'weekly' | 'monthly' | 'yearly'): Date {
    const now = new Date();
    switch (period) {
      case 'daily': return new Date(now.getFullYear(), now.getMonth(), now.getDate());
      case 'weekly': return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      case 'monthly': return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      case 'yearly': return new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
    }
  }

  private getMonthBounds(month?: string | null): { start: Date; end: Date } | null {
    const clean = String(month || '').trim();
    const m = /^(\d{4})-(\d{2})$/.exec(clean);
    if (!m) return null;
    const year = Number(m[1]);
    const mon = Number(m[2]);
    if (mon < 1 || mon > 12) return null;
    const start = new Date(`${m[1]}-${m[2]}-01T00:00:00+07:00`);
    const nextYear = mon === 12 ? year + 1 : year;
    const nextMon = mon === 12 ? 1 : mon + 1;
    const end = new Date(`${nextYear}-${String(nextMon).padStart(2, '0')}-01T00:00:00+07:00`);
    return { start, end };
  }

  async getRevenueStats(period: 'daily' | 'weekly' | 'monthly' | 'yearly', month?: string): Promise<RevenueStats> {
    const bounds = this.getMonthBounds(month);
    const since = bounds ? bounds.start : this.getSince(period);

    const orderDateCond = bounds
      ? and(sql`${orders.createdAt} >= ${bounds.start}`, sql`${orders.createdAt} < ${bounds.end}`)
      : sql`${orders.createdAt} >= ${since}`;

    const [orderResult] = await db.select({
      totalRevenue: sql<number>`coalesce(sum(CASE WHEN ${orders.isDp} = true AND ${orders.dpSettled} = false THEN ${orders.dpAmount} ELSE ${orders.total} END), 0)`,
      totalOrders: sql<number>`count(*)`,
    })
      .from(orders)
      .where(and(
        orderDateCond,
        sql`${orders.status} IN ('paid', 'processing', 'shipped', 'completed')`,
      ));

    const orderProductRevenue = Number(orderResult?.totalRevenue || 0);
    const totalOrders = Number(orderResult?.totalOrders || 0);

    const serviceDateCond = bounds
      ? and(sql`${serviceOrders.createdAt} >= ${bounds.start}`, sql`${serviceOrders.createdAt} < ${bounds.end}`)
      : sql`${serviceOrders.createdAt} >= ${since}`;

    const serviceRows = await db.select({
      servicePrice: serviceOrders.servicePrice,
      items: serviceOrders.items,
      subtotal: serviceOrders.subtotal,
      discountAmount: serviceOrders.discountAmount,
      total: serviceOrders.total,
    })
      .from(serviceOrders)
      .where(and(
        serviceDateCond,
        sql`${serviceOrders.status} IN ('completed', 'paid')`,
      ));

    let serviceRevenue = 0;
    let servicePartsRevenue = 0;
    let totalServices = 0;

    for (const row of serviceRows || []) {
      if (
        row.servicePrice === undefined
        && row.items === undefined
        && row.total === undefined
      ) {
        continue;
      }

      const rawServiceFee = Math.max(0, Number(row.servicePrice || 0));
      const itemsArr: ServiceProductItem[] = Array.isArray(row.items) ? row.items : [];
      const rawParts = itemsArr.reduce((acc, item) => {
        const line = item?.subtotal ?? (Number(item?.price || 0) * Number(item?.qty || 1));
        return acc + Math.max(0, Number(line || 0));
      }, 0);

      const rawSum = rawServiceFee + rawParts;
      const discount = Math.max(0, Number(row.discountAmount || 0));
      const netTotal = row.total !== undefined && row.total !== null
        ? Math.max(0, Number(row.total))
        : Math.max(0, rawSum - discount);

      let netServiceFee = 0;
      let netParts = 0;

      if (rawSum <= 0) {
        netServiceFee = netTotal;
        netParts = 0;
      } else if (netTotal === rawSum) {
        netServiceFee = rawServiceFee;
        netParts = rawParts;
      } else {
        netServiceFee = Math.round(netTotal * (rawServiceFee / rawSum));
        netParts = Math.max(0, netTotal - netServiceFee);
      }

      serviceRevenue += netServiceFee;
      servicePartsRevenue += netParts;
      totalServices += 1;
    }

    const productRevenue = orderProductRevenue + servicePartsRevenue;
    const totalRevenue = productRevenue + serviceRevenue;
    const totalTransactions = totalOrders + totalServices;

    return {
      totalRevenue,
      productRevenue,
      orderProductRevenue,
      servicePartsRevenue,
      serviceRevenue,
      totalOrders,
      totalServices,
      totalTransactions,
      avgOrderValue: totalTransactions > 0 ? Math.round(totalRevenue / totalTransactions) : 0,
    };
  }

  async getRevenueBreakdown(period: 'daily' | 'weekly' | 'monthly' | 'yearly', month?: string) {
    const bounds = this.getMonthBounds(month);
    const since = bounds ? bounds.start : this.getSince(period);
    const dateCond = bounds
      ? and(sql`${orders.createdAt} >= ${bounds.start}`, sql`${orders.createdAt} < ${bounds.end}`)
      : sql`${orders.createdAt} >= ${since}`;

    const rows = await db.select({
      status: orders.status,
      count: sql<number>`count(*)`,
    })
      .from(orders)
      .where(dateCond)
      .groupBy(orders.status);

    const breakdown: Record<string, number> = {};
    for (const s of VALID_STATUSES) breakdown[s] = 0;
    for (const row of rows) {
      if (row.status && row.status in breakdown) {
        breakdown[row.status] = Number(row.count);
      }
    }

    return breakdown;
  }
}
