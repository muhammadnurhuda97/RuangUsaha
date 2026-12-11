import { Injectable, Optional } from '@nestjs/common';
import { db } from '../db';
import { products, productImages, productVariants } from '../db/schema';
import { eq, ne, like, ilike, desc, asc, gt, sql, and, or, SQL } from 'drizzle-orm';
import { normalizeProductCondition } from '../common/product-xlsx.helper';
import { RedisService } from './redis.service';

export function parseCatalogCategoryOrder(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      const clean = String(item || '').trim();
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
    return out;
  } catch {
    return [];
  }
}

@Injectable()
export class ProductService {
  constructor(@Optional() private readonly redisService?: RedisService) {}

  private async invalidateSitemapCache() {
    if (this.redisService?.isConnected()) {
      await this.redisService.delByPrefix('sitemap:xml:');
    }
  }
  async list(opts: { search?: string; category?: string; page?: number; limit?: number; activeOnly?: boolean; hideOutOfStock?: boolean; sort?: string } = {}) {
    const { search, category, page = 1, limit = 20, activeOnly = false, hideOutOfStock = false, sort } = opts;
    const offset = (page - 1) * limit;

    const conditions: SQL[] = [];
    const searchTerms: string[] = [];
    if (search && search.trim()) {
      const terms = search.trim().split(/\s+/).filter(Boolean);
      searchTerms.push(...terms);
      for (const term of terms) {
        const escaped = term.replace(/[\\%_]/g, '\\$&');
        const pattern = `%${escaped}%`;
        const termMatch = or(
          ilike(products.name, pattern),
          ilike(products.category, pattern),
          ilike(products.sku, pattern),
          ilike(products.description, pattern),
        );
        if (termMatch) conditions.push(termMatch);
      }
    }
    if (category && category.trim()) conditions.push(eq(products.category, category.trim()));
    if (activeOnly) conditions.push(eq(products.isActive, true));
    if (hideOutOfStock) conditions.push(gt(products.stock, 0));

    const where = conditions.length > 0 ? and(...conditions) : undefined;

    // Determine sort order
    let baseOrderByClauses;
    switch (sort) {
      case 'newest': baseOrderByClauses = [desc(products.createdAt)]; break;
      case 'price_asc': baseOrderByClauses = [asc(products.price), desc(products.createdAt)]; break;
      case 'price_desc': baseOrderByClauses = [desc(products.price), desc(products.createdAt)]; break;
      case 'name_asc': baseOrderByClauses = [asc(products.name)]; break;
      case 'name_desc': baseOrderByClauses = [desc(products.name)]; break;
      case 'bestseller':
      default:
        baseOrderByClauses = [desc(products.isBestseller), desc(products.createdAt)];
    }

    let orderByClauses = baseOrderByClauses;
    const isExplicitSort = sort === 'price_asc' || sort === 'price_desc' || sort === 'name_asc' || sort === 'name_desc';
    if (searchTerms.length > 0 && !isExplicitSort) {
      const escapedFull = search!.trim().replace(/[\\%_]/g, '\\$&');
      const fullPattern = `%${escapedFull}%`;
      const fullPrefixPattern = `${escapedFull}%`;
      const firstPrefixPattern = `${searchTerms[0].replace(/[\\%_]/g, '\\$&')}%`;

      const scoreParts: SQL[] = [
        sql`CASE WHEN ${products.name} ILIKE ${fullPrefixPattern} THEN 200 WHEN ${products.name} ILIKE ${firstPrefixPattern} THEN 120 WHEN COALESCE(${products.category}, '') ILIKE ${firstPrefixPattern} THEN 70 WHEN ${products.name} ILIKE ${fullPattern} THEN 40 ELSE 0 END`,
      ];
      for (const term of searchTerms) {
        const termPattern = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
        scoreParts.push(sql`CASE WHEN ${products.name} ILIKE ${termPattern} THEN 15 ELSE 0 END`);
        scoreParts.push(sql`CASE WHEN COALESCE(${products.category}, '') ILIKE ${termPattern} THEN 10 ELSE 0 END`);
      }
      const relevanceScore = sql`(${sql.join(scoreParts, sql` + `)})`;
      orderByClauses = [desc(relevanceScore), ...baseOrderByClauses];
    }

    const rows = await db.select()
      .from(products)
      .where(where)
      .orderBy(...orderByClauses)
      .limit(limit)
      .offset(offset);

    const [countResult] = await db.select({ count: sql<number>`count(*)` })
      .from(products)
      .where(where);

    return {
      products: rows,
      total: Number(countResult.count),
      pages: Math.ceil(Number(countResult.count) / limit),
      page,
    };
  }

  /** Get distinct product categories with item counts and a preview image */
  async getCategories(
    activeOnly = true,
    hideOutOfStock = false,
    customOrder?: string[],
  ): Promise<Array<{ name: string; count: number; image: string | null }>> {
    const conditions: SQL[] = [sql`TRIM(${products.category}) <> ''`];
    if (activeOnly) conditions.push(eq(products.isActive, true));
    if (hideOutOfStock) conditions.push(gt(products.stock, 0));

    const rows = await db.select({
      category: products.category,
      count: sql<number>`count(*)`,
    })
      .from(products)
      .where(and(...conditions))
      .groupBy(products.category)
      .orderBy(asc(products.category));

    const results: Array<{ name: string; count: number; image: string | null }> = [];
    for (const row of rows) {
      if (!row.category) continue;
      const sampleConditions: SQL[] = [eq(products.category, row.category)];
      if (activeOnly) sampleConditions.push(eq(products.isActive, true));
      const [sample] = await db.select({ id: products.id })
        .from(products)
        .where(and(...sampleConditions))
        .orderBy(desc(products.createdAt))
        .limit(1);
      let image: string | null = null;
      if (sample) {
        const imgs = await this.getImages(sample.id);
        const primary = imgs.find((i) => i.isPrimary) || imgs[0];
        image = primary?.url || null;
      }
      results.push({ name: row.category, count: Number(row.count), image });
    }
    if (Array.isArray(customOrder) && customOrder.length > 0) {
      const rankMap = new Map<string, number>();
      customOrder.forEach((catName, idx) => {
        const key = String(catName || '').trim().toLowerCase();
        if (key && !rankMap.has(key)) rankMap.set(key, idx);
      });
      results.sort((a, b) => {
        const ra = rankMap.get(a.name.trim().toLowerCase());
        const rb = rankMap.get(b.name.trim().toLowerCase());
        if (ra !== undefined && rb !== undefined) return ra - rb;
        if (ra !== undefined) return -1;
        if (rb !== undefined) return 1;
        return a.name.localeCompare(b.name, 'id');
      });
    }
    return results;
  }

  async getBySlug(slug: string) {
    const [product] = await db.select()
      .from(products)
      .where(eq(products.slug, slug))
      .limit(1);

    if (!product) return null;

    const images = await db.select()
      .from(productImages)
      .where(eq(productImages.productId, product.id))
      .orderBy(desc(productImages.isPrimary), asc(productImages.sortOrder));

    const variants = await db.select()
      .from(productVariants)
      .where(eq(productVariants.productId, product.id));

    return { ...product, images, variants };
  }

  async getById(id: string) {
    const [product] = await db.select()
      .from(products)
      .where(eq(products.id, id))
      .limit(1);

    if (!product) return null;

    const images = await db.select()
      .from(productImages)
      .where(eq(productImages.productId, id))
      .orderBy(desc(productImages.isPrimary), asc(productImages.sortOrder));

    const variants = await db.select()
      .from(productVariants)
      .where(eq(productVariants.productId, id));

    return { ...product, images, variants };
  }

  /** Get images for a product (without loading full product) */
  async getImages(productId: string) {
    return db.select()
      .from(productImages)
      .where(eq(productImages.productId, productId))
      .orderBy(desc(productImages.isPrimary), asc(productImages.sortOrder));
  }

  async ensureUniqueSlug(rawSlug: string, excludeId?: string): Promise<string> {
    const base = this.generateSlug(rawSlug) || `product-${Date.now().toString(36)}`;
    let candidate = base;
    for (let i = 2; i <= 21; i++) {
      const whereClause = excludeId
        ? and(eq(products.slug, candidate), ne(products.id, excludeId))
        : eq(products.slug, candidate);
      const [existing] = await db.select({ id: products.id }).from(products).where(whereClause).limit(1);
      if (!existing) return candidate;
      candidate = `${base}-${i}`;
    }
    return `${base}-${Date.now().toString(36)}`;
  }

  async create(data: {
    name: string; slug: string; sku?: string | null; category?: string | null; rack?: string | null; description?: string | null;
    price: number; wholesalePrice?: number | null; wholesaleMinQty?: number | null; weight: number; stock: number; minOrder?: number;
    metaTitle?: string | null; metaDescription?: string | null; ogImage?: string | null; allowDp?: boolean; condition?: string | null; isBestseller?: boolean; isActive?: boolean;
    customShippingEnabled?: boolean; customShippingPrice?: number;
  }) {
    const slug = await this.ensureUniqueSlug(data.slug || data.name);
    const [product] = await db.insert(products).values({
      ...data,
      slug,
      minOrder: data.minOrder || 1,
      allowDp: data.allowDp ?? false,
      condition: normalizeProductCondition(data.condition),
      isBestseller: data.isBestseller ?? false,
      customShippingEnabled: data.customShippingEnabled ?? false,
      customShippingPrice: Math.max(0, Math.round(data.customShippingPrice || 0)),
      isActive: data.isActive ?? true,
    }).returning();
    await this.invalidateSitemapCache();
    return product;
  }

  async update(id: string, data: Partial<{
    name: string; slug: string; sku: string | null; category: string | null; rack: string | null; description: string | null;
    price: number; wholesalePrice: number | null; wholesaleMinQty: number | null; weight: number; stock: number; minOrder: number;
    metaTitle: string | null; metaDescription: string | null; ogImage: string | null; allowDp: boolean; condition: string | null; isBestseller: boolean; isActive: boolean;
    customShippingEnabled: boolean; customShippingPrice: number;
  }>) {
    const payload = {
      ...data,
      ...(data.condition !== undefined ? { condition: normalizeProductCondition(data.condition) } : {}),
      updatedAt: new Date(),
    };
    if (data.slug !== undefined) {
      payload.slug = await this.ensureUniqueSlug(data.slug, id);
    }
    const [product] = await db.update(products)
      .set(payload)
      .where(eq(products.id, id))
      .returning();
    await this.invalidateSitemapCache();
    return product;
  }

  async delete(id: string) {
    await db.delete(products).where(eq(products.id, id));
    await this.invalidateSitemapCache();
  }

  async clearCategory(categoryName: string) {
    const clean = String(categoryName || '').trim().toLowerCase();
    if (!clean) return;
    await db.update(products)
      .set({ category: null, updatedAt: new Date() })
      .where(sql`LOWER(TRIM(${products.category})) = ${clean}`);
    await this.invalidateSitemapCache();
  }

  async renameCategory(oldName: string, newName: string) {
    const cleanOld = String(oldName || '').trim().toLowerCase();
    const cleanNew = String(newName || '').trim();
    if (!cleanOld || !cleanNew) return;
    await db.update(products)
      .set({ category: cleanNew, updatedAt: new Date() })
      .where(sql`LOWER(TRIM(${products.category})) = ${cleanOld}`);
    await this.invalidateSitemapCache();
  }

  async addImage(productId: string, url: string, isPrimary = false) {
    const [img] = await db.insert(productImages).values({ productId, url, isPrimary }).returning();
    return img;
  }

  async setPrimaryImage(productId: string, imageId: string) {
    // Unset all images for this product, then set the target one
    await db.update(productImages)
      .set({ isPrimary: false })
      .where(eq(productImages.productId, productId));
    await db.update(productImages)
      .set({ isPrimary: true })
      .where(eq(productImages.id, imageId));
  }

  async deleteImage(imageId: string) {
    const [img] = await db.delete(productImages).where(eq(productImages.id, imageId)).returning();
    return img;
  }

  async addVariant(productId: string, data: {
    name: string; size?: string; color?: string; price?: number; weight?: number; stock: number;
  }) {
    const [variant] = await db.insert(productVariants).values({ productId, ...data }).returning();
    return variant;
  }

  async deleteVariant(variantId: string) {
    await db.delete(productVariants).where(eq(productVariants.id, variantId));
  }

  /** Deduct stock from product or variant */
  async deductStock(productId: string, variantId?: string, qty = 1) {
    if (variantId) {
      await db.update(productVariants)
        .set({ stock: sql`GREATEST(${productVariants.stock} - ${qty}, 0)` })
        .where(eq(productVariants.id, variantId));
    } else {
      await db.update(products)
        .set({ stock: sql`GREATEST(${products.stock} - ${qty}, 0)` })
        .where(eq(products.id, productId));
    }
  }

  async toggleActive(id: string): Promise<boolean | null> {
    const [existing] = await db.select({ id: products.id, isActive: products.isActive })
      .from(products)
      .where(eq(products.id, id))
      .limit(1);
    if (!existing) return null;
    const nextState = !existing.isActive;
    await db.update(products)
      .set({ isActive: nextState, updatedAt: new Date() })
      .where(eq(products.id, id));
    await this.invalidateSitemapCache();
    return nextState;
  }

  /** Lightweight listing of active products for dynamic sitemap.xml generation */
  async listForSitemap(hideOutOfStock = false): Promise<Array<{ slug: string; category: string | null; updatedAt: Date | null; createdAt: Date | null }>> {
    const conditions: SQL[] = [eq(products.isActive, true)];
    if (hideOutOfStock) conditions.push(gt(products.stock, 0));
    return db.select({
      slug: products.slug,
      category: products.category,
      updatedAt: products.updatedAt,
      createdAt: products.createdAt,
    })
      .from(products)
      .where(and(...conditions))
      .orderBy(desc(products.updatedAt));
  }

  generateSlug(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }
}
