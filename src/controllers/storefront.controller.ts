import { Controller, Get, Optional, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { ProductService, parseCatalogCategoryOrder } from '../services/product.service';
import { SessionService } from '../services/session.service';
import { SettingsService } from '../services/settings.service';
import { FlashSaleService } from '../services/flash-sale.service';
import { ServiceOrderService } from '../services/service-order.service';
import { WhatsappGatewayService } from '../services/whatsapp-gateway.service';
import { RealtimeEventsService } from '../services/realtime-events.service';
import { RedisService } from '../services/redis.service';
import { getAuthFromRequest } from '../common/auth.helper';
import { i18nContext } from '../common/view.helper';
import { formatPhonePlus62 } from '../common/phone.helper';
import {
  SERVICE_BLOCKED_SCHEDULE_KEY,
  parseBlockedScheduleJson,
  isTimeBlockedForDate,
  getBlockedSlotsForMonth,
  getBlockedRangesForMonth,
} from '../common/service-availability.helper';

@Controller()
export class StorefrontController {
  private readonly mapsEmbedCache = new Map<string, { embedUrl: string; cachedAt: number }>();
  private static readonly MAPS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

  constructor(
    private readonly authService: AuthService,
    private readonly productService: ProductService,
    private readonly sessionService: SessionService,
    private readonly settingsService: SettingsService,
    @Optional() private readonly flashSaleService?: FlashSaleService,
    @Optional() private readonly serviceOrderService?: ServiceOrderService,
    @Optional() private readonly waGatewayService?: WhatsappGatewayService,
    @Optional() private readonly realtimeEvents?: RealtimeEventsService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  private getAuth(req: FastifyRequest) {
    return getAuthFromRequest(req, this.authService);
  }

  private async isWholesaleUser(auth?: { sub?: string } | null): Promise<boolean> {
    if (!auth?.sub || typeof this.authService.getUserById !== 'function') return false;
    const currentUser = await this.authService.getUserById(auth.sub);
    return currentUser?.customerType === 'wholesale';
  }

  private async isAutoHideOutOfStock(): Promise<boolean> {
    if (!this.settingsService || typeof this.settingsService.get !== 'function') return false;
    return (await this.settingsService.get('auto_hide_out_of_stock')) === 'true';
  }

  private extractEmbedFromGoogleMapsUrl(urlStr: string): string {
    const trimmed = String(urlStr || '').trim();
    if (!trimmed) return '';
    if (/\/maps\/embed/i.test(trimmed) || /[?&]output=embed/i.test(trimmed)) {
      return trimmed;
    }

    const pinMatch = trimmed.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
    const atMatch = trimmed.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    const coords = pinMatch
      ? { lat: pinMatch[1], lng: pinMatch[2] }
      : (atMatch ? { lat: atMatch[1], lng: atMatch[2] } : null);

    const placeMatch = trimmed.match(/\/maps\/place\/([^/]+)/i);
    if (placeMatch) {
      let placeName = placeMatch[1];
      try {
        placeName = decodeURIComponent(placeName.replace(/\+/g, ' ')).trim();
      } catch {
        placeName = placeName.replace(/\+/g, ' ').trim();
      }
      if (placeName && !/[°′″]/.test(placeName)) {
        const llParam = coords ? `&ll=${coords.lat},${coords.lng}` : '';
        return `https://maps.google.com/maps?q=${encodeURIComponent(placeName)}${llParam}&hl=id&z=16&output=embed`;
      }
    }

    if (coords) {
      return `https://maps.google.com/maps?q=${encodeURIComponent(`${coords.lat},${coords.lng}`)}&hl=id&z=16&output=embed`;
    }

    try {
      const parsed = new URL(trimmed);
      const query = parsed.searchParams.get('q') || parsed.searchParams.get('query');
      if (query && query.trim()) {
        return `https://maps.google.com/maps?q=${encodeURIComponent(query.trim())}&hl=id&z=16&output=embed`;
      }
    } catch {
      // Ignore invalid URL
    }

    return '';
  }

  private async resolveGoogleMapsEmbedUrl(
    mapsUrl?: string | null,
    lat?: string | null,
    lng?: string | null,
    address?: string | null,
    storeName?: string | null,
  ): Promise<string> {
    const rawUrl = String(mapsUrl || '').trim();
    if (rawUrl) {
      const directEmbed = this.extractEmbedFromGoogleMapsUrl(rawUrl);
      if (directEmbed) return directEmbed;

      const cached = this.mapsEmbedCache.get(rawUrl);
      if (cached && Date.now() - cached.cachedAt < StorefrontController.MAPS_CACHE_TTL_MS) {
        return cached.embedUrl;
      }

      try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname.toLowerCase();
        const isAllowedShortHost =
          (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
          (host === 'maps.app.goo.gl' || host === 'goo.gl' || host === 'g.page' || host.endsWith('.goo.gl'));
        if (isAllowedShortHost) {
          const resp = await fetch(rawUrl, {
            method: 'GET',
            redirect: 'follow',
            signal: AbortSignal.timeout(4000),
          });
          if (resp.body && typeof resp.body.cancel === 'function') {
            resp.body.cancel().catch(() => {});
          }
          const resolvedEmbed = this.extractEmbedFromGoogleMapsUrl(resp.url || '');
          if (resolvedEmbed) {
            this.mapsEmbedCache.set(rawUrl, { embedUrl: resolvedEmbed, cachedAt: Date.now() });
            return resolvedEmbed;
          }
        }
      } catch {
        // Fallback to coordinates or address below
      }
    }

    const parsedLat = parseFloat(String(lat || '').trim());
    const parsedLng = parseFloat(String(lng || '').trim());
    if (!Number.isNaN(parsedLat) && !Number.isNaN(parsedLng)) {
      return `https://maps.google.com/maps?q=${encodeURIComponent(`${parsedLat},${parsedLng}`)}&hl=id&z=16&output=embed`;
    }

    const fallbackQuery = String(address || storeName || '').trim();
    if (!fallbackQuery) return '';
    return `https://maps.google.com/maps?q=${encodeURIComponent(fallbackQuery)}&hl=id&z=16&output=embed`;
  }

  @Get('/')
  async homePage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const { cart } = await this.sessionService.getCart(req, res, auth?.sub);
    const seoTitle = await this.settingsService.get('seo_title');
    const seoDesc = await this.settingsService.get('seo_description');
    const storeName = await this.settingsService.get('store_name');
    const homeBannerImage = await this.settingsService.get('home_banner_image');
    const homeMainImage = await this.settingsService.get('home_main_image');
    const homeBannerTitle = await this.settingsService.get('home_banner_title');
    const homeBannerCtaText = await this.settingsService.get('home_banner_cta_text');
    const homeIntroTitle = await this.settingsService.get('home_intro_title');
    const homeIntroText = await this.settingsService.get('home_intro_text');
    const whatsappNumber = await this.settingsService.get('whatsapp_number');
    const storeAddress = await this.settingsService.get('store_address');
    const storeMapsUrl = await this.settingsService.get('store_maps_url');
    const storeLat = await this.settingsService.get('store_lat');
    const storeLng = await this.settingsService.get('store_lng');
    const storePhone = await this.settingsService.get('store_phone');
    const storeEmail = await this.settingsService.get('store_email');
    const storeMapsEmbedUrl = await this.resolveGoogleMapsEmbedUrl(
      storeMapsUrl,
      storeLat,
      storeLng,
      storeAddress,
      storeName,
    );

    const catalogOrderRaw = await this.settingsService.get('catalog_category_order');
    const catalogDefaultSort = (await this.settingsService.get('catalog_default_sort')) || 'bestseller';
    const homeCategory = String((await this.settingsService.get('catalog_home_category')) || '').trim();
    const categoryOrder = parseCatalogCategoryOrder(catalogOrderRaw);

    const hideOutOfStock = await this.isAutoHideOutOfStock();
    const categories = typeof this.productService.getCategories === 'function'
      ? await this.productService.getCategories(true, hideOutOfStock, categoryOrder)
      : [];

    const latestResult = typeof this.productService.list === 'function'
      ? await this.productService.list({
          activeOnly: true,
          hideOutOfStock,
          category: homeCategory || undefined,
          sort: catalogDefaultSort,
          limit: 8,
        })
      : null;
    const latestRows = latestResult?.products || [];
    const activeFlashRules = this.flashSaleService && typeof this.flashSaleService.getActiveRulesByProduct === 'function'
      ? await this.flashSaleService.getActiveRulesByProduct()
      : new Map();
    const featuredProducts = latestRows.length > 0
      ? await Promise.all(
          latestRows.map(async (p) => {
            const images = typeof this.productService.getImages === 'function'
              ? await this.productService.getImages(p.id)
              : [];
            const primary = (images || []).find((i) => i.isPrimary) || (images || [])[0];
            const flashSale = this.flashSaleService
              ? this.flashSaleService.resolveBestFlashSale(p.id, p.price, activeFlashRules)
              : null;
            return { ...p, image: primary?.url || null, flashSale };
          }),
        )
      : [];

    const isWholesaleCustomer = await this.isWholesaleUser(auth);

    return res.view('storefront/home.ejs', {
      pageTitle: seoTitle || storeName || 'Store',
      storeName: storeName || 'RuangUsaha',
      homeBannerImage: homeBannerImage || null,
      homeMainImage: homeMainImage || null,
      homeBannerTitle: homeBannerTitle || '',
      homeBannerCtaText: homeBannerCtaText || '',
      homeIntroTitle: homeIntroTitle || '',
      homeIntroText: homeIntroText || '',
      whatsappNumber: whatsappNumber || '',
      storeAddress: storeAddress || '',
      storeMapsUrl: storeMapsUrl || '',
      storeMapsEmbedUrl,
      storeLat: storeLat || '',
      storeLng: storeLng || '',
      storePhone: storePhone || '',
      storeEmail: storeEmail || '',
      categories,
      featuredProducts,
      homeCategory,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      isLoggedIn: !!auth,
      isAdmin: auth?.role === 'seller',
      isWholesaleCustomer,
      metaDescription: seoDesc || '',
      ...i18nContext(req),
    });
  }

  @Get('/about')
  async aboutPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const { cart } = await this.sessionService.getCart(req, res, auth?.sub);
    const keys = [
      'store_name', 'seo_description', 'home_banner_image', 'whatsapp_number',
      'about_hero_image', 'about_hero_title',
      'about_story_title', 'about_story_text', 'about_story_cta_text', 'about_story_images',
      'about_identity_title', 'about_values', 'about_vision', 'about_mission',
      'about_team_title', 'about_team_json',
    ];
    const s = typeof this.settingsService.getMany === 'function'
      ? await this.settingsService.getMany(keys)
      : {};

    let aboutStoryImages: string[] = [];
    try {
      const parsed = s.about_story_images ? JSON.parse(s.about_story_images) : [];
      if (Array.isArray(parsed)) aboutStoryImages = parsed.filter((v) => typeof v === 'string' && v.trim());
    } catch {
      aboutStoryImages = [];
    }

    let aboutTeam: Array<{ name: string; role: string; bio: string; photo: string }> = [];
    try {
      const parsed = s.about_team_json ? JSON.parse(s.about_team_json) : [];
      if (Array.isArray(parsed)) aboutTeam = parsed.filter((m) => m && m.name);
    } catch {
      aboutTeam = [];
    }

    const aboutValues = (s.about_values || '')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 4);

    const storeName = s.store_name || 'RuangUsaha';

    return res.view('storefront/about.ejs', {
      pageTitle: `Tentang Kami | ${storeName}`,
      storeName,
      metaDescription: s.seo_description || '',
      whatsappNumber: s.whatsapp_number || '',
      aboutHeroImage: s.about_hero_image || s.home_banner_image || null,
      aboutHeroTitle: s.about_hero_title || '',
      aboutStoryTitle: s.about_story_title || '',
      aboutStoryText: s.about_story_text || '',
      aboutStoryCtaText: s.about_story_cta_text || '',
      aboutStoryImages,
      aboutIdentityTitle: s.about_identity_title || '',
      aboutValues,
      aboutVision: s.about_vision || '',
      aboutMission: s.about_mission || '',
      aboutTeamTitle: s.about_team_title || '',
      aboutTeam,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      isLoggedIn: !!auth,
      isAdmin: auth?.role === 'seller',
      ...i18nContext(req),
    });
  }

  private parseTimeMinutes(timeStr: string): number | null {
    const m = String(timeStr || '').trim().match(/^(\d{2}):(\d{2})$/);
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  }

  private buildServiceTimeSlots(openTime = '09:00', closeTime = '16:00'): string[] {
    let startMin = this.parseTimeMinutes(openTime);
    let endMin = this.parseTimeMinutes(closeTime);
    if (startMin === null || endMin === null || startMin >= endMin) {
      startMin = 9 * 60;
      endMin = 16 * 60;
    }
    const slots: string[] = [];
    for (let m = startMin; m <= endMin; m += 60) {
      const hh = String(Math.floor(m / 60)).padStart(2, '0');
      const mm = String(m % 60).padStart(2, '0');
      slots.push(`${hh}:${mm}`);
    }
    return slots;
  }

  private isWithinOperatingHours(timeStr: string, openTime = '09:00', closeTime = '16:00'): boolean {
    const val = this.parseTimeMinutes(timeStr);
    let startMin = this.parseTimeMinutes(openTime);
    let endMin = this.parseTimeMinutes(closeTime);
    if (startMin === null || endMin === null || startMin >= endMin) {
      startMin = 9 * 60;
      endMin = 16 * 60;
    }
    if (val === null) return false;
    return val >= startMin && val <= endMin;
  }

  private getNowWibParts(): { date: string; minutes: number } {
    const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const y = wib.getUTCFullYear();
    const m = String(wib.getUTCMonth() + 1).padStart(2, '0');
    const d = String(wib.getUTCDate()).padStart(2, '0');
    return {
      date: `${y}-${m}-${d}`,
      minutes: wib.getUTCHours() * 60 + wib.getUTCMinutes(),
    };
  }

  @Get('/api/service/schedule')
  async getServiceSchedule(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const query = (req.query as Record<string, string>) || {};
    const nowMonth = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.TZ?.trim() || 'Asia/Jakarta' }).format(new Date()).slice(0, 7);
    const month = /^\d{4}-\d{2}$/.test(String(query.month || '').trim())
      ? String(query.month).trim()
      : nowMonth;

    const s = await this.settingsService.getMany(['store_open_time', 'store_close_time', SERVICE_BLOCKED_SCHEDULE_KEY]);
    const openTime = /^\d{2}:\d{2}$/.test(s.store_open_time || '') ? String(s.store_open_time) : '09:00';
    const closeTime = /^\d{2}:\d{2}$/.test(s.store_close_time || '') ? String(s.store_close_time) : '16:00';
    const slots = this.buildServiceTimeSlots(openTime, closeTime);
    const booked = this.serviceOrderService && typeof this.serviceOrderService.getBookedSlotsByMonth === 'function'
      ? await this.serviceOrderService.getBookedSlotsByMonth(month)
      : {};
    const blockedMap = parseBlockedScheduleJson(s[SERVICE_BLOCKED_SCHEDULE_KEY]);
    const blocked = getBlockedSlotsForMonth(blockedMap, month, slots);
    const blockedRanges = getBlockedRangesForMonth(blockedMap, month);

    res.header('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.header('Pragma', 'no-cache');
    return res.send({ month, openTime, closeTime, slots, booked, blocked, blockedRanges });
  }

  @Get('/services')
  async servicesAliasRedirect(@Res({ passthrough: true }) res: FastifyReply) {
    return res.redirect('/service', 302);
  }

  @Get('/service')
  async servicePage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const { cart } = await this.sessionService.getCart(req, res, auth?.sub);
    const s = await this.settingsService.getMany([
      'store_name', 'whatsapp_number', 'store_address', 'seo_description',
      'store_open_time', 'store_close_time', 'store_lat', 'store_lng',
      SERVICE_BLOCKED_SCHEDULE_KEY,
    ]);
    const storeName = s.store_name || 'RuangUsaha';
    const operatingOpenTime = /^\d{2}:\d{2}$/.test(s.store_open_time || '') ? String(s.store_open_time) : '09:00';
    const operatingCloseTime = /^\d{2}:\d{2}$/.test(s.store_close_time || '') ? String(s.store_close_time) : '16:00';
    const serviceTimeSlots = this.buildServiceTimeSlots(operatingOpenTime, operatingCloseTime);
    const currentMonth = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.TZ?.trim() || 'Asia/Jakarta' }).format(new Date()).slice(0, 7);
    const initialBookedSchedule = this.serviceOrderService && typeof this.serviceOrderService.getBookedSlotsByMonth === 'function'
      ? await this.serviceOrderService.getBookedSlotsByMonth(currentMonth)
      : {};
    const blockedMap = parseBlockedScheduleJson(s[SERVICE_BLOCKED_SCHEDULE_KEY]);
    const initialBlockedSchedule = getBlockedSlotsForMonth(blockedMap, currentMonth, serviceTimeSlots);
    const initialBlockedRanges = getBlockedRangesForMonth(blockedMap, currentMonth);

    let currentUser: { name: string; phone: string } | null = null;
    if (auth?.sub && typeof this.authService.getUserById === 'function') {
      const user = await this.authService.getUserById(auth.sub);
      if (user) {
        currentUser = {
          name: user.name || '',
          phone: user.phone || '',
        };
      }
    }

    const query = (req.query as Record<string, string>) || {};
    const successCode = String(query.success || '').trim();
    const cancelledCode = String(query.cancelled || '').trim();
    const error = String(query.error || '').trim();
    let createdService: any = null;
    if (successCode && this.serviceOrderService) {
      createdService = await this.serviceOrderService.getByInvoiceNumber(successCode);
    }

    res.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.header('Pragma', 'no-cache');

    return res.view('storefront/service.ejs', {
      pageTitle: `Layanan Service ke Lokasi | ${storeName}`,
      storeName,
      metaDescription: s.seo_description || '',
      whatsappNumber: s.whatsapp_number || '',
      storeAddress: s.store_address || '',
      storeLat: s.store_lat || '',
      storeLng: s.store_lng || '',
      operatingOpenTime,
      operatingCloseTime,
      serviceTimeSlots,
      initialBookedSchedule,
      initialBlockedSchedule,
      initialBlockedRanges,
      currentUser,
      createdService,
      cancelledCode: cancelledCode || null,
      error: error || null,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      isLoggedIn: !!auth,
      isAdmin: auth?.role === 'seller',
      ...i18nContext(req),
    });
  }

  @Post('/service')
  async submitServiceRequest(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const body = (req.body as Record<string, string>) || {};
    const customerName = String(body.customerName || '').trim();
    const customerPhone = formatPhonePlus62(String(body.customerPhone || ''));
    const machineType = String(body.machineType || '').trim();
    const customerAddress = String(body.customerAddress || '').trim();
    const customerLat = String(body.customerLat || '').trim();
    const customerLng = String(body.customerLng || '').trim();
    const serviceNotes = String(body.serviceNotes || '').trim();
    const scheduledDate = String(body.scheduledDate || '').trim();
    const scheduledTime = String(body.scheduledTime || '').trim();

    if (!customerName || !customerPhone || !machineType || !customerAddress || !scheduledDate || !scheduledTime) {
      return res.redirect('/service?error=required', 302);
    }

    if (!this.serviceOrderService) {
      return res.redirect('/service?error=unavailable', 302);
    }

    const s = await this.settingsService.getMany(['store_name', 'store_open_time', 'store_close_time', SERVICE_BLOCKED_SCHEDULE_KEY]);
    const openTime = /^\d{2}:\d{2}$/.test(s.store_open_time || '') ? String(s.store_open_time) : '09:00';
    const closeTime = /^\d{2}:\d{2}$/.test(s.store_close_time || '') ? String(s.store_close_time) : '16:00';
    if (!this.isWithinOperatingHours(scheduledTime, openTime, closeTime)) {
      return res.redirect('/service?error=outside_hours', 302);
    }

    const nowWib = this.getNowWibParts();
    const reqMin = this.parseTimeMinutes(scheduledTime);
    if (scheduledDate < nowWib.date || (scheduledDate === nowWib.date && reqMin !== null && reqMin <= nowWib.minutes)) {
      return res.redirect('/service?error=past_time', 302);
    }

    const blockedMap = parseBlockedScheduleJson(s[SERVICE_BLOCKED_SCHEDULE_KEY]);
    if (isTimeBlockedForDate(blockedMap, scheduledDate, scheduledTime)) {
      return res.redirect('/service?error=slot_blocked', 302);
    }

    if (typeof this.serviceOrderService.isSlotBooked === 'function') {
      const taken = await this.serviceOrderService.isSlotBooked(scheduledDate, scheduledTime);
      if (taken) {
        return res.redirect('/service?error=slot_taken', 302);
      }
    }

    const created = await this.serviceOrderService.create({
      customerName,
      customerPhone,
      machineType,
      customerAddress,
      customerLat: customerLat || null,
      customerLng: customerLng || null,
      serviceNotes: serviceNotes || undefined,
      scheduledDate,
      scheduledTime,
      serviceType: 'booking',
      servicePrice: 0,
      dpAmount: 0,
      items: [],
    });

    if (this.waGatewayService && typeof this.waGatewayService.notifyServiceBookingCreated === 'function') {
      this.waGatewayService.notifyServiceBookingCreated(created, {
        storeName: s.store_name || 'RuangUsaha',
      }).catch((err) => {
        console.warn('[service-booking] Failed to send WA booking notification:', err);
      });
    }

    this.realtimeEvents?.emit({
      type: 'service:created',
      title: `Booking Service Baru #${created.invoiceNumber}`,
      body: `${customerName} · ${machineType} (${scheduledDate} ${scheduledTime})`,
      url: `/admin/services/${created.id}`,
      meta: { serviceId: created.id, invoiceNumber: created.invoiceNumber },
    });

    return res.redirect(`/service?success=${encodeURIComponent(created.invoiceNumber)}`, 302);
  }

  @Post('/service/:invoiceNumber/cancel')
  async cancelServiceBooking(
    @Param('invoiceNumber') invoiceNumber: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    if (!this.serviceOrderService) {
      return res.redirect('/service?error=unavailable', 302);
    }
    const body = (req.body as Record<string, string>) || {};
    const service = await this.serviceOrderService.getByInvoiceNumber(invoiceNumber);
    if (!service) {
      return res.redirect('/service?error=cancel_not_allowed', 302);
    }

    const reqPhone = typeof this.serviceOrderService.normalizePhoneDigits === 'function'
      ? this.serviceOrderService.normalizePhoneDigits(body.customerPhone || '')
      : String(body.customerPhone || '').replace(/\D/g, '');
    const svcPhone = typeof this.serviceOrderService.normalizePhoneDigits === 'function'
      ? this.serviceOrderService.normalizePhoneDigits(service.customerPhone || '')
      : String(service.customerPhone || '').replace(/\D/g, '');

    if (!reqPhone || reqPhone !== svcPhone || service.status !== 'pending') {
      return res.redirect(`/service?success=${encodeURIComponent(invoiceNumber)}&error=cancel_not_allowed`, 302);
    }

    await this.serviceOrderService.updateStatus(service.id, 'cancelled');

    this.realtimeEvents?.emit({
      type: 'service:cancelled',
      title: `Booking Dibatalkan #${service.invoiceNumber}`,
      body: `${service.customerName} membatalkan jadwal servis`,
      url: `/admin/services/${service.id}`,
      meta: { serviceId: service.id, invoiceNumber: service.invoiceNumber },
    });

    if (this.waGatewayService && typeof this.waGatewayService.notifyServiceCancelled === 'function') {
      const storeName = (await this.settingsService?.get?.('store_name')) || 'RuangUsaha';
      this.waGatewayService.notifyServiceCancelled(service, {
        storeName,
        cancelledBy: 'Pelanggan',
      }).catch((err) => {
        console.warn('[service-booking] Failed to send WA cancellation notification:', err);
      });
    }

    return res.redirect(`/service?cancelled=${encodeURIComponent(invoiceNumber)}`, 302);
  }

  @Get('/products')
  async productsPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const query = req.query as Record<string, string>;
    const search = (query.q || '').trim();
    const category = (query.category || '').trim();
    const page = Math.max(1, parseInt(query.page || '1', 10) || 1);
    const limit = Math.max(1, parseInt(query.limit || '12', 10) || 12);
    const sort = query.sort || '';

    const catalogOrderRaw = await this.settingsService.get('catalog_category_order');
    const defaultSort = String((await this.settingsService.get('catalog_default_sort')) || 'bestseller').trim() || 'bestseller';
    const categoryOrder = parseCatalogCategoryOrder(catalogOrderRaw);

    const hideOutOfStock = await this.isAutoHideOutOfStock();
    const categories = typeof this.productService.getCategories === 'function'
      ? await this.productService.getCategories(true, hideOutOfStock, categoryOrder)
      : [];

    const isGroupedView = !category && !search && !sort && page === 1 && categories.length > 0;
    const effectiveLimit = isGroupedView ? Math.max(limit, 120) : limit;

    const result = await this.productService.list({
      search: search || undefined,
      category: category || undefined,
      page,
      limit: effectiveLimit,
      activeOnly: true,
      hideOutOfStock,
      sort: sort || defaultSort,
    });

    const activeFlashRules = this.flashSaleService && typeof this.flashSaleService.getActiveRulesByProduct === 'function'
      ? await this.flashSaleService.getActiveRulesByProduct()
      : new Map();

    const productsWithImages = result.products.length > 0
      ? await Promise.all(
          result.products.map(async (p) => {
            const images = await this.productService.getImages(p.id);
            const primary = images.find((i) => i.isPrimary) || images[0];
            const flashSale = this.flashSaleService
              ? this.flashSaleService.resolveBestFlashSale(p.id, p.price, activeFlashRules)
              : null;
            return { ...p, image: primary?.url || null, flashSale };
          }),
        )
      : [];

    const groupedProducts: Array<{ name: string; count: number; items: typeof productsWithImages }> = [];
    if (isGroupedView && productsWithImages.length > 0) {
      const bucket = new Map<string, typeof productsWithImages>();
      for (const item of productsWithImages) {
        const key = (item.category || '').trim() || 'Lainnya';
        if (!bucket.has(key)) bucket.set(key, []);
        bucket.get(key)!.push(item);
      }
      for (const cat of categories) {
        const items = bucket.get(cat.name);
        if (items && items.length > 0) {
          groupedProducts.push({ name: cat.name, count: cat.count, items });
          bucket.delete(cat.name);
        }
      }
      for (const [name, items] of bucket.entries()) {
        groupedProducts.push({ name, count: items.length, items });
      }
    }

    const { cart } = await this.sessionService.getCart(req, res, auth?.sub);
    const seoDesc = await this.settingsService.get('seo_description');
    const storeName = await this.settingsService.get('store_name');
    const brand = storeName || 'Store';
    const titlePrefix = category ? `${category} | Katalog Produk` : 'Katalog Produk';

    const isWholesaleCustomer = await this.isWholesaleUser(auth);

    return res.view('storefront/products.ejs', {
      pageTitle: `${titlePrefix} | ${brand}`,
      storeName: storeName || 'RuangUsaha',
      products: productsWithImages,
      categories,
      isGroupedView,
      groupedProducts,
      activeCategory: category,
      search,
      sort,
      defaultSort,
      page: result.page,
      pages: result.pages,
      total: typeof result.total === 'number' ? result.total : productsWithImages.length,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      isLoggedIn: !!auth,
      isAdmin: auth?.role === 'seller',
      isWholesaleCustomer,
      metaDescription: seoDesc || '',
      ...i18nContext(req),
    });
  }

  private async getProductReviews(productId: string): Promise<Array<{
    id: string;
    name: string;
    rating: number;
    comment: string;
    createdAt: string;
  }>> {
    const raw = typeof this.settingsService.get === 'function'
      ? await this.settingsService.get(`product_reviews:${productId}`)
      : null;
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private async saveProductReview(
    productId: string,
    review: { name: string; rating: number; comment: string },
  ) {
    const existing = await this.getProductReviews(productId);
    const entry = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: review.name,
      rating: review.rating,
      comment: review.comment,
      createdAt: new Date().toISOString(),
    };
    const next = [entry, ...existing].slice(0, 100);
    if (typeof this.settingsService.set === 'function') {
      await this.settingsService.set(`product_reviews:${productId}`, JSON.stringify(next));
    }
    return entry;
  }

  @Get('/product/:slug')
  async productDetailPage(@Param('slug') slug: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = this.getAuth(req);
    const hideOutOfStock = await this.isAutoHideOutOfStock();
    const product = await this.productService.getBySlug(slug);
    if (!product || !product.isActive || (hideOutOfStock && (product.stock ?? 0) <= 0)) {
      return res.status(404).send('Product not found');
    }

    const { cart } = await this.sessionService.getCart(req, res, auth?.sub);
    const storeName = await this.settingsService.get('store_name');
    const isWholesaleCustomer = await this.isWholesaleUser(auth);
    const reviews = await this.getProductReviews(product.id);
    const reviewCount = reviews.length;
    const avgRating = reviewCount > 0
      ? Math.round((reviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / reviewCount) * 10) / 10
      : 0;
    const query = (req.query as Record<string, string>) || {};

    const activeFlashRules = this.flashSaleService && typeof this.flashSaleService.getActiveRulesByProduct === 'function'
      ? await this.flashSaleService.getActiveRulesByProduct()
      : new Map();
    const productFlashSale = this.flashSaleService
      ? this.flashSaleService.resolveBestFlashSale(product.id, product.price, activeFlashRules)
      : null;

    const related = await this.productService.list({ activeOnly: true, limit: 4 });
    const relatedWithImages = await Promise.all(
      related.products
        .filter((p) => p.id !== product.id)
        .slice(0, 4)
        .map(async (p) => {
          const images = await this.productService.getImages(p.id);
          const primary = images.find((i) => i.isPrimary) || images[0];
          const flashSale = this.flashSaleService
            ? this.flashSaleService.resolveBestFlashSale(p.id, p.price, activeFlashRules)
            : null;
          return { ...p, image: primary?.url || null, flashSale };
        }),
    );

    const sortedImages = [...(product.images || [])].sort((a, b) => {
      if (!!a.isPrimary === !!b.isPrimary) return (a.sortOrder || 0) - (b.sortOrder || 0);
      return a.isPrimary ? -1 : 1;
    });

    const variantsWithFlash = (product.variants || []).map((v: any) => {
      const baseVarPrice = v.price != null ? v.price : product.price;
      const vFlash = this.flashSaleService
        ? this.flashSaleService.resolveBestFlashSale(product.id, baseVarPrice, activeFlashRules)
        : null;
      return {
        ...v,
        flashSale: vFlash,
      };
    });

    return res.view('storefront/product-detail.ejs', {
      pageTitle: `${product.metaTitle || product.name} | ${storeName || 'Store'}`,
      storeName: storeName || 'RuangUsaha',
      product: {
        ...product,
        images: sortedImages.map((i) => i.url),
        variants: variantsWithFlash,
        flashSale: productFlashSale,
      },
      reviews,
      reviewCount,
      avgRating,
      reviewSaved: query.reviewSaved === '1',
      reviewError: query.reviewError || '',
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      isLoggedIn: !!auth,
      isAdmin: auth?.role === 'seller',
      isWholesaleCustomer,
      relatedProducts: relatedWithImages,
      ...i18nContext(req),
    });
  }

  @Post('/product/:slug/review')
  async submitProductReview(@Param('slug') slug: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const hideOutOfStock = await this.isAutoHideOutOfStock();
    const product = await this.productService.getBySlug(slug);
    if (!product || !product.isActive || (hideOutOfStock && (product.stock ?? 0) <= 0)) {
      return res.status(404).send('Product not found');
    }

    const body = (req.body as Record<string, string>) || {};
    const name = String(body.name || '').trim().slice(0, 80);
    const rating = parseInt(String(body.rating || '5'), 10);
    const comment = String(body.comment || '').trim().slice(0, 1000);

    if (!name || !comment || Number.isNaN(rating) || rating < 1 || rating > 5) {
      return res.redirect(`/product/${slug}?reviewError=${encodeURIComponent('Nama, rating (1-5), dan ulasan wajib diisi.')}#ulasan`, 302);
    }

    await this.saveProductReview(product.id, { name, rating, comment });
    return res.redirect(`/product/${slug}?reviewSaved=1#ulasan`, 302);
  }

  private resolveBaseUrl(req: FastifyRequest): string {
    const envUrl = String(process.env.APP_URL || process.env.SITE_URL || '').trim().replace(/\/+$/, '');
    if (envUrl && /^https?:\/\//i.test(envUrl)) {
      return envUrl;
    }
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const proto = rawProto === 'https' ? 'https' : 'http';
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:4000').split(',')[0].trim();
    return `${proto}://${rawHost}`;
  }

  private escapeXml(value: string): string {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  @Get('/sitemap.xml')
  async sitemapXml(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const baseUrl = this.resolveBaseUrl(req);
    const cacheKey = `sitemap:xml:${baseUrl}`;
    if (this.redisService?.isConnected()) {
      const cachedXml = await this.redisService.get(cacheKey);
      if (cachedXml) {
        return res
          .header('Content-Type', 'application/xml; charset=utf-8')
          .header('Cache-Control', 'public, max-age=300')
          .send(cachedXml);
      }
    }

    const hideOutOfStock = await this.isAutoHideOutOfStock();
    const items = typeof this.productService.listForSitemap === 'function'
      ? await this.productService.listForSitemap(hideOutOfStock)
      : [];

    const todayDate = new Date().toISOString().slice(0, 10);
    const entries: Array<{ loc: string; lastmod?: string; changefreq: string; priority: string }> = [
      { loc: `${baseUrl}/`, lastmod: todayDate, changefreq: 'daily', priority: '1.0' },
      { loc: `${baseUrl}/products`, lastmod: todayDate, changefreq: 'daily', priority: '0.9' },
      { loc: `${baseUrl}/service`, lastmod: todayDate, changefreq: 'weekly', priority: '0.8' },
      { loc: `${baseUrl}/about`, changefreq: 'monthly', priority: '0.6' },
    ];

    const seenCategories = new Set<string>();
    for (const item of items) {
      const cat = String(item.category || '').trim();
      if (cat && !seenCategories.has(cat)) {
        seenCategories.add(cat);
        entries.push({
          loc: `${baseUrl}/products?category=${encodeURIComponent(cat)}`,
          changefreq: 'weekly',
          priority: '0.7',
        });
      }
    }

    for (const item of items) {
      if (!item.slug) continue;
      const modDate = item.updatedAt || item.createdAt;
      const lastmod = modDate ? new Date(modDate).toISOString().slice(0, 10) : undefined;
      entries.push({
        loc: `${baseUrl}/product/${encodeURIComponent(item.slug)}`,
        lastmod,
        changefreq: 'weekly',
        priority: '0.8',
      });
    }

    const xmlLines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...entries.map((e) => {
        const parts = [`    <loc>${this.escapeXml(e.loc)}</loc>`];
        if (e.lastmod) parts.push(`    <lastmod>${this.escapeXml(e.lastmod)}</lastmod>`);
        parts.push(`    <changefreq>${e.changefreq}</changefreq>`);
        parts.push(`    <priority>${e.priority}</priority>`);
        return `  <url>\n${parts.join('\n')}\n  </url>`;
      }),
      '</urlset>',
    ];

    const xmlBody = xmlLines.join('\n');
    if (this.redisService?.isConnected()) {
      await this.redisService.set(cacheKey, xmlBody, 300);
    }

    return res
      .header('Content-Type', 'application/xml; charset=utf-8')
      .header('Cache-Control', 'public, max-age=300')
      .send(xmlBody);
  }

  @Get('/robots.txt')
  async robotsTxt(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const baseUrl = this.resolveBaseUrl(req);
    const body = [
      'User-agent: *',
      'Allow: /',
      'Disallow: /admin',
      'Disallow: /dashboard',
      'Disallow: /cart',
      'Disallow: /checkout',
      'Disallow: /payment',
      'Disallow: /auth',
      'Disallow: /api/',
      'Disallow: /invoice/',
      'Disallow: /setup',
      `Sitemap: ${baseUrl}/sitemap.xml`,
      '',
    ].join('\n');

    return res
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('Cache-Control', 'public, max-age=3600')
      .send(body);
  }
}
