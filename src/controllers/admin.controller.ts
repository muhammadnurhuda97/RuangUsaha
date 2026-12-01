import { Controller, Get, Optional, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { OrderService } from '../services/order.service';
import { RevenueService } from '../services/revenue.service';
import { ServiceOrderService } from '../services/service-order.service';
import { ProductService } from '../services/product.service';
import { getAuthFromRequest, requireAdmin } from '../common/auth.helper';

@Controller('/admin')
export class AdminController {
  constructor(
    private readonly authService: AuthService,
    private readonly orderService: OrderService,
    private readonly revenueService: RevenueService,
    @Optional() private readonly serviceOrderService?: ServiceOrderService,
    @Optional() private readonly productService?: ProductService,
  ) {}

  @Get()
  async adminDashboard(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = requireAdmin(req, res, this.authService);
    if (!auth) return;

    const rawPeriod = (req.query as any)?.period;
    const validPeriods = ['daily', 'weekly', 'monthly', 'yearly'] as const;
    const period: 'daily' | 'weekly' | 'monthly' | 'yearly' = validPeriods.includes(rawPeriod)
      ? rawPeriod
      : 'monthly';
    const rawMonth = String((req.query as any)?.month || '').trim();
    const selectedMonth = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : '';

    const user = await this.authService.getUserById(auth.sub);
    const daily = await this.revenueService.getRevenueStats('daily');
    const weekly = await this.revenueService.getRevenueStats('weekly');
    const monthly = await this.revenueService.getRevenueStats('monthly');
    const yearly = await this.revenueService.getRevenueStats('yearly');
    const monthStats = selectedMonth ? await this.revenueService.getRevenueStats('monthly', selectedMonth) : null;
    const { orders: recentOrders } = await this.orderService.list({ limit: 5 });
    const breakdown = selectedMonth
      ? await this.revenueService.getRevenueBreakdown('monthly', selectedMonth)
      : await this.revenueService.getRevenueBreakdown(period);
    const todayIso = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);

    const serviceSummary = this.serviceOrderService && typeof this.serviceOrderService.getDashboardSummary === 'function'
      ? await this.serviceOrderService.getDashboardSummary(12)
      : {
          todayIso,
          bookingActiveCount: 0,
          outletActiveCount: 0,
          todayBookingCount: 0,
          upcomingBookings: [],
        };

    let lowStockCount = 0;
    let lowStockProducts: Array<{ id: string; name: string; stock: number; sku: string | null }> = [];
    if (this.productService && typeof this.productService.list === 'function') {
      const prodRes = await this.productService.list({ activeOnly: true, limit: 200 });
      const lowList = (prodRes?.products || [])
        .filter((p: any) => Number(p?.stock ?? 0) <= 5)
        .sort((a: any, b: any) => Number(a?.stock ?? 0) - Number(b?.stock ?? 0));
      lowStockCount = lowList.length;
      lowStockProducts = lowList.slice(0, 5).map((p: any) => ({
        id: p.id,
        name: p.name,
        stock: Number(p.stock ?? 0),
        sku: p.sku || null,
      }));
    }

    const attentionCounts = {
      todayBookings: serviceSummary.todayBookingCount || 0,
      waitingConfirmation: Number((breakdown as any)?.waiting_confirmation || 0),
      readyToProcess: Number((breakdown as any)?.paid || 0) + Number((breakdown as any)?.processing || 0),
      lowStock: lowStockCount,
    };

    const periodMap = { daily, weekly, monthly, yearly };
    const normalize = (p: any) => {
      const totalRevenue = p?.totalRevenue ?? 0;
      const productRevenue = p?.productRevenue ?? totalRevenue;
      const orderProductRevenue = p?.orderProductRevenue ?? productRevenue;
      const servicePartsRevenue = p?.servicePartsRevenue ?? 0;
      const serviceRevenue = p?.serviceRevenue ?? 0;
      const totalOrders = p?.totalOrders ?? 0;
      const totalServices = p?.totalServices ?? 0;
      const totalTransactions = p?.totalTransactions ?? (totalOrders + totalServices);
      const avgOrderValue = p?.avgOrderValue ?? (totalTransactions > 0 ? Math.round(totalRevenue / totalTransactions) : 0);
      return {
        totalRevenue,
        productRevenue,
        orderProductRevenue,
        servicePartsRevenue,
        serviceRevenue,
        totalOrders,
        totalServices,
        totalTransactions,
        avgOrderValue,
      };
    };

    const normDaily = normalize(daily);
    const normWeekly = normalize(weekly);
    const normMonthly = normalize(monthly);
    const normYearly = normalize(yearly);
    const selected = normalize(monthStats || periodMap[period] || monthly);

    return res.view('admin/dashboard.ejs', {
      pageTitle: 'Admin Dashboard',
      userName: user?.name || 'Admin',
      adminPage: 'dashboard',
      period,
      selectedMonth,
      currentMonth: todayIso.slice(0, 7),
      activeStats: selected,
      stats: {
        revenueToday: normDaily.totalRevenue,
        productRevenueToday: normDaily.productRevenue,
        serviceRevenueToday: normDaily.serviceRevenue,
        ordersToday: normDaily.totalOrders,
        servicesToday: normDaily.totalServices,
        transactionsToday: normDaily.totalTransactions,
        totalRevenue: normMonthly.totalRevenue,
        productRevenue: normMonthly.productRevenue,
        orderProductRevenue: normMonthly.orderProductRevenue,
        servicePartsRevenue: normMonthly.servicePartsRevenue,
        serviceRevenue: normMonthly.serviceRevenue,
        totalOrders: normMonthly.totalOrders,
        totalServices: normMonthly.totalServices,
        totalTransactions: normMonthly.totalTransactions,
      },
      revenuePeriods: [
        { key: 'daily', label: 'Daily', total: normDaily.totalRevenue, productRevenue: normDaily.productRevenue, serviceRevenue: normDaily.serviceRevenue, orders: normDaily.totalOrders, services: normDaily.totalServices, transactions: normDaily.totalTransactions },
        { key: 'weekly', label: 'Weekly', total: normWeekly.totalRevenue, productRevenue: normWeekly.productRevenue, serviceRevenue: normWeekly.serviceRevenue, orders: normWeekly.totalOrders, services: normWeekly.totalServices, transactions: normWeekly.totalTransactions },
        { key: 'monthly', label: 'Monthly', total: normMonthly.totalRevenue, productRevenue: normMonthly.productRevenue, serviceRevenue: normMonthly.serviceRevenue, orders: normMonthly.totalOrders, services: normMonthly.totalServices, transactions: normMonthly.totalTransactions },
        { key: 'yearly', label: 'Yearly', total: normYearly.totalRevenue, productRevenue: normYearly.productRevenue, serviceRevenue: normYearly.serviceRevenue, orders: normYearly.totalOrders, services: normYearly.totalServices, transactions: normYearly.totalTransactions },
      ],
      statusBreakdown: breakdown,
      todayIso,
      serviceSummary,
      lowStockProducts,
      attentionCounts,
      recentOrders: recentOrders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        customerName: (o.shippingAddress as any)?.recipientName || 'Guest',
        total: o.total,
        status: o.status,
        createdAt: o.createdAt,
      })),
    });
  }

  @Get('/revenue')
  async revenueEndpoint(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.status(401).send({ error: 'Unauthorized' });
    if (auth.role !== 'seller') return res.status(403).send({ error: 'Forbidden' });

    const period = ((req.query as any).period || 'monthly') as 'daily' | 'weekly' | 'monthly' | 'yearly';
    const rawMonth = String((req.query as any)?.month || '').trim();
    const month = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : undefined;
    const stats = month
      ? await this.revenueService.getRevenueStats(period, month)
      : await this.revenueService.getRevenueStats(period);
    const breakdown = month
      ? await this.revenueService.getRevenueBreakdown(period, month)
      : await this.revenueService.getRevenueBreakdown(period);

    return res.send({ ...stats, breakdown, month: month || null });
  }
}
