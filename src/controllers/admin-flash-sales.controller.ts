import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { FlashSaleService, getFlashSaleStatus, type FlashSaleDiscountType } from '../services/flash-sale.service';
import { ProductService } from '../services/product.service';
import { requireAdmin } from '../common/auth.helper';
import type { FlashSaleItemConfig } from '../db/schema';

@Controller('/admin/flash-sales')
export class AdminFlashSalesController {
  constructor(
    private readonly authService: AuthService,
    private readonly flashSaleService: FlashSaleService,
    private readonly productService: ProductService,
  ) {}

  private async guardAdmin(req: FastifyRequest, res: FastifyReply) {
    return requireAdmin(req, res, this.authService);
  }

  private parseFormItems(body: Record<string, any>): FlashSaleItemConfig[] {
    const rawIds = body.productIds;
    const idList: string[] = Array.isArray(rawIds)
      ? rawIds.map((v) => String(v).trim()).filter(Boolean)
      : (rawIds ? [String(rawIds).trim()].filter(Boolean) : []);

    const uniqueIds = Array.from(new Set(idList));
    return uniqueIds.map((productId) => {
      const rawCustom = body[`flashPrice_${productId}`];
      const trimmed = rawCustom !== undefined && rawCustom !== null ? String(rawCustom).trim() : '';
      const parsed = trimmed !== '' ? parseInt(trimmed.replace(/[^0-9]/g, ''), 10) : NaN;
      return {
        productId,
        flashPrice: !Number.isNaN(parsed) && parsed >= 0 ? parsed : null,
      };
    });
  }

  private async loadSelectableProducts() {
    const result = await this.productService.list({ activeOnly: false, limit: 500 });
    const rows = result?.products || [];
    return Promise.all(
      rows.map(async (p) => {
        const images = typeof this.productService.getImages === 'function'
          ? await this.productService.getImages(p.id)
          : [];
        const primary = (images || []).find((i) => i.isPrimary) || (images || [])[0];
        return {
          id: p.id,
          name: p.name,
          sku: p.sku || '',
          category: p.category || '',
          price: p.price,
          stock: p.stock,
          isActive: p.isActive,
          image: primary?.url || null,
        };
      }),
    );
  }

  @Get()
  async listPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const rows = await this.flashSaleService.list();
    const now = new Date();
    const query = (req.query as Record<string, string>) || {};

    const sales = rows.map((sale) => ({
      ...sale,
      status: getFlashSaleStatus(sale, now),
      productCount: Array.isArray(sale.items) ? sale.items.length : 0,
    }));

    return res.view('admin/flash-sales.ejs', {
      pageTitle: 'Flash Sale — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'flash-sales',
      sales,
      saved: query.saved === '1',
      deleted: query.deleted === '1',
      error: query.error || null,
    });
  }

  @Get('/new')
  async newPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const products = await this.loadSelectableProducts();

    return res.view('admin/flash-sale-form.ejs', {
      pageTitle: 'Buat Flash Sale — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'flash-sales',
      sale: null,
      products,
      error: null,
    });
  }

  @Post()
  async create(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, any>) || {};
    const name = String(body.name || '').trim();
    const description = String(body.description || '').trim();
    const discountType: FlashSaleDiscountType = body.discountType === 'fixed' ? 'fixed' : 'percent';
    const discountValue = Math.max(0, parseInt(String(body.discountValue || '0'), 10) || 0);
    const startsAt = new Date(String(body.startsAt || ''));
    const endsAt = new Date(String(body.endsAt || ''));
    const isActive = body.isActive === '1' || body.isActive === 'true' || body.isActive === 'on';
    const items = this.parseFormItems(body);

    const validationError = this.validateInput(name, discountType, discountValue, startsAt, endsAt, items);
    if (validationError) {
      const user = await this.authService.getUserById(auth.sub);
      const products = await this.loadSelectableProducts();
      return res.view('admin/flash-sale-form.ejs', {
        pageTitle: 'Buat Flash Sale — Admin',
        userName: user?.name || 'Admin',
        adminPage: 'flash-sales',
        sale: {
          name,
          description,
          discountType,
          discountValue,
          startsAt: body.startsAt || '',
          endsAt: body.endsAt || '',
          isActive,
          items,
        },
        products,
        error: validationError,
      });
    }

    await this.flashSaleService.create({
      name,
      description: description || null,
      discountType,
      discountValue,
      startsAt,
      endsAt,
      isActive,
      items,
    });

    return res.redirect('/admin/flash-sales?saved=1', 302);
  }

  @Get('/:id/edit')
  async editPage(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const sale = await this.flashSaleService.getById(id);
    if (!sale) return res.redirect('/admin/flash-sales', 302);

    const user = await this.authService.getUserById(auth.sub);
    const products = await this.loadSelectableProducts();

    return res.view('admin/flash-sale-form.ejs', {
      pageTitle: 'Edit Flash Sale — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'flash-sales',
      sale,
      products,
      error: null,
    });
  }

  @Post('/:id')
  async update(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const existing = await this.flashSaleService.getById(id);
    if (!existing) return res.redirect('/admin/flash-sales', 302);

    const body = (req.body as Record<string, any>) || {};
    const name = String(body.name || '').trim();
    const description = String(body.description || '').trim();
    const discountType: FlashSaleDiscountType = body.discountType === 'fixed' ? 'fixed' : 'percent';
    const discountValue = Math.max(0, parseInt(String(body.discountValue || '0'), 10) || 0);
    const startsAt = new Date(String(body.startsAt || ''));
    const endsAt = new Date(String(body.endsAt || ''));
    const isActive = body.isActive === '1' || body.isActive === 'true' || body.isActive === 'on';
    const items = this.parseFormItems(body);

    const validationError = this.validateInput(name, discountType, discountValue, startsAt, endsAt, items);
    if (validationError) {
      const user = await this.authService.getUserById(auth.sub);
      const products = await this.loadSelectableProducts();
      return res.view('admin/flash-sale-form.ejs', {
        pageTitle: 'Edit Flash Sale — Admin',
        userName: user?.name || 'Admin',
        adminPage: 'flash-sales',
        sale: {
          id,
          name,
          description,
          discountType,
          discountValue,
          startsAt: body.startsAt || '',
          endsAt: body.endsAt || '',
          isActive,
          items,
        },
        products,
        error: validationError,
      });
    }

    await this.flashSaleService.update(id, {
      name,
      description: description || null,
      discountType,
      discountValue,
      startsAt,
      endsAt,
      isActive,
      items,
    });

    return res.redirect('/admin/flash-sales?saved=1', 302);
  }

  @Post('/:id/toggle')
  async toggle(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    await this.flashSaleService.toggleActive(id);
    return res.redirect('/admin/flash-sales?saved=1', 302);
  }

  @Post('/:id/delete')
  async remove(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    await this.flashSaleService.delete(id);
    return res.redirect('/admin/flash-sales?deleted=1', 302);
  }

  private validateInput(
    name: string,
    discountType: FlashSaleDiscountType,
    discountValue: number,
    startsAt: Date,
    endsAt: Date,
    items: FlashSaleItemConfig[],
  ): string | null {
    if (!name) return 'Nama event Flash Sale wajib diisi.';
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
      return 'Tanggal & jam mulai serta selesai wajib diisi dengan format yang valid.';
    }
    if (endsAt.getTime() <= startsAt.getTime()) {
      return 'Waktu selesai harus lebih besar dari waktu mulai.';
    }
    if (discountType === 'percent' && (discountValue < 0 || discountValue > 100)) {
      return 'Persentase diskon harus berada di antara 0% sampai 100%.';
    }
    if (items.length === 0) {
      return 'Pilih minimal 1 produk yang berlaku untuk Flash Sale ini.';
    }
    return null;
  }
}
