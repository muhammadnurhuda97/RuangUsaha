import { Controller, Get, Optional, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { ProductService } from '../services/product.service';
import { SessionService } from '../services/session.service';
import { SettingsService } from '../services/settings.service';
import { ShippingService } from '../services/shipping.service';
import { FlashSaleService, type ComputedFlashSale } from '../services/flash-sale.service';
import { getAuthFromRequest } from '../common/auth.helper';
import { i18nContext } from '../common/view.helper';
import {
  calculateLocalDeliveryCost,
  calculateRoadDistance,
  reverseGeocodeNominatim,
  searchGeocodeNominatim,
} from '../common/distance.helper';

@Controller()
export class CartController {
  constructor(
    private readonly authService: AuthService,
    private readonly productService: ProductService,
    private readonly sessionService: SessionService,
    private readonly settingsService: SettingsService,
    private readonly shippingService: ShippingService,
    @Optional() private readonly flashSaleService?: FlashSaleService,
  ) {}

  private getAuth(req: FastifyRequest) {
    return getAuthFromRequest(req, this.authService);
  }

  private async isWholesaleUser(userId?: string): Promise<boolean> {
    if (!userId || typeof this.authService.getUserById !== 'function') return false;
    const user = await this.authService.getUserById(userId);
    return user?.customerType === 'wholesale';
  }

  private resolveEffectivePrice(
    basePrice: number,
    product: { wholesalePrice?: number | null; wholesaleMinQty?: number | null; minOrder?: number | null },
    qty: number,
    isWholesale: boolean,
    flashSale?: ComputedFlashSale | null,
  ): number {
    let best = basePrice;
    if (flashSale && flashSale.finalPrice < best) {
      best = flashSale.finalPrice;
    }
    if (isWholesale && product.wholesalePrice != null && product.wholesalePrice >= 0) {
      const minQty = product.wholesaleMinQty || product.minOrder || 1;
      if (qty >= minQty && product.wholesalePrice < best) {
        best = product.wholesalePrice;
      }
    }
    return best;
  }

  @Post('/cart/add')
  async cartAdd(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const body = req.body as Record<string, string>;
    const productId = body.productId;
    const variantId = body.variantId || undefined;
    const qty = Math.max(1, parseInt(body.qty || '1', 10));

    const product = await this.productService.getById(productId);
    if (!product) return res.redirect('/', 302);

    let price = product.price;
    let stock = product.stock;
    let weight = product.weight;
    let variantLabel = '';

    if (variantId) {
      const variant = product.variants.find((v) => v.id === variantId);
      if (variant) {
        price = variant.price ?? product.price;
        stock = variant.stock;
        weight = variant.weight ?? product.weight;
        variantLabel = variant.name;
      }
    }

    if (stock <= 0) return res.redirect(`/product/${product.slug}`, 302);

    const finalQty = Math.min(qty, stock);
    const isWholesale = await this.isWholesaleUser(auth?.sub);
    const activeFlashRules = this.flashSaleService && typeof this.flashSaleService.getActiveRulesByProduct === 'function'
      ? await this.flashSaleService.getActiveRulesByProduct()
      : new Map();
    const flashSale = this.flashSaleService
      ? this.flashSaleService.resolveBestFlashSale(product.id, price, activeFlashRules)
      : null;
    price = this.resolveEffectivePrice(price, product, finalQty, isWholesale, flashSale);

    const primaryImage = product.images.find((i) => i.isPrimary) || product.images[0];

    const { sessionId } = await this.sessionService.getOrCreate(req, res, auth?.sub);
    await this.sessionService.addToCart(sessionId, {
      productId,
      variantId,
      name: product.name,
      variant: variantLabel || undefined,
      price,
      qty: finalQty,
      image: primaryImage?.url || undefined,
      weight,
      stock,
    });

    if (body.buyNow === '1') {
      return res.redirect('/checkout', 302);
    }

    return res.redirect('/cart', 302);
  }

  @Get('/cart')
  async cartPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const { sessionId, cart } = await this.sessionService.getCart(req, res, auth?.sub);
    const isWholesale = await this.isWholesaleUser(auth?.sub);
    const activeFlashRules = this.flashSaleService && typeof this.flashSaleService.getActiveRulesByProduct === 'function'
      ? await this.flashSaleService.getActiveRulesByProduct()
      : new Map();

    const cartItems = await Promise.all(
      cart.map(async (item) => {
        const product = await this.productService.getById(item.productId);
        let currentStock = product?.stock || 0;
        let basePrice = product ? product.price : item.price;
        if (item.variantId && product) {
          const variant = product.variants.find((v) => v.id === item.variantId);
          currentStock = variant?.stock ?? currentStock;
          if (variant?.price != null) basePrice = variant.price;
        }
        const flashSale = product && this.flashSaleService
          ? this.flashSaleService.resolveBestFlashSale(product.id, basePrice, activeFlashRules)
          : null;
        const effectivePrice = product
          ? this.resolveEffectivePrice(basePrice, product, item.qty, isWholesale, flashSale)
          : item.price;
        if (effectivePrice !== item.price && typeof this.sessionService.updateCartQty === 'function') {
          await this.sessionService.updateCartQty(sessionId, item.productId, item.variantId || undefined, item.qty, effectivePrice);
        }
        const wholesaleMinQty = product ? (product.wholesaleMinQty || product.minOrder || 1) : 1;
        const isWholesaleApplied = Boolean(
          isWholesale && product?.wholesalePrice != null && product.wholesalePrice >= 0 && effectivePrice === product.wholesalePrice && item.qty >= wholesaleMinQty,
        );
        const isFlashSaleApplied = Boolean(flashSale && effectivePrice === flashSale.finalPrice && flashSale.finalPrice < basePrice);
        const stockChanged = currentStock !== item.stock;
        return {
          ...item,
          slug: product?.slug || '',
          price: effectivePrice,
          basePrice,
          originalPrice: basePrice,
          flashSalePrice: flashSale?.finalPrice ?? null,
          flashSaleEvent: flashSale?.eventName || '',
          flashSaleDiscountPercent: flashSale?.discountPercent || 0,
          isFlashSaleApplied,
          wholesalePrice: product?.wholesalePrice ?? null,
          wholesaleMinQty,
          isWholesaleApplied,
          stock: currentStock,
          stockChanged,
          outOfStock: currentStock <= 0,
        };
      }),
    );

    const subtotal = cartItems.reduce((sum, i) => sum + i.price * i.qty, 0);

    return res.view('storefront/cart.ejs', {
      pageTitle: 'Shopping Cart',
      cartItems,
      subtotal,
      cartCount: cartItems.reduce((sum, i) => sum + i.qty, 0),
      isLoggedIn: !!auth,
      isWholesaleCustomer: isWholesale,
      ...i18nContext(req),
    });
  }

  @Post('/cart/update')
  async cartUpdate(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const body = (req.body as Record<string, string>) || {};
    const { sessionId } = await this.sessionService.getOrCreate(req, res, auth?.sub);

    const newQty = Math.max(0, parseInt(body.qty || '1', 10));
    const product = typeof this.productService.getById === 'function'
      ? await this.productService.getById(body.productId)
      : null;
    const isWholesale = await this.isWholesaleUser(auth?.sub);

    let basePrice = product ? product.price : 0;
    let maxStock = product ? product.stock : 0;
    if (body.variantId && product) {
      const variant = product.variants.find((v) => v.id === body.variantId);
      if (variant) {
        if (variant.price != null) basePrice = variant.price;
        maxStock = variant.stock;
      }
    }

    const finalQty = (newQty > 0 && maxStock > 0) ? Math.min(newQty, maxStock) : newQty;
    const activeFlashRules = this.flashSaleService && typeof this.flashSaleService.getActiveRulesByProduct === 'function'
      ? await this.flashSaleService.getActiveRulesByProduct()
      : new Map();
    const flashSale = product && this.flashSaleService
      ? this.flashSaleService.resolveBestFlashSale(product.id, basePrice, activeFlashRules)
      : null;
    const effectivePrice = product
      ? this.resolveEffectivePrice(basePrice, product, finalQty, isWholesale, flashSale)
      : undefined;

    const updatedCart = effectivePrice !== undefined
      ? await this.sessionService.updateCartQty(sessionId, body.productId, body.variantId || undefined, finalQty, effectivePrice)
      : await this.sessionService.updateCartQty(sessionId, body.productId, body.variantId || undefined, finalQty);

    const isAjax = req.headers?.['x-requested-with'] === 'XMLHttpRequest'
      || String(req.headers?.accept || '').includes('application/json');

    if (isAjax) {
      const cartList = Array.isArray(updatedCart) ? updatedCart : [];
      const subtotal = cartList.reduce((sum, i) => sum + i.price * i.qty, 0);
      const cartCount = cartList.reduce((sum, i) => sum + i.qty, 0);
      const wholesaleMinQty = product ? (product.wholesaleMinQty || product.minOrder || 1) : 1;
      const unitPrice = effectivePrice !== undefined ? effectivePrice : 0;
      const isWholesaleApplied = Boolean(
        isWholesale && product?.wholesalePrice != null && product.wholesalePrice >= 0 && unitPrice === product.wholesalePrice && finalQty >= wholesaleMinQty,
      );
      return res.send({
        ok: true,
        qty: finalQty,
        unitPrice,
        basePrice,
        originalPrice: basePrice,
        isFlashSaleApplied: Boolean(flashSale && unitPrice === flashSale.finalPrice && flashSale.finalPrice < basePrice),
        flashSaleDiscountPercent: flashSale?.discountPercent || 0,
        wholesalePrice: product?.wholesalePrice ?? null,
        wholesaleMinQty,
        isWholesaleApplied,
        itemSubtotal: unitPrice * finalQty,
        subtotal,
        cartCount,
      });
    }

    return res.redirect('/cart', 302);
  }

  @Post('/cart/remove')
  async cartRemove(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const body = (req.body as Record<string, string>) || {};
    const { sessionId } = await this.sessionService.getOrCreate(req, res, auth?.sub);

    const updatedCart = await this.sessionService.removeFromCart(sessionId, body.productId, body.variantId || undefined);

    const isAjax = req.headers?.['x-requested-with'] === 'XMLHttpRequest'
      || String(req.headers?.accept || '').includes('application/json');

    if (isAjax) {
      const cartList = Array.isArray(updatedCart) ? updatedCart : [];
      const subtotal = cartList.reduce((sum, i) => sum + i.price * i.qty, 0);
      const cartCount = cartList.reduce((sum, i) => sum + i.qty, 0);
      return res.send({ ok: true, subtotal, cartCount });
    }

    return res.redirect('/cart', 302);
  }

  /* ── Shipping AJAX ─────────────────────────────── */

  @Get('/api/shipping/search')
  async shippingSearch(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const query = (req.query as any).q || '';
    if (!query || query.length < 2) return res.send({ results: [] });

    const results = await this.shippingService.searchDestination(query, 10);
    return res.send({ results });
  }

  @Post('/api/shipping/calculate')
  async shippingCalculate(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const body = req.body as Record<string, string>;
    const { destination } = body;

    if (!destination) {
      console.log('[checkout:debug] /api/shipping/calculate — no destination');
      return res.send({ services: [], error: 'Destination not selected.' });
    }

    const shippingMode = (await this.settingsService.get('shipping_mode')) || 'custom';
    const rajaOngkirEnabled = (await this.settingsService.get('rajaongkir_enabled')) === 'true';

    console.log('[checkout:debug] /api/shipping/calculate', { shippingMode, rajaOngkirEnabled, destination });

    let customServices: any[] = [];
    if (shippingMode === 'custom' || shippingMode === 'both') {
      const methods = await this.settingsService.getActiveShippingMethods();
      console.log('[checkout:debug] custom shipping methods loaded:', methods.length);
      customServices = methods.map((m) => ({
        courier: m.name,
        service: m.description || m.name,
        cost: m.cost,
        description: m.description || null,
        etd: '—',
      }));
    }

    if (shippingMode === 'custom' || !rajaOngkirEnabled) {
      console.log('[checkout:debug] returning custom-only, services:', customServices.length);
      return res.send({
        services: customServices,
        error: !customServices.length ? 'No shipping methods available. Please contact the seller.' : undefined,
      });
    }

    const rajaOngkirServices: any[] = [];
    if (shippingMode === 'rajaongkir' || shippingMode === 'both') {
      const origin = await this.settingsService.get('origin_city');
      console.log('[checkout:debug] origin city:', origin || '<not set>');

      if (!origin) {
        console.log('[checkout:debug] no origin, returning custom with error');
        return res.send({
          services: customServices,
          error: customServices.length ? 'RajaOngkir shipping unavailable — origin city not configured.' : 'Origin city not configured. Please contact the seller.',
        });
      }

      const auth = this.getAuth(req);
      const { cart } = await this.sessionService.getCart(req, res, auth?.sub);
      const totalWeight = cart.reduce((sum, item) => sum + (item.weight * item.qty), 0);

      console.log('[checkout:debug] cart items:', cart.length, 'total weight (grams):', totalWeight);

      if (totalWeight <= 0) {
        console.log('[checkout:debug] total weight is 0, returning custom-only');
        return res.send({
          services: customServices,
          error: !customServices.length ? 'Unable to calculate shipping — cart has no weight.' : undefined,
        });
      }

      console.log('[checkout:debug] calling shippingService.calculateCost with', { origin, destination, totalWeight });
      const services = await this.shippingService.calculateCost(origin, destination, totalWeight);
      console.log('[checkout:debug] rajaongkir returned', services.length, 'services');
      if (services.length > 0) {
        rajaOngkirServices.push(...services);
      } else if (!customServices.length) {
        console.log('[checkout:debug] no rajaongkir services and no custom, returning error');
        return res.send({ services: [], error: 'No shipping services available for this destination. Please try a different location.' });
      }
    }

    const allServices = [...customServices, ...rajaOngkirServices];
    console.log('[checkout:debug] final services:', allServices.length);
    return res.send({ services: allServices });
  }

  /* ── Geo & Distance-based Local Shipping AJAX ───── */

  @Get('/api/geo/reverse')
  async geoReverse(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const q = (req.query as Record<string, string>) || {};
    const lat = parseFloat(q.lat);
    const lng = parseFloat(q.lng);
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      return res.status(400).send({ ok: false, error: 'Koordinat tidak valid.' });
    }
    const result = await reverseGeocodeNominatim(lat, lng);
    return res.send({ ok: !!result, address: result });
  }

  @Get('/api/geo/search')
  async geoSearch(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const query = String((req.query as Record<string, string>)?.q || '').trim();
    if (query.length < 2) return res.send({ results: [] });
    const results = await searchGeocodeNominatim(query);
    return res.send({ results });
  }

  @Post('/api/shipping/calculate-distance')
  async shippingCalculateDistance(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const body = (req.body as Record<string, any>) || {};
    const destLat = parseFloat(String(body.lat ?? ''));
    const destLng = parseFloat(String(body.lng ?? ''));

    if (Number.isNaN(destLat) || Number.isNaN(destLng)) {
      return res.send({ ok: false, enabled: false, inRange: false, message: 'Koordinat tujuan belum dipilih.' });
    }

    const s = await this.settingsService.getMany([
      'store_lat',
      'store_lng',
      'local_delivery_enabled',
      'local_delivery_name',
      'local_delivery_base_km',
      'local_delivery_base_cost',
      'local_delivery_per_km',
      'local_delivery_max_km',
    ]);

    const enabled = s.local_delivery_enabled === 'true';
    if (!enabled) {
      return res.send({ ok: true, enabled: false, inRange: false });
    }

    const originLat = parseFloat(s.store_lat || '');
    const originLng = parseFloat(s.store_lng || '');
    if (Number.isNaN(originLat) || Number.isNaN(originLng)) {
      return res.send({
        ok: false,
        enabled: true,
        inRange: false,
        message: 'Koordinat outlet toko belum diatur oleh admin.',
      });
    }

    const road = await calculateRoadDistance(
      { lat: originLat, lng: originLng },
      { lat: destLat, lng: destLng },
    );

    const baseKm = parseFloat(s.local_delivery_base_km || '3');
    const baseCost = parseInt(s.local_delivery_base_cost || '5000', 10);
    const perKmCost = parseInt(s.local_delivery_per_km || '2000', 10);
    const maxRadiusKm = parseFloat(s.local_delivery_max_km || '15');
    const serviceName = (s.local_delivery_name || 'Kurir Toko').trim();

    const calc = calculateLocalDeliveryCost(road.distanceKm, {
      baseKm: Number.isNaN(baseKm) ? 3 : baseKm,
      baseCost: Number.isNaN(baseCost) ? 5000 : baseCost,
      perKmCost: Number.isNaN(perKmCost) ? 2000 : perKmCost,
      maxRadiusKm: Number.isNaN(maxRadiusKm) ? 15 : maxRadiusKm,
    });

    return res.send({
      ok: true,
      enabled: true,
      inRange: calc.inRange,
      distanceKm: road.distanceKm,
      durationMin: road.durationMin,
      source: road.source,
      serviceName,
      cost: calc.cost,
      maxRadiusKm: Number.isNaN(maxRadiusKm) ? 15 : maxRadiusKm,
      message: calc.inRange
        ? null
        : `Alamat berada di luar jangkauan ${serviceName} (${road.distanceKm} km, maks. ${Number.isNaN(maxRadiusKm) ? 15 : maxRadiusKm} km).`,
    });
  }
}
