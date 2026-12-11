import { Controller, Get, Post, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { ProductService, parseCatalogCategoryOrder } from '../services/product.service';
import { UploadService } from '../services/upload.service';
import { SettingsService } from '../services/settings.service';
import { requireAdmin } from '../common/auth.helper';
import { buildProductTemplateWorkbook, normalizeProductCondition, parseProductXlsxBuffer } from '../common/product-xlsx.helper';

@Controller('/admin/products')
export class AdminProductsController {
  constructor(
    private readonly authService: AuthService,
    private readonly productService: ProductService,
    private readonly uploadService: UploadService,
    private readonly settingsService: SettingsService,
  ) {}

  private async guardAdmin(req: FastifyRequest, res: FastifyReply) {
    return requireAdmin(req, res, this.authService);
  }

  private resolveProductsReturnUrl(
    rawReturnTo?: string,
    fallbackReferer?: string,
    removedCategory?: string,
    renamedCategory?: { oldName: string; newName: string },
  ): string {
    let candidate = '';
    const cleanReturn = String(rawReturnTo || '').trim();
    if (cleanReturn.startsWith('/admin/products') && !cleanReturn.startsWith('//')) {
      candidate = cleanReturn;
    } else if (fallbackReferer) {
      try {
        const parsed = new URL(String(fallbackReferer));
        if (parsed.pathname === '/admin/products') {
          candidate = `${parsed.pathname}${parsed.search}`;
        }
      } catch {}
    }

    if (!candidate) return '/admin/products';

    if (removedCategory) {
      try {
        const u = new URL(candidate, 'http://localhost');
        const activeCat = (u.searchParams.get('category') || '').trim();
        if (activeCat && activeCat.toLowerCase() === removedCategory.trim().toLowerCase()) {
          u.searchParams.delete('category');
          u.searchParams.delete('page');
        }
        return `${u.pathname}${u.search}`;
      } catch {}
    }

    if (renamedCategory) {
      try {
        const u = new URL(candidate, 'http://localhost');
        const activeCat = (u.searchParams.get('category') || '').trim();
        if (activeCat && activeCat.toLowerCase() === renamedCategory.oldName.trim().toLowerCase()) {
          u.searchParams.set('category', renamedCategory.newName.trim());
        }
        return `${u.pathname}${u.search}`;
      } catch {}
    }

    return candidate;
  }

  /**
   * Load AI config for direct browser-side calls from the product form.
   * API key is returned to the admin's own browser (same-origin, admin-only
   * page) and used client-side; that's the simplest way to avoid CSRF
   * round-trips through our own server.
   */
  private async getAiConfig() {
    const s = await this.settingsService.getMany([
      'ai_enabled', 'ai_base_url', 'ai_api_key', 'ai_model', 'default_language',
    ]);
    const enabled = s.ai_enabled === 'true' || s.ai_enabled === '1';
    return {
      enabled,
      baseUrl: enabled ? (s.ai_base_url || '').replace(/\/+$/, '') : '',
      apiKey: enabled ? (s.ai_api_key || '') : '',
      model: enabled ? (s.ai_model || '') : '',
      lang: s.default_language || 'en',
    };
  }

  private async getAllCategoryNames(): Promise<string[]> {
    const raw = typeof this.settingsService.get === 'function'
      ? await this.settingsService.get('product_categories')
      : null;
    let saved: string[] = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) saved = parsed.map((v) => String(v || '').trim()).filter(Boolean);
      } catch { /* ignore invalid JSON */ }
    }

    const dbCats = typeof this.productService.getCategories === 'function'
      ? (await this.productService.getCategories(false)).map((c) => c.name)
      : [];

    const map = new Map<string, string>();
    for (const item of [...saved, ...dbCats]) {
      const clean = (item || '').trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!map.has(key)) map.set(key, clean);
    }

    const rawOrder = typeof this.settingsService.get === 'function'
      ? await this.settingsService.get('catalog_category_order')
      : null;
    const customOrder = parseCatalogCategoryOrder(rawOrder);
    const rankMap = new Map<string, number>();
    customOrder.forEach((c, idx) => {
      const key = c.toLowerCase();
      if (!rankMap.has(key)) rankMap.set(key, idx);
    });

    return Array.from(map.values()).sort((a, b) => {
      const ra = rankMap.get(a.toLowerCase());
      const rb = rankMap.get(b.toLowerCase());
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return a.localeCompare(b, 'id');
    });
  }

  private async saveCategoryName(name: string): Promise<string[]> {
    const clean = (name || '').trim();
    const list = await this.getAllCategoryNames();
    if (!clean) return list;

    const exists = list.some((c) => c.toLowerCase() === clean.toLowerCase());
    if (!exists) {
      list.push(clean);
      list.sort((a, b) => a.localeCompare(b, 'id'));
      if (typeof this.settingsService.set === 'function') {
        await this.settingsService.set('product_categories', JSON.stringify(list));
      }
    }
    return list;
  }

  private async deleteCategoryName(name: string): Promise<string[]> {
    const clean = (name || '').trim();
    if (!clean) return this.getAllCategoryNames();

    if (typeof this.productService.clearCategory === 'function') {
      await this.productService.clearCategory(clean);
    }

    const list = await this.getAllCategoryNames();
    const filtered = list.filter((c) => c.toLowerCase() !== clean.toLowerCase());
    if (typeof this.settingsService.set === 'function') {
      await this.settingsService.set('product_categories', JSON.stringify(filtered));
    }
    return filtered;
  }

  private async renameCategoryName(oldName: string, newName: string): Promise<string[]> {
    const cleanOld = (oldName || '').trim();
    const cleanNew = (newName || '').trim();
    if (!cleanOld || !cleanNew) return this.getAllCategoryNames();

    if (typeof this.productService.renameCategory === 'function') {
      await this.productService.renameCategory(cleanOld, cleanNew);
    }

    const list = await this.getAllCategoryNames();
    const map = new Map<string, string>();
    for (const c of list) {
      const val = c.toLowerCase() === cleanOld.toLowerCase() ? cleanNew : c;
      const key = val.toLowerCase();
      if (!map.has(key)) map.set(key, val);
    }
    if (!map.has(cleanNew.toLowerCase())) {
      map.set(cleanNew.toLowerCase(), cleanNew);
    }
    const updated = Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'id'));
    if (typeof this.settingsService.set === 'function') {
      await this.settingsService.set('product_categories', JSON.stringify(updated));
    }
    return updated;
  }

  @Get()
  async productList(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const q = (req.query as any).q || '';
    const category = String((req.query as any).category || '').trim();
    const page = parseInt((req.query as any).page || '1', 10);
    const imported = (req.query as any).imported;
    const skipped = (req.query as any).skipped;
    const importError = (req.query as any).importError || '';
    const catalogSaved = (req.query as any).catalogSaved === '1';
    const user = await this.authService.getUserById(auth.sub);
    const catalogSettings = typeof this.settingsService.getMany === 'function'
      ? await this.settingsService.getMany(['catalog_default_sort', 'catalog_home_category'])
      : {};
    const defaultSort = String(catalogSettings.catalog_default_sort || 'bestseller').trim() || 'bestseller';
    const homeCategory = String(catalogSettings.catalog_home_category || '').trim();
    const result = await this.productService.list({
      search: q || undefined,
      category: category || undefined,
      page,
    });
    const categories = await this.getAllCategoryNames();

    // Load primary image for each product
    const productsWithImages = await Promise.all(
      result.products.map(async (p) => {
        const images = await this.productService.getImages(p.id);
        const primary = images.find((i) => i.isPrimary) || images[0];
        return { ...p, image: primary?.url || null };
      }),
    );

    return res.view('admin/products.ejs', {
      pageTitle: 'Products — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'products',
      products: productsWithImages,
      categories,
      activeCategory: category,
      search: q,
      page: result.page,
      pages: result.pages,
      total: typeof result.total === 'number' ? result.total : productsWithImages.length,
      imported: imported !== undefined ? parseInt(imported, 10) : null,
      skipped: skipped !== undefined ? parseInt(skipped, 10) : 0,
      importError,
      defaultSort,
      homeCategory,
      catalogSaved,
    });
  }

  @Get('/import/template')
  async downloadImportTemplate(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const buffer = await buildProductTemplateWorkbook();
    res.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.header('Content-Disposition', 'attachment; filename="template-import-produk.xlsx"');
    return res.send(buffer);
  }

  @Post('/import')
  async importProducts(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    let fileBuffer: Buffer | null = null;
    const parts = (req as any).parts();
    for await (const part of parts) {
      if (part.type === 'file' && part.fieldname === 'file') {
        const buf = await part.toBuffer();
        if (buf && buf.length > 0) fileBuffer = buf;
      }
    }

    if (!fileBuffer) {
      return res.redirect('/admin/products?importError=' + encodeURIComponent('Pilih file XLSX terlebih dahulu.'), 302);
    }

    let parsed: Awaited<ReturnType<typeof parseProductXlsxBuffer>>;
    try {
      parsed = await parseProductXlsxBuffer(fileBuffer);
    } catch {
      return res.redirect('/admin/products?importError=' + encodeURIComponent('File XLSX tidak valid atau rusak.'), 302);
    }

    if (parsed.rows.length === 0) {
      const msg = parsed.errors[0] || 'Tidak ada baris produk yang valid untuk diimpor.';
      return res.redirect('/admin/products?importError=' + encodeURIComponent(msg), 302);
    }

    let importedCount = 0;
    const suffixBase = Date.now().toString(36).slice(-4);
    for (let i = 0; i < parsed.rows.length; i++) {
      const row = parsed.rows[i];
      const baseSlug = this.productService.generateSlug(row.name) || `produk-${i + 1}`;
      let slug = baseSlug;
      if (typeof this.productService.getBySlug === 'function') {
        const existing = await this.productService.getBySlug(slug);
        if (existing) slug = `${baseSlug}-${suffixBase}-${i + 1}`;
      }

      await this.productService.create({
        name: row.name,
        slug,
        sku: row.sku,
        category: row.category,
        condition: row.condition,
        rack: row.rack,
        description: row.description,
        price: row.price,
        wholesalePrice: row.wholesalePrice,
        wholesaleMinQty: row.wholesaleMinQty,
        weight: row.weight,
        stock: row.stock,
        minOrder: row.minOrder,
        isActive: row.isActive,
      });

      if (row.category) {
        await this.saveCategoryName(row.category);
      }
      importedCount++;
    }

    return res.redirect(`/admin/products?imported=${importedCount}&skipped=${parsed.errors.length}`, 302);
  }

  @Get('/new')
  async newProductForm(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    const user = await this.authService.getUserById(auth.sub);

    return res.view('admin/product-form.ejs', {
      pageTitle: 'New Product — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'products',
      product: null,
      categories: await this.getAllCategoryNames(),
      error: null,
      aiConfig: await this.getAiConfig(),
    });
  }

  @Post('/catalog-display')
  async saveCatalogDisplay(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, any>) || {};
    const parsedOrder = parseCatalogCategoryOrder(String(body.categoryOrderJson || '[]'));
    const allowedSorts = ['bestseller', 'newest', 'price_asc', 'price_desc', 'name_asc', 'name_desc'];
    const rawSort = String(body.defaultSort || 'bestseller').trim();
    const defaultSort = allowedSorts.includes(rawSort) ? rawSort : 'bestseller';
    const homeCategory = String(body.homeCategory || '').trim();

    await this.settingsService.set('catalog_category_order', JSON.stringify(parsedOrder));
    await this.settingsService.set('catalog_default_sort', defaultSort);
    await this.settingsService.set('catalog_home_category', homeCategory);

    return res.redirect('/admin/products?catalogSaved=1', 302);
  }

  @Post('/categories')
  async addCategory(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const name = String((req.body as any)?.name || '').trim();
    if (!name) {
      return res.status(400).send({ ok: false, error: 'Nama kategori wajib diisi.' });
    }

    const categories = await this.saveCategoryName(name);
    const matched = categories.find((c) => c.toLowerCase() === name.toLowerCase()) || name;
    return res.send({ ok: true, name: matched, categories });
  }

  @Post('/categories/delete')
  async deleteCategory(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const name = String((req.body as any)?.name || '').trim();
    const isJson = String(req.headers['content-type'] || '').includes('application/json') ||
      String(req.headers.accept || '').includes('application/json');

    if (!name) {
      if (isJson) return res.status(400).send({ ok: false, error: 'Nama kategori wajib diisi.' });
      return res.redirect(this.resolveProductsReturnUrl(undefined, String(req.headers.referer || '')), 302);
    }

    const categories = await this.deleteCategoryName(name);
    if (isJson) {
      return res.send({ ok: true, deleted: name, categories });
    }
    return res.redirect(this.resolveProductsReturnUrl(undefined, String(req.headers.referer || ''), name), 302);
  }

  @Post('/categories/rename')
  async renameCategory(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const oldName = String((req.body as any)?.oldName || '').trim();
    const newName = String((req.body as any)?.newName || '').trim();
    const isJson = String(req.headers['content-type'] || '').includes('application/json') ||
      String(req.headers.accept || '').includes('application/json');

    if (!oldName || !newName) {
      if (isJson) return res.status(400).send({ ok: false, error: 'Nama kategori lama dan baru wajib diisi.' });
      return res.redirect(this.resolveProductsReturnUrl(undefined, String(req.headers.referer || '')), 302);
    }

    const categories = await this.renameCategoryName(oldName, newName);
    if (isJson) {
      return res.send({ ok: true, oldName, newName, categories });
    }
    return res.redirect(
      this.resolveProductsReturnUrl(undefined, String(req.headers.referer || ''), undefined, { oldName, newName }),
      302,
    );
  }

  @Post('/quick')
  async quickCreateProduct(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    if (!(await this.guardAdmin(req, res))) {
      return res.code(403).send({ ok: false, message: 'Forbidden' });
    }

    const body = (req.body as Record<string, any>) || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const rawPrice = body.price;
    const price = typeof rawPrice === 'number' ? rawPrice : parseInt(String(rawPrice ?? ''), 10);

    if (!name) {
      return res.code(400).send({ ok: false, message: 'Nama produk / sparepart wajib diisi.' });
    }
    if (!Number.isFinite(price) || price < 0) {
      return res.code(400).send({ ok: false, message: 'Harga produk / sparepart tidak valid.' });
    }

    let slug = this.productService.generateSlug(name) || `sparepart-${Date.now().toString(36)}`;
    const existing = await this.productService.getBySlug(slug);
    if (existing) {
      slug = `${slug}-${Date.now().toString(36)}`;
    }

    const product = await this.productService.create({
      name,
      slug,
      weight: 100,
      stock: 1,
      minOrder: 1,
      price: Math.floor(price),
      isActive: true,
    });

    return res.send({ ok: true, product });
  }

  @Post()
  async createProduct(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    // Parse multipart form
    const parts = (req as any).parts();
    const fields: Record<string, string> = {};
    const imageUrls: string[] = [];
    let ogImageUrl: string | null = null;

    for await (const part of parts) {
      if (part.type === 'file' && part.fieldname === 'images') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          const url = await this.uploadService.uploadBuffer(buffer, 'products', part.mimetype || 'image/jpeg');
          if (url) imageUrls.push(url);
        }
      } else if (part.type === 'file' && part.fieldname === 'ogImage') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          ogImageUrl = await this.uploadService.uploadBuffer(buffer, 'og', part.mimetype || 'image/jpeg');
        }
      } else if (part.type === 'field') {
        fields[part.fieldname] = part.value;
      }
    }

    const slug = fields.slug || this.productService.generateSlug(fields.name || '');

    if (!fields.name || !fields.price || !fields.weight) {
      const user = await this.authService.getUserById(auth.sub);
      return res.view('admin/product-form.ejs', {
        pageTitle: 'New Product — Admin',
        userName: user?.name || 'Admin',
        adminPage: 'products',
        product: null,
        categories: await this.getAllCategoryNames(),
        error: 'Name, price, and weight are required.',
        aiConfig: await this.getAiConfig(),
      });
    }

    const resolvedCategory = (fields.category === '__new__' ? (fields.newCategory || '') : (fields.category || '')).trim() || null;
    const parsedWholesalePrice = fields.wholesalePrice ? parseInt(fields.wholesalePrice, 10) : NaN;
    const parsedWholesaleMinQty = fields.wholesaleMinQty ? parseInt(fields.wholesaleMinQty, 10) : NaN;

    const product = await this.productService.create({
      name: fields.name,
      slug,
      sku: fields.sku || null,
      category: resolvedCategory,
      rack: fields.rack || null,
      description: fields.description || null,
      price: parseInt(fields.price, 10),
      wholesalePrice: !Number.isNaN(parsedWholesalePrice) && parsedWholesalePrice >= 0 ? parsedWholesalePrice : null,
      wholesaleMinQty: !Number.isNaN(parsedWholesaleMinQty) && parsedWholesaleMinQty >= 1 ? parsedWholesaleMinQty : null,
      weight: parseInt(fields.weight, 10),
      stock: parseInt(fields.stock || '0', 10),
      minOrder: parseInt(fields.minOrder || '1', 10),
      metaTitle: fields.metaTitle || null,
      metaDescription: fields.metaDescription || null,
      ogImage: ogImageUrl,
      allowDp: fields.allowDp === '1',
      condition: normalizeProductCondition(fields.condition),
      isBestseller: fields.isBestseller === '1',
      customShippingEnabled: fields.customShippingEnabled === '1',
      customShippingPrice: Math.max(0, parseInt(fields.customShippingPrice || '0', 10) || 0),
      isActive: fields.isActive === '1',
    });

    if (resolvedCategory) {
      await this.saveCategoryName(resolvedCategory);
    }

    // Save images
    for (let i = 0; i < imageUrls.length; i++) {
      await this.productService.addImage(product.id, imageUrls[i], i === 0);
    }

    return res.redirect('/admin/products', 302);
  }

  @Get('/:id/edit')
  async editProductForm(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const product = await this.productService.getById(id);
    if (!product) return res.status(404).send('Product not found');

    const returnTo = this.resolveProductsReturnUrl(
      String((req.query as any)?.returnTo || ''),
      String(req.headers.referer || ''),
    );

    return res.view('admin/product-form.ejs', {
      pageTitle: `Edit ${product.name} — Admin`,
      userName: user?.name || 'Admin',
      adminPage: 'products',
      product,
      categories: await this.getAllCategoryNames(),
      error: null,
      aiConfig: await this.getAiConfig(),
      returnTo,
    });
  }

  @Post('/:id')
  async updateProduct(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    // Parse multipart form
    const parts = (req as any).parts();
    const fields: Record<string, string> = {};
    const imageUrls: string[] = [];
    let ogImageUrl: string | null = null;

    for await (const part of parts) {
      if (part.type === 'file' && part.fieldname === 'images') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          const url = await this.uploadService.uploadBuffer(buffer, 'products', part.mimetype || 'image/jpeg');
          if (url) imageUrls.push(url);
        }
      } else if (part.type === 'file' && part.fieldname === 'ogImage') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          ogImageUrl = await this.uploadService.uploadBuffer(buffer, 'og', part.mimetype || 'image/jpeg');
        }
      } else if (part.type === 'field') {
        fields[part.fieldname] = part.value;
      }
    }

    const resolvedCategory = (fields.category === '__new__' ? (fields.newCategory || '') : (fields.category || '')).trim() || null;
    const parsedWholesalePrice = fields.wholesalePrice ? parseInt(fields.wholesalePrice, 10) : NaN;
    const parsedWholesaleMinQty = fields.wholesaleMinQty ? parseInt(fields.wholesaleMinQty, 10) : NaN;

    const updateData: any = {
      name: fields.name,
      slug: fields.slug || undefined,
      sku: fields.sku || null,
      category: resolvedCategory,
      rack: fields.rack || null,
      description: fields.description || null,
      price: parseInt(fields.price, 10),
      wholesalePrice: !Number.isNaN(parsedWholesalePrice) && parsedWholesalePrice >= 0 ? parsedWholesalePrice : null,
      wholesaleMinQty: !Number.isNaN(parsedWholesaleMinQty) && parsedWholesaleMinQty >= 1 ? parsedWholesaleMinQty : null,
      weight: parseInt(fields.weight, 10),
      stock: parseInt(fields.stock || '0', 10),
      minOrder: parseInt(fields.minOrder || '1', 10),
      metaTitle: fields.metaTitle || null,
      metaDescription: fields.metaDescription || null,
      allowDp: fields.allowDp === '1',
      condition: normalizeProductCondition(fields.condition),
      isBestseller: fields.isBestseller === '1',
      customShippingEnabled: fields.customShippingEnabled === '1',
      customShippingPrice: Math.max(0, parseInt(fields.customShippingPrice || '0', 10) || 0),
      isActive: fields.isActive === '1',
    };
    if (ogImageUrl) updateData.ogImage = ogImageUrl;

    await this.productService.update(id, updateData);
    if (resolvedCategory) {
      await this.saveCategoryName(resolvedCategory);
    }

    // Add new images if uploaded (set first as primary if product has no primary yet)
    if (imageUrls.length > 0) {
      const existingImages = typeof this.productService.getImages === 'function'
        ? await this.productService.getImages(id)
        : undefined;
      const hasPrimary = Array.isArray(existingImages)
        ? existingImages.some((img) => img.isPrimary)
        : true;
      for (let i = 0; i < imageUrls.length; i++) {
        await this.productService.addImage(id, imageUrls[i], !hasPrimary && i === 0);
      }
    }

    return res.redirect(this.resolveProductsReturnUrl(fields.returnTo, String(req.headers.referer || '')), 302);
  }

  @Post('/:id/toggle')
  async toggleProductVisibility(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    await this.productService.toggleActive(id);
    return res.redirect(this.resolveProductsReturnUrl(undefined, String(req.headers.referer || '')), 302);
  }

  @Post('/:id/delete')
  async deleteProduct(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    await this.productService.delete(id);
    return res.redirect(this.resolveProductsReturnUrl(undefined, String(req.headers.referer || '')), 302);
  }

  /* ── Image Management ────────────────────────── */

  @Post('/:id/images/:imageId/delete')
  async deleteImage(
    @Param('id') id: string,
    @Param('imageId') imageId: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const img = await this.productService.deleteImage(imageId);
    if (img) this.uploadService.deleteFile(img.url);

    return res.redirect(`/admin/products/${id}/edit`, 302);
  }

  @Post('/:id/images/:imageId/primary')
  async setPrimaryImage(
    @Param('id') id: string,
    @Param('imageId') imageId: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    await this.productService.setPrimaryImage(id, imageId);
    return res.redirect(`/admin/products/${id}/edit`, 302);
  }

  /* ── Variant Management ──────────────────────── */

  @Post('/:id/variants')
  async addVariant(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = req.body as Record<string, string>;
    if (body.name) {
      await this.productService.addVariant(id, {
        name: body.name,
        size: body.size || undefined,
        color: body.color || undefined,
        price: body.price ? parseInt(body.price, 10) : undefined,
        weight: body.weight ? parseInt(body.weight, 10) : undefined,
        stock: parseInt(body.stock || '0', 10),
      });
    }

    return res.redirect(`/admin/products/${id}/edit`, 302);
  }

  @Post('/:id/variants/:variantId/delete')
  async deleteVariant(
    @Param('id') id: string,
    @Param('variantId') variantId: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    await this.productService.deleteVariant(variantId);
    return res.redirect(`/admin/products/${id}/edit`, 302);
  }
}
