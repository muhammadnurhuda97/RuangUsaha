import { Controller, Get, Optional, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { ProductService } from '../services/product.service';
import { SessionService } from '../services/session.service';
import { SettingsService } from '../services/settings.service';
import { OrderService } from '../services/order.service';
import { EmailService } from '../services/email.service';
import { AddressService } from '../services/address.service';
import { XenditService } from '../services/xendit.service';
import { FlashSaleService } from '../services/flash-sale.service';
import { WhatsappGatewayService } from '../services/whatsapp-gateway.service';
import { RealtimeEventsService } from '../services/realtime-events.service';
import { getAuthFromRequest } from '../common/auth.helper';
import { i18nContext } from '../common/view.helper';
import { normalizeIndonesianPhone } from '../common/phone.helper';
import { getBankLogoDataUri } from '../common/indonesian-banks';
import { calculateLocalDeliveryCost, calculateRoadDistance } from '../common/distance.helper';
import { resolveBaseUrl } from '../common/url.helper';

const DEFAULT_WHATSAPP_TEMPLATE = `Halo, saya ingin memesan dari pesanan #{order_number}.
Nama: {customer_name}
Metode Pengambilan: {fulfillment}

Pesanan:
{items}

Total: {total}

Mohon konfirmasi pesanan saya. Terima kasih!`;

@Controller()
export class CheckoutController {
  constructor(
    private readonly authService: AuthService,
    private readonly productService: ProductService,
    private readonly sessionService: SessionService,
    private readonly settingsService: SettingsService,
    private readonly orderService: OrderService,
    private readonly emailService: EmailService,
    private readonly addressService: AddressService,
    private readonly xenditService: XenditService,
    @Optional() private readonly flashSaleService?: FlashSaleService,
    @Optional() private readonly waGatewayService?: WhatsappGatewayService,
    @Optional() private readonly realtimeEvents?: RealtimeEventsService,
  ) {}

  private async enrichCartWithCurrentPrices(cart: any[], auth: any) {
    if (!Array.isArray(cart) || cart.length === 0) return [];
    const canLookupProduct = typeof this.productService?.getById === 'function';
    const hasActiveFlash = Boolean(this.flashSaleService && typeof this.flashSaleService.getActiveRulesByProduct === 'function');
    if (!canLookupProduct && !hasActiveFlash) return cart;

    let isWholesale = false;
    if (auth?.sub && typeof this.authService?.getUserById === 'function') {
      const user = await this.authService.getUserById(auth.sub);
      isWholesale = user?.customerType === 'wholesale';
    }
    const activeFlashRules = hasActiveFlash
      ? await this.flashSaleService!.getActiveRulesByProduct()
      : new Map();

    return Promise.all(
      cart.map(async (item) => {
        const product = canLookupProduct ? await this.productService.getById(item.productId) : null;
        let basePrice = product ? product.price : item.price;
        if (item.variantId && product?.variants) {
          const variant = product.variants.find((v: any) => v.id === item.variantId);
          if (variant?.price != null) basePrice = variant.price;
        }
        const flashSale = this.flashSaleService
          ? this.flashSaleService.resolveBestFlashSale(item.productId, basePrice, activeFlashRules)
          : null;

        let effectivePrice = basePrice;
        if (flashSale && flashSale.finalPrice < effectivePrice) {
          effectivePrice = flashSale.finalPrice;
        }
        if (isWholesale && product?.wholesalePrice != null && product.wholesalePrice >= 0) {
          const minQty = product.wholesaleMinQty || product.minOrder || 1;
          if (item.qty >= minQty && product.wholesalePrice < effectivePrice) {
            effectivePrice = product.wholesalePrice;
          }
        }
        const isFlashSaleApplied = Boolean(flashSale && effectivePrice === flashSale.finalPrice && flashSale.finalPrice < basePrice);
        return {
          ...item,
          price: effectivePrice,
          originalPrice: basePrice,
          isFlashSaleApplied,
          flashSaleEvent: flashSale?.eventName || '',
          flashSaleDiscountPercent: flashSale?.discountPercent || 0,
          allowDp: Boolean((product as any)?.allowDp ?? item.allowDp),
          customShippingEnabled: Boolean((product as any)?.customShippingEnabled),
          customShippingPrice: Math.max(0, Number((product as any)?.customShippingPrice || 0)),
        };
      }),
    );
  }

  private resolveProductCustomShipping(enrichedCart: any[]): { active: boolean; price: number; productNames: string[] } {
    const enabledItems = (enrichedCart || []).filter((item) => Boolean(item?.customShippingEnabled));
    if (enabledItems.length === 0) {
      return { active: false, price: 0, productNames: [] };
    }
    const maxPrice = enabledItems.reduce(
      (max, item) => Math.max(max, Math.max(0, Number(item.customShippingPrice || 0))),
      0,
    );
    return {
      active: true,
      price: maxPrice,
      productNames: enabledItems.map((i) => String(i.name || '')).filter(Boolean),
    };
  }

  private getAuth(req: FastifyRequest) {
    return getAuthFromRequest(req, this.authService);
  }

  @Get('/checkout/check-account')
  async checkAccount(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const email = String((req.query as Record<string, string>)?.email || '').trim();
    if (!email || email.length < 5 || !email.includes('@')) {
      return res.send({ exists: false });
    }
    const exists = typeof this.authService.hasRegisteredAccount === 'function'
      ? await this.authService.hasRegisteredAccount(email)
      : false;
    return res.send({ exists });
  }

  @Get('/checkout')
  async checkoutPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const { cart } = await this.sessionService.getCart(req, res, auth?.sub);

    if (cart.length === 0) return res.redirect('/cart', 302);

    const enrichedCart = await this.enrichCartWithCurrentPrices(cart, auth);
    const subtotal = enrichedCart.reduce((sum, i) => sum + i.price * i.qty, 0);

    const taxRates = await this.settingsService.getTaxRates();
    const taxEnabled = (await this.settingsService.get('tax_enabled')) === 'true';
    const activeTaxes = taxEnabled ? taxRates.filter((t) => t.isActive) : [];

    let taxTotal = 0;
    for (const tax of activeTaxes) {
      taxTotal += Math.round(subtotal * (parseFloat(tax.rate) / 100));
    }

    const shippingMode = (await this.settingsService.get('shipping_mode')) || 'custom';
    const customMethods = (shippingMode === 'custom' || shippingMode === 'both')
      ? await this.settingsService.getActiveShippingMethods()
      : [];

    const localDeliveryEnabled = (await this.settingsService.get('local_delivery_enabled')) === 'true';
    const localDeliveryName = (await this.settingsService.get('local_delivery_name')) || 'Kurir Toko';
    const storeLat = (await this.settingsService.get('store_lat')) || '';
    const storeLng = (await this.settingsService.get('store_lng')) || '';

    const rajaOngkirEnabled = (await this.settingsService.get('rajaongkir_enabled')) === 'true';
    const rajaOngkirApiKey = await this.settingsService.get('rajaongkir_api_key');
    const originCity = await this.settingsService.get('origin_city');
    const needsRajaOngkir = (shippingMode === 'rajaongkir' || shippingMode === 'both');
    const rajaOngkirActive = Boolean(needsRajaOngkir && rajaOngkirEnabled);
    const rajaOngkirConfigured = Boolean(rajaOngkirApiKey && originCity);
    const rajaOngkirReady = (needsRajaOngkir && !localDeliveryEnabled) ? rajaOngkirConfigured : true;

    const bankAccounts = await this.settingsService.getBankAccounts();
    const activeBanks = bankAccounts
      .filter((b) => b.isActive)
      .map((b) => ({ ...b, logoUrl: b.logoUrl || getBankLogoDataUri(b.bankName) }));

    const xenditEnabled = (await this.settingsService.get('xendit_enabled')) === 'true';
    const manualEnabled = (await this.settingsService.get('manual_transfer_enabled')) === 'true';
    const cashEnabled = (await this.settingsService.get('cash_enabled')) !== 'false';

    const deliveryEnabledSetting = await this.settingsService.get('delivery_enabled');
    const deliveryEnabled = (deliveryEnabledSetting !== 'false') || localDeliveryEnabled;

    const whatsappNumber = (await this.settingsService.get('whatsapp_number')) || '';
    const whatsappEnabled = (await this.settingsService.get('whatsapp_enabled')) === 'true';
    const pickupStoreAddress = (await this.settingsService.get('store_address'))
      || (await this.settingsService.get('pickup_store_address'))
      || '';
    const storeMapsUrl = (await this.settingsService.get('store_maps_url')) || '';

    const isWhatsAppOnly = !xenditEnabled && !manualEnabled;

    let savedAddresses: any[] = [];
    let currentUser: { name: string; email: string; phone: string } | null = null;
    if (auth) {
      savedAddresses = await this.addressService.listByUser(auth.sub);
      if (typeof this.authService.getUserById === 'function') {
        const user = await this.authService.getUserById(auth.sub);
        if (user) {
          currentUser = {
            name: user.name || '',
            email: user.email || '',
            phone: user.phone || '',
          };
        }
      }
    }

    const query = (req.query as Record<string, string>) || {};
    const checkoutError = String(query.error || '').trim();
    const dpEligible = enrichedCart.some((i) => Boolean(i.allowDp));

    const productCustomShipping = this.resolveProductCustomShipping(enrichedCart);
    const initialShipping = deliveryEnabled && productCustomShipping.active ? productCustomShipping.price : 0;

    // Jika produk mengaktifkan custom ongkir, nonaktifkan RajaOngkir & ekspedisi lain (hanya Kurir Toko)
    const effectiveCustomMethods = productCustomShipping.active ? [] : customMethods;
    const effectiveRajaOngkirActive = productCustomShipping.active ? false : rajaOngkirActive;
    const effectiveRajaOngkirReady = productCustomShipping.active ? true : rajaOngkirReady;
    const effectiveShippingMode = productCustomShipping.active ? 'local_only' : shippingMode;

    return res.view('storefront/checkout.ejs', {
      pageTitle: 'Checkout',
      checkoutError,
      cartItems: enrichedCart,
      dpEligible,
      subtotal,
      shipping: initialShipping,
      tax: taxTotal,
      total: subtotal + taxTotal + initialShipping,
      productCustomShipping,
      couriers: [],
      bankAccounts: activeBanks,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      isLoggedIn: !!auth,
      currentUser,
      xenditEnabled,
      manualEnabled,
      cashEnabled,
      deliveryEnabled,
      isWhatsAppOrder: isWhatsAppOnly,
      whatsAppNumber: whatsappNumber,
      pickupStoreAddress,
      storeMapsUrl,
      localDeliveryEnabled,
      localDeliveryName,
      storeLat,
      storeLng,
      savedAddresses,
      customShippingMethods: effectiveCustomMethods,
      rajaOngkirReady: effectiveRajaOngkirReady,
      rajaOngkirActive: effectiveRajaOngkirActive,
      rajaOngkirConfigured,
      shippingMode: effectiveShippingMode,
      ...i18nContext(req),
    });
  }

  @Post('/checkout/submit')
  async checkoutSubmit(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const body = req.body as Record<string, string>;
    const { sessionId, cart } = await this.sessionService.getCart(req, res, auth?.sub);

    if (cart.length === 0) return res.redirect('/cart', 302);

    const enrichedCart = await this.enrichCartWithCurrentPrices(cart, auth);
    const subtotal = enrichedCart.reduce((sum, i) => sum + i.price * i.qty, 0);

    const taxRates = await this.settingsService.getTaxRates();
    const taxEnabled = (await this.settingsService.get('tax_enabled')) === 'true';
    const activeTaxes = taxEnabled ? taxRates.filter((t) => t.isActive) : [];
    let taxTotal = 0;
    for (const tax of activeTaxes) {
      taxTotal += Math.round(subtotal * (parseFloat(tax.rate) / 100));
    }

    const deliveryEnabledSetting = await this.settingsService.get('delivery_enabled');
    const localDeliveryEnabled = (await this.settingsService.get('local_delivery_enabled')) === 'true';
    const deliveryEnabled = (deliveryEnabledSetting !== 'false') || localDeliveryEnabled;
    const isPickup = !deliveryEnabled || body.fulfillmentMethod === 'pickup';

    let shippingCost = parseInt(body.shippingCost || '0', 10);
    let courier = body.courier || undefined;
    let courierService = body.courierService || undefined;

    const pickupStoreAddress = (await this.settingsService.get('store_address'))
      || (await this.settingsService.get('pickup_store_address'))
      || '';

    if (isPickup) {
      shippingCost = 0;
      courier = 'pickup';
      courierService = 'Ambil di Toko / Outlet';
    }

    const total = subtotal + taxTotal + shippingCost;

    const xenditEnabled = (await this.settingsService.get('xendit_enabled')) === 'true';
    const manualEnabled = (await this.settingsService.get('manual_transfer_enabled')) === 'true';
    const cashEnabled = (await this.settingsService.get('cash_enabled')) !== 'false';
    const isWhatsAppOnly = !xenditEnabled && !manualEnabled;

    let paymentMethod = body.paymentMethod as 'xendit' | 'manual_transfer' | 'whatsapp';
    if (!paymentMethod && isWhatsAppOnly) {
      paymentMethod = 'whatsapp';
    }
    if (!paymentMethod) return res.redirect('/checkout', 302);

    if (paymentMethod === 'xendit' && !xenditEnabled) {
      return res.redirect('/checkout', 302);
    }
    if (paymentMethod === 'manual_transfer' && !manualEnabled) {
      return res.redirect('/checkout', 302);
    }

    const expireHours = parseInt((await this.settingsService.get('auto_expire_hours')) || '24', 10);
    const currencies = await this.settingsService.getCurrencies();
    const defaultCurrency = currencies.find((c) => c.isDefault);
    const currency = defaultCurrency?.code || 'IDR';

    let currentUser: any = null;
    if (auth?.sub && typeof this.authService.getUserById === 'function') {
      currentUser = await this.authService.getUserById(auth.sub);
    }

    let savedAddr: any = null;
    let shippingAddress: Record<string, unknown>;
    if (isPickup) {
      const resolvedPhone = body.phone || currentUser?.phone || '';
      shippingAddress = {
        recipientName: body.recipientName || body.name || currentUser?.name || '',
        phone: normalizeIndonesianPhone(resolvedPhone) || resolvedPhone,
        email: body.email || currentUser?.email || '',
        addressLine: pickupStoreAddress ? `Ambil di Outlet: ${pickupStoreAddress}` : 'Ambil di Toko / Outlet',
        notes: body.notes || body.addressLine || '',
        city: 'Toko / Outlet',
        province: '',
        postalCode: '',
      };
    } else {
      savedAddr = await this.resolveAddress(body, auth);
      shippingAddress = this.buildShippingAddress(body, auth, savedAddr, currentUser);
    }

    if (paymentMethod === 'manual_transfer' && body.bankAccount) {
      const selectedBankAccountId = String(body.bankAccount).trim();
      if (selectedBankAccountId) {
        shippingAddress.selectedBankAccountId = selectedBankAccountId;
      }
    }

    const productCustomShipping = this.resolveProductCustomShipping(enrichedCart);
    const localDeliveryName = ((await this.settingsService.get('local_delivery_name')) || 'Kurir Toko').trim();

    if (!isPickup && productCustomShipping.active) {
      const normalizedCourier = String(courier || '').trim().toLowerCase();
      const allowedLocal = localDeliveryName.toLowerCase();
      if (normalizedCourier && normalizedCourier !== allowedLocal && normalizedCourier !== 'ongkir khusus produk') {
        return res.redirect(
          '/checkout?error=' + encodeURIComponent(`Produk dengan tarif ongkir custom hanya tersedia untuk pengiriman ${localDeliveryName} atau Ambil di Outlet (ekspedisi lain tidak tersedia).`),
          302,
        );
      }
      courier = localDeliveryName;
    }

    let finalTotal = total;
    if (!isPickup && localDeliveryEnabled) {
      const isUsingLocalCourier = courier === localDeliveryName || !courier;
      if (!isUsingLocalCourier && paymentMethod === 'whatsapp') {
        return res.redirect(
          '/checkout?error=' + encodeURIComponent('Pembayaran Tunai hanya berlaku untuk Ambil di Outlet atau pengiriman Kurir Toko di dalam radius jangkauan.'),
          302,
        );
      }
      if (isUsingLocalCourier) {
        const originLat = parseFloat((await this.settingsService.get('store_lat')) || '');
        const originLng = parseFloat((await this.settingsService.get('store_lng')) || '');
        if (!Number.isNaN(originLat) && !Number.isNaN(originLng)) {
          const destLat = parseFloat(String(savedAddr?.latitude || body.latitude || ''));
          const destLng = parseFloat(String(savedAddr?.longitude || body.longitude || ''));
          if (Number.isNaN(destLat) || Number.isNaN(destLng)) {
            return res.redirect(
              '/checkout?error=' + encodeURIComponent('Silakan tentukan titik lokasi di peta atau pilih alamat berkoordinat untuk Kurir Toko.'),
              302,
            );
          }
          const road = await calculateRoadDistance(
            { lat: originLat, lng: originLng },
            { lat: destLat, lng: destLng },
          );
          const baseKm = parseFloat((await this.settingsService.get('local_delivery_base_km')) || '3');
          const baseCost = parseInt((await this.settingsService.get('local_delivery_base_cost')) || '5000', 10);
          const perKmCost = parseInt((await this.settingsService.get('local_delivery_per_km')) || '2000', 10);
          const maxRadiusKm = parseFloat((await this.settingsService.get('local_delivery_max_km')) || '15');
          const calc = calculateLocalDeliveryCost(road.distanceKm, {
            baseKm: Number.isNaN(baseKm) ? 3 : baseKm,
            baseCost: Number.isNaN(baseCost) ? 5000 : baseCost,
            perKmCost: Number.isNaN(perKmCost) ? 2000 : perKmCost,
            maxRadiusKm: Number.isNaN(maxRadiusKm) ? 15 : maxRadiusKm,
          });
          if (!calc.inRange) {
            return res.redirect(
              '/checkout?error=' + encodeURIComponent(`Alamat berada di luar jangkauan ${localDeliveryName} (${road.distanceKm} km, maks. ${Number.isNaN(maxRadiusKm) ? 15 : maxRadiusKm} km). Silakan ubah lokasi atau pilih Ambil di Outlet.`),
              302,
            );
          }
          shippingCost = calc.cost;
          courier = localDeliveryName;
          courierService = `${road.distanceKm} km (±${road.durationMin} menit)`;
          finalTotal = subtotal + taxTotal + shippingCost;
        }
      }
    }

    if (!isPickup && productCustomShipping.active) {
      shippingCost = productCustomShipping.price;
      courier = localDeliveryName;
      courierService = courierService ? `${courierService} (Tarif Custom Produk)` : 'Tarif Custom Produk';
      finalTotal = subtotal + taxTotal + shippingCost;
    }

    const items = enrichedCart.map((item) => {
      const hasDiscount = Number(item.originalPrice || 0) > Number(item.price || 0);
      return {
        productId: item.productId,
        variantId: item.variantId || null,
        name: item.name,
        variant: item.variant || null,
        price: item.price,
        originalPrice: hasDiscount ? item.originalPrice : null,
        discountAmount: hasDiscount ? (Number(item.originalPrice) - Number(item.price)) : 0,
        isFlashSale: Boolean(item.isFlashSaleApplied),
        flashSaleEvent: item.isFlashSaleApplied ? (item.flashSaleEvent || 'Flash Sale') : null,
        discountPercent: item.isFlashSaleApplied ? (item.flashSaleDiscountPercent || 0) : 0,
        allowDp: Boolean(item.allowDp),
        qty: item.qty,
        image: item.image || null,
        weight: item.weight,
      };
    });

    const dpEligible = enrichedCart.some((item) => Boolean(item.allowDp));
    const wantsDp = body.paymentScheme === 'dp';
    if (wantsDp && !dpEligible) {
      return res.redirect(
        '/checkout?error=' + encodeURIComponent('Pembayaran DP tidak tersedia untuk produk di keranjang Anda.'),
        302,
      );
    }

    let isDp = false;
    let dpAmount = 0;
    let remainingAmount = 0;
    if (wantsDp && dpEligible) {
      const productNetTotal = Math.max(0, finalTotal - shippingCost);
      const parsedDp = parseInt(String(body.dpAmount || '').replace(/[^\d]/g, ''), 10);
      if (!Number.isFinite(parsedDp) || parsedDp <= 0 || parsedDp >= productNetTotal) {
        return res.redirect(
          '/checkout?error=' + encodeURIComponent('Nominal DP harus lebih dari Rp 0 dan lebih kecil dari total harga produk (di luar ongkir).'),
          302,
        );
      }
      isDp = true;
      dpAmount = parsedDp;
      remainingAmount = Math.max(0, productNetTotal - parsedDp);
    }

    for (const item of cart) {
      await this.productService.deductStock(item.productId, item.variantId, item.qty);
    }

    let resolvedCustomerId = auth?.sub;
    if (!auth) {
      const customerName = (body.name || body.recipientName || 'Pelanggan').trim();
      if (body.checkoutMode === 'register' && body.email && body.password && body.password.length >= 6 && typeof this.authService.register === 'function') {
        const reg = await this.authService.register({
          email: body.email.trim(),
          password: body.password,
          name: customerName,
          phone: body.phone,
        });
        if (reg && 'user' in reg && reg.user) {
          resolvedCustomerId = reg.user.id;
          if (typeof this.authService.signToken === 'function' && typeof (res as any).setCookie === 'function') {
            const token = this.authService.signToken(reg.user as any);
            (res as any).setCookie('token', token, {
              path: '/',
              httpOnly: true,
              sameSite: 'lax',
              maxAge: 7 * 24 * 60 * 60,
              secure: process.env.NODE_ENV === 'production',
            });
          }
        }
      }
      if (!resolvedCustomerId && typeof this.authService.upsertGuestCustomer === 'function') {
        const guest = await this.authService.upsertGuestCustomer({
          name: customerName,
          email: body.email,
          phone: body.phone,
        });
        if (guest?.id) resolvedCustomerId = guest.id;
      }
    }

    const rawInputAddress = String((!isPickup ? shippingAddress.addressLine : '') || '').trim();
    if (!isPickup && !body.savedAddressId && resolvedCustomerId && rawInputAddress && typeof this.addressService.create === 'function') {
      try {
        await this.addressService.create(resolvedCustomerId, {
          label: (body.addressLabel || body.label || 'Utama').trim(),
          recipientName: String(shippingAddress.recipientName || body.name || currentUser?.name || 'Pelanggan'),
          phone: String(shippingAddress.phone || body.recipientPhone || body.phone || currentUser?.phone || ''),
          addressLine: rawInputAddress,
          city: String(shippingAddress.city || ''),
          province: String(shippingAddress.province || ''),
          postalCode: String(shippingAddress.postalCode || ''),
          latitude: body.latitude || null,
          longitude: body.longitude || null,
          isDefault: true,
        });
      } catch (err) {
        console.warn('[checkout] Failed to save address to address book:', err);
      }
    }

    const order = await this.orderService.create({
      customerId: resolvedCustomerId,
      paymentMethod,
      subtotal,
      taxTotal,
      shippingCost,
      total: finalTotal,
      isDp,
      dpAmount,
      remainingAmount,
      currency,
      items,
      shippingAddress,
      courier,
      courierService,
      expiresInHours: expireHours,
    });

    await this.sessionService.clearCart(sessionId);

    const recipientLabel = (shippingAddress as any)?.recipientName || 'Pelanggan';
    const formattedTotal = new Intl.NumberFormat('id-ID').format(Math.round(Number(order.total) || 0));
    this.realtimeEvents?.emit({
      type: 'order:created',
      title: `Pesanan Baru #${order.orderNumber}`,
      body: `${recipientLabel} · Rp ${formattedTotal}`,
      url: `/admin/orders/${order.id}`,
      meta: { orderId: order.id, orderNumber: order.orderNumber, total: order.total },
    });

    const amountDueNow = isDp ? dpAmount : finalTotal;
    let paymentUrl: string | null = null;
    if (paymentMethod === 'xendit') {
      paymentUrl = await this.createXenditInvoice(req, order, amountDueNow, shippingAddress, currency, items);
    } else if (paymentMethod === 'whatsapp') {
      const waNumber = (await this.settingsService.get('whatsapp_number')) || '';
      const customTemplate = await this.settingsService.get('whatsapp_template');
      const waUrl = this.buildWhatsAppUrl(waNumber, customTemplate, order, items, finalTotal, currency, shippingAddress, courierService);
      if (waUrl) {
        paymentUrl = waUrl;
        await this.orderService.updatePaymentInfo(order.id, '', waUrl);
      }
    }

    // Bypass SMTP silently if whatsapp or error
    try {
      await this.sendOrderEmail(paymentMethod, order, currency, items, shippingAddress, paymentUrl);
    } catch (err) {
      console.warn('[checkout] Failed to send order email, continuing silently:', err);
    }

    // Kirim notifikasi WA Gateway otomatis saat checkout berhasil (non-blocking)
    if (this.waGatewayService) {
      try {
        const storeName = (await this.settingsService.get('store_name')) || 'RuangUsaha';
        const baseUrl = resolveBaseUrl(req);

        await this.waGatewayService.notifyOrderCreated?.(order, {
          storeName,
          baseUrl,
          paymentUrl,
        });

        if (paymentMethod === 'manual_transfer' && typeof this.waGatewayService.scheduleManualTransferReminder === 'function') {
          const allBanks = typeof this.settingsService.getBankAccounts === 'function'
            ? await this.settingsService.getBankAccounts()
            : [];
          const activeBanks = allBanks.filter((b: any) => b.isActive);
          this.waGatewayService.scheduleManualTransferReminder(
            order.id,
            () => this.orderService.getById(order.id),
            { storeName, baseUrl, bankAccounts: activeBanks },
          );
        }
      } catch (err) {
        console.warn('[checkout] Failed to send WA notification to customer:', err);
      }
    }

    if (paymentMethod === 'manual_transfer') {
      return res.redirect(`/payment/confirm/${order.id}`, 302);
    }

    if (paymentMethod === 'xendit' && paymentUrl) {
      return res.redirect(paymentUrl, 302);
    }

    if (paymentMethod === 'whatsapp') {
      return res.redirect(`/checkout/success/${order.id}?wa=1`, 302);
    }

    return res.redirect(`/checkout/success/${order.id}`, 302);
  }

  @Get('/checkout/success/:id')
  async checkoutSuccessPage(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const order = await this.orderService.getById(id);
    if (!order) return res.status(404).send('Order not found');

    const bankAccounts = await this.settingsService.getBankAccounts();
    const displayBanks = this.resolveOrderBanks(order, bankAccounts);

    const query = (req.query as Record<string, string>) || {};
    const isWhatsAppOrder = order.paymentMethod === 'whatsapp' || query.wa === '1';
    let whatsappUrl = order.paymentUrl;

    if (isWhatsAppOrder && (!whatsappUrl || !whatsappUrl.startsWith('https://wa.me/'))) {
      const waNumber = (await this.settingsService.get('whatsapp_number')) || '';
      const customTemplate = await this.settingsService.get('whatsapp_template');
      whatsappUrl = this.buildWhatsAppUrl(
        waNumber,
        customTemplate,
        order,
        order.items as any[],
        order.total,
        order.currency,
        order.shippingAddress as Record<string, unknown>,
        order.courierService || undefined,
      );
    }

    const settingsMap = typeof this.settingsService?.getMany === 'function'
      ? await this.settingsService.getMany(['store_name', 'store_phone', 'whatsapp_number', 'store_address', 'pickup_store_address'])
      : {};

    return res.view('storefront/checkout-success.ejs', {
      pageTitle: 'Order Confirmed',
      isLoggedIn: !!auth,
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        subtotal: order.subtotal,
        taxTotal: order.taxTotal,
        shippingCost: order.shippingCost,
        total: order.total,
        isDp: Boolean((order as any).isDp),
        dpAmount: Number((order as any).dpAmount || 0),
        remainingAmount: Number((order as any).remainingAmount || 0),
        status: order.status,
        paymentMethod: order.paymentMethod,
        paymentUrl: order.paymentUrl,
        courier: order.courier,
        courierService: order.courierService,
        items: order.items,
        shippingAddress: order.shippingAddress,
        createdAt: order.createdAt,
      },
      storeInfo: {
        name: settingsMap.store_name || 'RuangUsaha',
        phone: settingsMap.store_phone || settingsMap.whatsapp_number || '',
        address: settingsMap.store_address || settingsMap.pickup_store_address || '',
      },
      bankAccounts: displayBanks,
      isWhatsAppOrder,
      whatsappUrl: whatsappUrl || '',
      ...i18nContext(req),
    });
  }

  /* ── Private Helpers ─────────────────────────── */

  private resolveOrderBanks(order: any, bankAccounts: any[]) {
    const withLogo = (b: any) => ({ ...b, logoUrl: b.logoUrl || getBankLogoDataUri(b.bankName) });
    const activeBanks = bankAccounts.filter((b) => b.isActive).map(withLogo);
    const selectedId = String((order?.shippingAddress as any)?.selectedBankAccountId || '').trim();
    if (selectedId) {
      const matched = activeBanks.find((b) => String(b.id) === selectedId)
        || bankAccounts.filter((b) => String(b.id) === selectedId).map(withLogo)[0];
      if (matched) return [matched];
    }
    return activeBanks;
  }

  private async resolveAddress(body: Record<string, string>, auth: any) {
    if (body.savedAddressId && auth) {
      return this.addressService.getById(body.savedAddressId, auth.sub);
    }
    return null;
  }

  private buildShippingAddress(body: Record<string, string>, auth: any, savedAddr: any, currentUser?: any): Record<string, unknown> {
    if (savedAddr) {
      return {
        recipientName: savedAddr.recipientName,
        phone: savedAddr.phone,
        email: body.email || currentUser?.email || '',
        addressLine: savedAddr.addressLine,
        city: savedAddr.city,
        province: savedAddr.province,
        postalCode: savedAddr.postalCode,
        latitude: savedAddr.latitude || body.latitude || null,
        longitude: savedAddr.longitude || body.longitude || null,
        notes: body.notes || '',
      };
    }
    const resolvedPhone = body.recipientPhone || body.phone || currentUser?.phone || '';
    return {
      recipientName: body.recipientName || body.name || currentUser?.name || '',
      phone: normalizeIndonesianPhone(resolvedPhone) || resolvedPhone,
      email: body.email || currentUser?.email || '',
      addressLine: body.addressLine || '',
      city: body.city || '',
      province: body.province || '',
      postalCode: body.postalCode || '',
      latitude: body.latitude || null,
      longitude: body.longitude || null,
      notes: body.notes || '',
    };
  }

  private async createXenditInvoice(req: FastifyRequest, order: any, total: number, shippingAddress: Record<string, unknown>, currency: string, items: any[]) {
    const proto = req.protocol || 'https';
    const host = req.host || 'localhost:4000';
    const baseUrl = `${proto}://${host}`;

    const isDpOrder = Boolean(order?.isDp && Number(order?.dpAmount || 0) > 0);
    const invoiceItems = isDpOrder
      ? [{ name: `DP Pesanan #${order.orderNumber}`, quantity: 1, price: total }]
      : items.map((item) => ({ name: item.name, quantity: item.qty, price: item.price }));

    const invoice = await this.xenditService.createInvoice({
      externalId: order.orderNumber,
      amount: total,
      payerEmail: (shippingAddress.email as string) || '',
      description: isDpOrder
        ? `DP Order #${order.orderNumber} (Total: ${order.total}, Sisa: ${order.remainingAmount})`
        : `Order #${order.orderNumber}`,
      successRedirectUrl: `${baseUrl}/checkout/success/${order.id}`,
      failureRedirectUrl: `${baseUrl}/checkout`,
      currency,
      items: invoiceItems,
    });

    if (invoice) {
      await this.orderService.updatePaymentInfo(order.id, invoice.id, invoice.invoice_url);
      return invoice.invoice_url;
    }
    return null;
  }

  private async sendOrderEmail(paymentMethod: string, order: any, currency: string, items: any[], shippingAddress: Record<string, unknown>, paymentUrl: string | null) {
    if (paymentMethod === 'whatsapp') {
      return;
    }

    const customerEmail = (shippingAddress.email as string) || '';
    if (!customerEmail) return;

    if (paymentMethod === 'xendit') {
      await this.emailService.sendOrderCreatedXendit({
        orderNumber: order.orderNumber, total: order.total, currency,
        paymentUrl: paymentUrl || order.paymentUrl, items, expiresAt: order.expiresAt,
      }, customerEmail);
    } else if (paymentMethod === 'manual_transfer') {
      const bankAccounts = await this.settingsService.getBankAccounts();
      const targetBanks = this.resolveOrderBanks({ shippingAddress }, bankAccounts);
      await this.emailService.sendOrderCreatedManual({
        orderNumber: order.orderNumber, total: order.total, currency, items, expiresAt: order.expiresAt,
      }, customerEmail, targetBanks.map((b) => ({
        bankName: b.bankName, accountNumber: b.accountNumber, accountHolder: b.accountHolder,
      })));
    }
  }

  private buildWhatsAppUrl(
    waNumber: string,
    template: string | null,
    order: any,
    items: any[],
    total: number,
    currency: string,
    shippingAddress: Record<string, unknown>,
    fulfillment?: string,
  ): string | null {
    if (!waNumber) return null;

    let cleanPhone = waNumber.replace(/\D/g, '');
    if (cleanPhone.startsWith('0')) {
      cleanPhone = '62' + cleanPhone.slice(1);
    }

    const formatRp = (amt: number) => {
      return (currency === 'IDR' ? 'Rp ' : `${currency} `) + new Intl.NumberFormat('id-ID').format(amt || 0);
    };

    const customerName = (shippingAddress.recipientName as string) || (shippingAddress.name as string) || 'Pelanggan';
    const baseFulfillment = fulfillment || (order?.courierService ? `${order.courier || ''} - ${order.courierService}` : 'Ambil di Toko / Outlet');
    const orderShippingCost = Math.max(0, Number(order?.shippingCost || 0));
    const fulfillmentMethod = (order?.courier !== 'pickup' || orderShippingCost > 0)
      ? `${baseFulfillment} (Ongkir: ${orderShippingCost > 0 ? formatRp(orderShippingCost) : 'Gratis'})`
      : baseFulfillment;

    const itemsSummary = (items || []).map((it) => {
      const variantText = it.variant ? ` (${it.variant})` : '';
      return `- ${it.name}${variantText} x${it.qty}: ${formatRp(it.price * it.qty)}`;
    }).join('\n');

    let message = template && template.trim() ? template : DEFAULT_WHATSAPP_TEMPLATE;
    message = message
      .replace(/{order_number}/g, order?.orderNumber || '')
      .replace(/{customer_name}/g, customerName)
      .replace(/{fulfillment}/g, fulfillmentMethod)
      .replace(/{items}/g, itemsSummary)
      .replace(/{total}/g, formatRp(total));

    if (order?.isDp && Number(order?.dpAmount || 0) > 0) {
      message += `\n\nSkema Pembayaran: DP (Uang Muka)\nBayar DP Sekarang: ${formatRp(Number(order.dpAmount))}\nSisa Pelunasan: ${formatRp(Number(order.remainingAmount || Math.max(0, total - Number(order.dpAmount))))}`;
    }

    return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;
  }
}
