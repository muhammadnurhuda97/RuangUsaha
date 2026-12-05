import { Controller, Get, Optional, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { OrderService } from '../services/order.service';
import { RevenueService } from '../services/revenue.service';
import { ServiceOrderService } from '../services/service-order.service';
import { ProductService } from '../services/product.service';
import { RealtimeEventsService } from '../services/realtime-events.service';
import { WebPushService } from '../services/web-push.service';
import { getAuthFromRequest, requireAdmin } from '../common/auth.helper';

@Controller('/admin')
export class AdminController {
  constructor(
    private readonly authService: AuthService,
    private readonly orderService: OrderService,
    private readonly revenueService: RevenueService,
    @Optional() private readonly serviceOrderService?: ServiceOrderService,
    @Optional() private readonly productService?: ProductService,
    @Optional() private readonly realtimeEvents?: RealtimeEventsService,
    @Optional() private readonly webPushService?: WebPushService,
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

  @Get('/dashboard/live')
  async liveDashboardEndpoint(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.status(401).send({ error: 'Unauthorized' });
    if (auth.role !== 'seller') return res.status(403).send({ error: 'Forbidden' });

    const rawPeriod = (req.query as any)?.period;
    const validPeriods = ['daily', 'weekly', 'monthly', 'yearly'] as const;
    const period: 'daily' | 'weekly' | 'monthly' | 'yearly' = validPeriods.includes(rawPeriod)
      ? rawPeriod
      : 'monthly';
    const rawMonth = String((req.query as any)?.month || '').trim();
    const selectedMonth = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : '';

    const [daily, weekly, monthly, yearly, monthStats, recentOrdersRes, breakdown, serviceSummary] = await Promise.all([
      this.revenueService.getRevenueStats('daily'),
      this.revenueService.getRevenueStats('weekly'),
      this.revenueService.getRevenueStats('monthly'),
      this.revenueService.getRevenueStats('yearly'),
      selectedMonth ? this.revenueService.getRevenueStats('monthly', selectedMonth) : Promise.resolve(null),
      this.orderService.list({ limit: 5 }),
      selectedMonth
        ? this.revenueService.getRevenueBreakdown('monthly', selectedMonth)
        : this.revenueService.getRevenueBreakdown(period),
      this.serviceOrderService && typeof this.serviceOrderService.getDashboardSummary === 'function'
        ? this.serviceOrderService.getDashboardSummary(12)
        : Promise.resolve({
            todayIso: new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10),
            bookingActiveCount: 0,
            outletActiveCount: 0,
            todayBookingCount: 0,
            upcomingBookings: [],
          }),
    ]);

    let lowStockCount = 0;
    if (this.productService && typeof this.productService.list === 'function') {
      const prodRes = await this.productService.list({ activeOnly: true, limit: 200 });
      lowStockCount = (prodRes?.products || []).filter((p: any) => Number(p?.stock ?? 0) <= 5).length;
    }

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
    const activeStats = normalize(monthStats || periodMap[period] || monthly);

    return res.send({
      period,
      month: selectedMonth || null,
      activeStats,
      attentionCounts: {
        todayBookings: (serviceSummary as any)?.todayBookingCount || 0,
        waitingConfirmation: Number((breakdown as any)?.waiting_confirmation || 0),
        readyToProcess: Number((breakdown as any)?.paid || 0) + Number((breakdown as any)?.processing || 0),
        lowStock: lowStockCount,
      },
      serviceSummary: {
        todayIso: (serviceSummary as any)?.todayIso || new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10),
        bookingActiveCount: (serviceSummary as any)?.bookingActiveCount || 0,
        outletActiveCount: (serviceSummary as any)?.outletActiveCount || 0,
        todayBookingCount: (serviceSummary as any)?.todayBookingCount || 0,
        upcomingBookings: Array.isArray((serviceSummary as any)?.upcomingBookings)
          ? (serviceSummary as any).upcomingBookings
          : [],
      },
      revenuePeriods: [
        { key: 'daily', total: normDaily.totalRevenue, orders: normDaily.totalOrders, services: normDaily.totalServices },
        { key: 'weekly', total: normWeekly.totalRevenue, orders: normWeekly.totalOrders, services: normWeekly.totalServices },
        { key: 'monthly', total: normMonthly.totalRevenue, orders: normMonthly.totalOrders, services: normMonthly.totalServices },
        { key: 'yearly', total: normYearly.totalRevenue, orders: normYearly.totalOrders, services: normYearly.totalServices },
      ],
      recentOrders: (recentOrdersRes?.orders || []).map((o: any) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        customerName: (o.shippingAddress as any)?.recipientName || 'Guest',
        total: o.total,
        status: o.status,
        createdAt: o.createdAt,
      })),
    });
  }

  @Get('/push/vapid-public-key')
  async getPushVapidPublicKey(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.status(401).send({ error: 'Unauthorized' });
    if (auth.role !== 'seller') return res.status(403).send({ error: 'Forbidden' });
    if (!this.webPushService) return res.status(503).send({ error: 'Web Push unavailable' });

    const publicKey = await this.webPushService.getPublicKey();
    return res.send({ publicKey });
  }

  @Post('/push/subscribe')
  async subscribeWebPush(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.status(401).send({ error: 'Unauthorized' });
    if (auth.role !== 'seller') return res.status(403).send({ error: 'Forbidden' });
    if (!this.webPushService) return res.status(503).send({ error: 'Web Push unavailable' });

    const body = (req.body || {}) as Record<string, any>;
    const ok = await this.webPushService.saveSubscription(body, auth.sub);
    if (!ok) {
      return res.status(400).send({ error: 'Invalid push subscription payload' });
    }
    return res.send({ ok: true });
  }

  @Get('/push/status')
  async getWebPushStatus(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.status(401).send({ error: 'Unauthorized' });
    if (auth.role !== 'seller') return res.status(403).send({ error: 'Forbidden' });
    if (!this.webPushService) return res.status(503).send({ error: 'Web Push unavailable' });

    const status = await this.webPushService.getStatus();
    return res.send(status);
  }

  @Post('/push/test')
  async testWebPush(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.status(401).send({ error: 'Unauthorized' });
    if (auth.role !== 'seller') return res.status(403).send({ error: 'Forbidden' });
    if (!this.webPushService) return res.status(503).send({ error: 'Web Push unavailable' });

    const result = await this.webPushService.sendTestToAdmins();
    return res.send(result);
  }

  @Get('/events/recent')
  async recentEvents(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.status(401).send({ error: 'Unauthorized' });
    if (auth.role !== 'seller') return res.status(403).send({ error: 'Forbidden' });

    const since = String((req.query as Record<string, string> | undefined)?.since || '').trim();
    const events = this.realtimeEvents ? this.realtimeEvents.getRecentSince(since) : [];
    return res.send({
      ok: true,
      serverTime: new Date().toISOString(),
      events,
    });
  }

  @Get('/events/stream')
  async streamEvents(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.status(401).send({ error: 'Unauthorized' });
    if (auth.role !== 'seller') return res.status(403).send({ error: 'Forbidden' });

    res.hijack();
    const raw = res.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    raw.write('event: connected\ndata: {"ok":true}\n\n');

    const unsubscribe = this.realtimeEvents
      ? this.realtimeEvents.subscribe((ev) => {
          try {
            raw.write(`event: notification\ndata: ${JSON.stringify(ev)}\n\n`);
          } catch {
            // ignore closed stream
          }
        })
      : () => {};

    const heartbeat = setInterval(() => {
      try {
        raw.write(': ping\n\n');
      } catch {
        // ignore closed stream
      }
    }, 25_000);

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(maxLifeTimer);
      unsubscribe();
      try {
        raw.end();
      } catch {
        // ignore
      }
    };

    const maxLifeTimer = setTimeout(cleanup, 60_000);
    req.raw.on('close', cleanup);
    req.raw.on('aborted', cleanup);
    raw.on('close', cleanup);
  }
}
