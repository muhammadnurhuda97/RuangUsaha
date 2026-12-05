import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { requireAdmin } from '../common/auth.helper';
import { db } from '../db';
import { customerAddresses, orders, passwordResetTokens, sessions, users } from '../db/schema';
import { and, desc, eq } from 'drizzle-orm';

@Controller('/admin/customers')
export class AdminCustomersController {
  constructor(private readonly authService: AuthService) {}

  private resolveCustomerTier(c: { customerType?: string | null; email?: string | null }): 'wholesale' | 'member' | 'customer' {
    if (c.customerType === 'wholesale') return 'wholesale';
    if (c.customerType === 'guest' || !c.email || c.email.endsWith('@guest.local')) return 'customer';
    return 'member';
  }

  private async guardAdmin(req: FastifyRequest, res: FastifyReply) {
    return requireAdmin(req, res, this.authService);
  }

  @Get()
  async customerList(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const query = (req.query as Record<string, string>) || {};
    const search = (query.q || '').trim().toLowerCase();
    const typeFilter = (query.type || '').trim();
    const user = await this.authService.getUserById(auth.sub);

    const allCustomers = await db.select({
      id: users.id,
      name: users.name,
      email: users.email,
      phone: users.phone,
      customerType: users.customerType,
      createdAt: users.createdAt,
    })
      .from(users)
      .where(eq(users.role, 'customer'))
      .orderBy(desc(users.createdAt));

    const mapped = allCustomers.map((c) => ({
      ...c,
      effectiveType: this.resolveCustomerTier(c),
    }));

    const totalCustomers = mapped.length;
    const wholesaleCount = mapped.filter((c) => c.effectiveType === 'wholesale').length;
    const memberCount = mapped.filter((c) => c.effectiveType === 'member').length;
    const customerCount = mapped.filter((c) => c.effectiveType === 'customer').length;

    const filtered = mapped.filter((c) => {
      if (typeFilter === 'wholesale' && c.effectiveType !== 'wholesale') return false;
      if (typeFilter === 'member' && c.effectiveType !== 'member') return false;
      if (typeFilter === 'regular' && c.effectiveType !== 'customer') return false;
      if (search) {
        const hay = `${c.name || ''} ${c.email || ''} ${c.phone || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    return res.view('admin/customers.ejs', {
      pageTitle: 'Customer — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'customers',
      customers: filtered,
      search: query.q || '',
      activeType: typeFilter,
      totalCustomers,
      wholesaleCount,
      memberCount,
      customerCount,
    });
  }

  @Post('/:id/type')
  async updateCustomerType(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, string>) || {};
    const customerType = body.customerType === 'wholesale'
      ? 'wholesale'
      : body.customerType === 'member'
        ? 'member'
        : 'guest';

    await db.update(users)
      .set({ customerType, updatedAt: new Date() })
      .where(and(eq(users.id, id), eq(users.role, 'customer')));

    return res.redirect('/admin/customers', 302);
  }

  @Post('/:id/delete')
  async deleteCustomer(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const cleanId = String(id || '').trim();
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (uuidRegex.test(cleanId)) {
      const [target] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, cleanId), eq(users.role, 'customer')))
        .limit(1);

      if (target) {
        await db.update(orders).set({ customerId: null }).where(eq(orders.customerId, cleanId));
        await db.update(sessions).set({ userId: null }).where(eq(sessions.userId, cleanId));
        await db.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, cleanId));
        await db.delete(customerAddresses).where(eq(customerAddresses.userId, cleanId));
        await db.delete(users).where(and(eq(users.id, cleanId), eq(users.role, 'customer')));
      }
    }

    return res.redirect('/admin/customers', 302);
  }
}
