import { Controller, Get, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { SettingsService } from '../services/settings.service';
import { UploadService, buildIcoFromPng } from '../services/upload.service';
import { requireAdmin } from '../common/auth.helper';

const SETTING_KEYS = [
  'store_name', 'store_email', 'store_phone', 'store_address', 'store_maps_url', 'store_lat', 'store_lng', 'store_open_time', 'store_close_time', 'store_logo', 'store_favicon', 'invoice_prefix', 'default_language',
  'xendit_secret_key', 'rajaongkir_api_key', 'origin_city', 'origin_city_label',
  'smtp_host', 'smtp_port', 'smtp_username', 'smtp_password', 'smtp_from_address', 'smtp_enabled',
  'xendit_enabled', 'manual_transfer_enabled', 'cash_enabled', 'auto_expire_hours', 'tax_enabled', 'auto_hide_out_of_stock',
  'xendit_callback_token',
  'seo_title', 'seo_description', 'seo_og_image',
  'home_banner_image', 'home_main_image', 'home_banner_title', 'home_banner_cta_text', 'home_intro_title', 'home_intro_text',
  'about_hero_image', 'about_hero_title',
  'about_story_title', 'about_story_text', 'about_story_cta_text', 'about_story_images',
  'about_identity_title', 'about_values', 'about_vision', 'about_mission',
  'about_team_title', 'about_team_json',
  'ai_base_url', 'ai_api_key', 'ai_model', 'ai_enabled',
  'rajaongkir_enabled', 'shipping_mode', 'delivery_enabled',
  'local_delivery_enabled', 'local_delivery_name', 'local_delivery_base_km',
  'local_delivery_base_cost', 'local_delivery_per_km', 'local_delivery_max_km',
  's3_endpoint', 's3_region', 's3_bucket', 's3_access_key', 's3_secret_key', 's3_enabled',
];

const COURIERS = [
  { code: 'jne', name: 'JNE' }, { code: 'pos', name: 'POS Indonesia' },
  { code: 'tiki', name: 'TIKI' }, { code: 'jnt', name: 'J&T Express' },
  { code: 'sicepat', name: 'SiCepat' }, { code: 'anteraja', name: 'AnterAja' },
  { code: 'ninja', name: 'Ninja Express' }, { code: 'idexpress', name: 'ID Express' },
];

@Controller('/admin/settings')
export class AdminSettingsController {
  constructor(
    private readonly authService: AuthService,
    private readonly settingsService: SettingsService,
    private readonly uploadService: UploadService,
  ) {}

  private async guardAdmin(req: FastifyRequest, res: FastifyReply) {
    return requireAdmin(req, res, this.authService);
  }

  @Get()
  async settingsPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const s = await this.settingsService.getMany([...SETTING_KEYS, 'enabled_couriers', 'store_logo']);
    const shippingMethods = typeof this.settingsService.getShippingMethods === 'function'
      ? await this.settingsService.getShippingMethods()
      : [];
    const enabledCouriers = (s.enabled_couriers || '').split(',').filter(Boolean);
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
      if (Array.isArray(parsed)) aboutTeam = parsed;
    } catch {
      aboutTeam = [];
    }

    return res.view('admin/settings.ejs', {
      pageTitle: 'Settings — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'settings',
      settings: {
        storeName: s.store_name, storeEmail: s.store_email, storePhone: s.store_phone,
        storeAddress: s.store_address || '', storeMapsUrl: s.store_maps_url || '',
        storeLat: s.store_lat || '', storeLng: s.store_lng || '',
        storeOpenTime: s.store_open_time || '09:00',
        storeCloseTime: s.store_close_time || '16:00',
        storeLogo: s.store_logo || null,
        invoicePrefix: s.invoice_prefix, defaultLanguage: s.default_language,
        xenditSecretKey: s.xendit_secret_key, rajaOngkirApiKey: s.rajaongkir_api_key,
        originCityId: s.origin_city,
        originCity: s.origin_city_label || s.origin_city,
        smtpHost: s.smtp_host, smtpPort: s.smtp_port, smtpUsername: s.smtp_username,
        smtpPassword: s.smtp_password, smtpFromAddress: s.smtp_from_address,
        smtpEnabled: s.smtp_enabled === 'true',
        xenditEnabled: s.xendit_enabled === 'true',
        xenditCallbackToken: s.xendit_callback_token,
        manualTransferEnabled: s.manual_transfer_enabled === 'true',
        cashEnabled: s.cash_enabled !== 'false',
        autoExpireHours: s.auto_expire_hours || '24',
        taxEnabled: s.tax_enabled === 'true',
        autoHideOutOfStock: s.auto_hide_out_of_stock === 'true',
        seoTitle: s.seo_title, seoDescription: s.seo_description,
        seoOgImage: s.seo_og_image || null,
        homeBannerImage: s.home_banner_image || null,
        homeMainImage: s.home_main_image || null,
        homeBannerTitle: s.home_banner_title || '',
        homeBannerCtaText: s.home_banner_cta_text || '',
        homeIntroTitle: s.home_intro_title || '',
        homeIntroText: s.home_intro_text || '',
        aboutHeroImage: s.about_hero_image || null,
        aboutHeroTitle: s.about_hero_title || '',
        aboutStoryTitle: s.about_story_title || '',
        aboutStoryText: s.about_story_text || '',
        aboutStoryCtaText: s.about_story_cta_text || '',
        aboutStoryImages,
        aboutIdentityTitle: s.about_identity_title || '',
        aboutValues: s.about_values || '',
        aboutVision: s.about_vision || '',
        aboutMission: s.about_mission || '',
        aboutTeamTitle: s.about_team_title || '',
        aboutTeam,
        aiBaseUrl: s.ai_base_url, aiApiKey: s.ai_api_key, aiModel: s.ai_model,
        aiEnabled: s.ai_enabled === 'true',
        rajaOngkirEnabled: s.rajaongkir_enabled === 'true',
        shippingMode: s.shipping_mode || 'custom',
        deliveryEnabled: s.delivery_enabled !== 'false',
        s3Endpoint: s.s3_endpoint, s3Region: s.s3_region, s3Bucket: s.s3_bucket,
        s3AccessKey: s.s3_access_key, s3SecretKey: s.s3_secret_key,
        s3Enabled: s.s3_enabled === 'true',
      },
      distanceConfig: {
        enabled: s.local_delivery_enabled === 'true',
        name: s.local_delivery_name || 'Kurir Toko',
        baseKm: s.local_delivery_base_km || '3',
        baseCost: s.local_delivery_base_cost || '5000',
        perKmCost: s.local_delivery_per_km || '2000',
        maxRadiusKm: s.local_delivery_max_km || '15',
        hasStoreCoords: !!(s.store_lat && s.store_lng),
      },
      shippingMethods,
      couriers: COURIERS.map((c) => ({ ...c, enabled: enabledCouriers.includes(c.code) })),
    });
  }

  @Post()
  async saveSettings(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const parts = (req as any).parts();
    const fields: Record<string, any> = {};
    let logoUrl: string | null = null;
    let faviconUrl: string | null = null;
    let homeBannerUrl: string | null = null;
    let homeMainImageUrl: string | null = null;
    let aboutHeroUrl: string | null = null;
    let seoOgImageUrl: string | null = null;
    const newAboutStoryImages: string[] = [];
    const teamPhotoUploads: Record<string, string> = {};
    const arrayFieldNames = new Set([
      'couriers[]',
      'removeAboutStoryImages[]',
      'existingAboutStoryImages[]',
      'aboutTeamName[]',
      'aboutTeamRole[]',
      'aboutTeamBio[]',
      'aboutTeamExistingPhoto[]',
    ]);

    for await (const part of parts) {
      if (part.type === 'file' && part.fieldname === 'logo') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          logoUrl = await this.uploadService.uploadBuffer(buffer, 'logos', part.mimetype || 'image/png');
          const icoBuf = buildIcoFromPng(buffer);
          if (icoBuf) {
            faviconUrl = await this.uploadService.uploadBuffer(icoBuf, 'logos', 'image/x-icon');
          }
          if (!faviconUrl && logoUrl) {
            faviconUrl = logoUrl;
          }
        }
      } else if (part.type === 'file' && part.fieldname === 'homeBanner') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          homeBannerUrl = await this.uploadService.uploadBuffer(buffer, 'banners', part.mimetype || 'image/jpeg');
        }
      } else if (part.type === 'file' && part.fieldname === 'homeMainImage') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          homeMainImageUrl = await this.uploadService.uploadBuffer(buffer, 'banners', part.mimetype || 'image/jpeg');
        }
      } else if (part.type === 'file' && part.fieldname === 'aboutHeroImage') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          aboutHeroUrl = await this.uploadService.uploadBuffer(buffer, 'about', part.mimetype || 'image/jpeg');
        }
      } else if (part.type === 'file' && part.fieldname === 'aboutStoryImages') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          const uploaded = await this.uploadService.uploadBuffer(buffer, 'about', part.mimetype || 'image/jpeg');
          if (uploaded) newAboutStoryImages.push(uploaded);
        }
      } else if (part.type === 'file' && part.fieldname.startsWith('aboutTeamPhoto_')) {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          const idx = part.fieldname.slice('aboutTeamPhoto_'.length);
          const uploaded = await this.uploadService.uploadBuffer(buffer, 'about', part.mimetype || 'image/jpeg');
          if (uploaded) teamPhotoUploads[idx] = uploaded;
        }
      } else if (part.type === 'file' && part.fieldname === 'seoOgImage') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          seoOgImageUrl = await this.uploadService.uploadBuffer(buffer, 'seo', part.mimetype || 'image/jpeg');
        }
      } else if (part.type === 'file') {
        // Always drain unhandled file streams so busboy/fastify-multipart never deadlocks
        if (part.file && typeof part.file.resume === 'function') {
          part.file.resume();
        }
      } else if (part.type === 'field') {
        if (arrayFieldNames.has(part.fieldname)) {
          if (!fields[part.fieldname]) fields[part.fieldname] = [];
          fields[part.fieldname].push(part.value);
        } else {
          fields[part.fieldname] = part.value;
        }
      }
    }

    const pairs: Record<string, string> = {
      store_name: fields.storeName || '', store_email: fields.storeEmail || '',
      store_phone: fields.storePhone || '',
      store_address: String(fields.storeAddress || '').trim(),
      store_maps_url: String(fields.storeMapsUrl || '').trim(),
      store_lat: String(fields.storeLat || '').trim(),
      store_lng: String(fields.storeLng || '').trim(),
      store_open_time: /^\d{2}:\d{2}$/.test(String(fields.storeOpenTime || '').trim()) ? String(fields.storeOpenTime).trim() : '09:00',
      store_close_time: /^\d{2}:\d{2}$/.test(String(fields.storeCloseTime || '').trim()) ? String(fields.storeCloseTime).trim() : '16:00',
      invoice_prefix: fields.invoicePrefix || 'INV',
      default_language: fields.defaultLanguage || 'id',
      xendit_secret_key: fields.xenditSecretKey || '', rajaongkir_api_key: fields.rajaOngkirApiKey || '',
      origin_city: fields.originCityId || '',
      origin_city_label: fields.originCity || '',
      smtp_host: fields.smtpHost || '', smtp_port: fields.smtpPort || '587',
      smtp_username: fields.smtpUsername || '', smtp_password: fields.smtpPassword || '',
      smtp_from_address: fields.smtpFromAddress || '',
      smtp_enabled: fields.smtpEnabled ? 'true' : 'false',
      xendit_enabled: fields.xenditEnabled ? 'true' : 'false',
      xendit_callback_token: fields.xenditCallbackToken || '',
      manual_transfer_enabled: fields.manualTransferEnabled ? 'true' : 'false',
      cash_enabled: fields.cashEnabled ? 'true' : 'false',
      auto_expire_hours: fields.autoExpireHours || '24',
      tax_enabled: fields.taxEnabled ? 'true' : 'false',
      auto_hide_out_of_stock: fields.autoHideOutOfStock ? 'true' : 'false',
      seo_title: fields.seoTitle || '', seo_description: fields.seoDescription || '',
      home_banner_title: fields.homeBannerTitle || '',
      home_banner_cta_text: fields.homeBannerCtaText || '',
      home_intro_title: fields.homeIntroTitle || '',
      home_intro_text: fields.homeIntroText || '',
      about_hero_title: fields.aboutHeroTitle || '',
      about_story_title: fields.aboutStoryTitle || '',
      about_story_text: fields.aboutStoryText || '',
      about_story_cta_text: fields.aboutStoryCtaText || '',
      about_identity_title: fields.aboutIdentityTitle || '',
      about_values: fields.aboutValues || '',
      about_vision: fields.aboutVision || '',
      about_mission: fields.aboutMission || '',
      about_team_title: fields.aboutTeamTitle || '',
      ai_base_url: fields.aiBaseUrl || '', ai_api_key: fields.aiApiKey || '',
      ai_model: fields.aiModel || '', ai_enabled: fields.aiEnabled ? 'true' : 'false',
      rajaongkir_enabled: fields.rajaOngkirEnabled ? 'true' : 'false',
      shipping_mode: fields.shippingMode || 'custom',
      delivery_enabled: fields.deliveryEnabled ? 'true' : 'false',
      local_delivery_enabled: fields.localDeliveryEnabled ? 'true' : 'false',
      local_delivery_name: String(fields.localDeliveryName || 'Kurir Toko').trim(),
      local_delivery_base_km: String(Math.max(0, parseFloat(fields.localDeliveryBaseKm || '3') || 0)),
      local_delivery_base_cost: String(Math.max(0, parseInt(fields.localDeliveryBaseCost || '5000', 10) || 0)),
      local_delivery_per_km: String(Math.max(0, parseInt(fields.localDeliveryPerKm || '2000', 10) || 0)),
      local_delivery_max_km: String(Math.max(0, parseFloat(fields.localDeliveryMaxKm || '15') || 0)),
      s3_endpoint: fields.s3Endpoint || '', s3_region: fields.s3Region || 'us-east-1',
      s3_bucket: fields.s3Bucket || '', s3_access_key: fields.s3AccessKey || '',
      s3_secret_key: fields.s3SecretKey || '', s3_enabled: fields.s3Enabled ? 'true' : 'false',
    };

    const courierArr = fields['couriers[]'] || [];
    pairs.enabled_couriers = Array.isArray(courierArr) ? courierArr.join(',') : '';

    if (logoUrl) {
      pairs.store_logo = logoUrl;
      if (faviconUrl) pairs.store_favicon = faviconUrl;
    } else if (fields.removeStoreLogo === '1') {
      pairs.store_logo = '';
      pairs.store_favicon = '';
    }
    if (homeBannerUrl) {
      pairs.home_banner_image = homeBannerUrl;
    } else if (fields.removeHomeBanner === '1') {
      pairs.home_banner_image = '';
    }

    if (homeMainImageUrl) {
      pairs.home_main_image = homeMainImageUrl;
    } else if (fields.removeHomeMainImage === '1') {
      pairs.home_main_image = '';
    }

    if (aboutHeroUrl) {
      pairs.about_hero_image = aboutHeroUrl;
    } else if (fields.removeAboutHeroImage === '1') {
      pairs.about_hero_image = '';
    }

    if (seoOgImageUrl) {
      pairs.seo_og_image = seoOgImageUrl;
    }

    const existingStoryImgs: string[] = Array.isArray(fields['existingAboutStoryImages[]'])
      ? fields['existingAboutStoryImages[]'].map((v: any) => String(v || '').trim()).filter(Boolean)
      : [];
    const removeStorySet = new Set(
      Array.isArray(fields['removeAboutStoryImages[]'])
        ? fields['removeAboutStoryImages[]'].map((v: any) => String(v || '').trim())
        : [],
    );
    const mergedStoryImgs = [
      ...existingStoryImgs.filter((img) => !removeStorySet.has(img)),
      ...newAboutStoryImages,
    ];
    pairs.about_story_images = JSON.stringify(mergedStoryImgs);

    const teamNames: string[] = Array.isArray(fields['aboutTeamName[]']) ? fields['aboutTeamName[]'] : [];
    const teamRoles: string[] = Array.isArray(fields['aboutTeamRole[]']) ? fields['aboutTeamRole[]'] : [];
    const teamBios: string[] = Array.isArray(fields['aboutTeamBio[]']) ? fields['aboutTeamBio[]'] : [];
    const teamExistingPhotos: string[] = Array.isArray(fields['aboutTeamExistingPhoto[]']) ? fields['aboutTeamExistingPhoto[]'] : [];
    const teamList: Array<{ name: string; role: string; bio: string; photo: string }> = [];
    for (let i = 0; i < teamNames.length; i++) {
      const name = String(teamNames[i] || '').trim();
      if (!name) continue;
      teamList.push({
        name,
        role: String(teamRoles[i] || '').trim(),
        bio: String(teamBios[i] || '').trim(),
        photo: teamPhotoUploads[String(i)] || String(teamExistingPhotos[i] || '').trim(),
      });
    }
    pairs.about_team_json = JSON.stringify(teamList);

    await this.settingsService.setMany(pairs);
    const activeTab = typeof fields._activeTab === 'string' && /^[a-z0-9_-]+$/i.test(fields._activeTab)
      ? `#${fields._activeTab}`
      : '';
    return res.redirect(`/admin/settings${activeTab}`, 302);
  }
}
