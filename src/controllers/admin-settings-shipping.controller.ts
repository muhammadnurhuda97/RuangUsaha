import { Controller, Get, Post, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { SettingsService } from '../services/settings.service';
import { requireAdmin } from '../common/auth.helper';

@Controller('/admin/settings')
export class AdminSettingsShippingController {
  constructor(
    private readonly authService: AuthService,
    private readonly settingsService: SettingsService,
  ) {}

  private async guardAdmin(req: FastifyRequest, res: FastifyReply) {
    return requireAdmin(req, res, this.authService);
  }

  /* ── Currencies ──────────────────────────────── */

  @Get('/currencies')
  async currenciesPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const currencies = await this.settingsService.getCurrencies();

    return res.view('admin/settings-currencies.ejs', {
      pageTitle: 'Currencies — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'settings',
      currencies,
    });
  }

  @Post('/currencies/toggle')
  async toggleCurrency(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    const { code } = req.body as Record<string, string>;
    if (code) await this.settingsService.toggleCurrency(code);
    return res.redirect('/admin/settings/currencies', 302);
  }

  @Post('/currencies/:code/rate')
  async updateExchangeRate(@Param('code') code: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    const { exchangeRate } = req.body as Record<string, string>;
    if (exchangeRate) await this.settingsService.updateExchangeRate(code, exchangeRate);
    return res.redirect('/admin/settings/currencies', 302);
  }

  /* ── Custom Shipping Methods ─────────────────── */

  @Get('/shipping-methods')
  async shippingMethodsPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const methods = await this.settingsService.getShippingMethods();
    const s = typeof this.settingsService.getMany === 'function'
      ? await this.settingsService.getMany([
        'local_delivery_enabled',
        'local_delivery_name',
        'local_delivery_base_km',
        'local_delivery_base_cost',
        'local_delivery_per_km',
        'local_delivery_max_km',
        'store_lat',
        'store_lng',
      ])
      : {};

    return res.view('admin/settings-shipping-methods.ejs', {
      pageTitle: 'Shipping Methods — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'settings',
      shippingMethods: methods,
      distanceConfig: {
        enabled: s?.local_delivery_enabled === 'true',
        name: s?.local_delivery_name || 'Kurir Toko',
        baseKm: s?.local_delivery_base_km || '3',
        baseCost: s?.local_delivery_base_cost || '5000',
        perKmCost: s?.local_delivery_per_km || '2000',
        maxRadiusKm: s?.local_delivery_max_km || '15',
        hasStoreCoords: !!(s?.store_lat && s?.store_lng),
      },
    });
  }

  @Post('/shipping-methods/distance-config')
  async saveDistanceConfig(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, string>) || {};
    await this.settingsService.setMany({
      local_delivery_enabled: body.localDeliveryEnabled === '1' ? 'true' : 'false',
      local_delivery_name: (body.localDeliveryName || 'Kurir Toko').trim(),
      local_delivery_base_km: String(Math.max(0, parseFloat(body.localDeliveryBaseKm || '3') || 0)),
      local_delivery_base_cost: String(Math.max(0, parseInt(body.localDeliveryBaseCost || '5000', 10) || 0)),
      local_delivery_per_km: String(Math.max(0, parseInt(body.localDeliveryPerKm || '2000', 10) || 0)),
      local_delivery_max_km: String(Math.max(0, parseFloat(body.localDeliveryMaxKm || '15') || 0)),
    });
    const target = body._redirectTo === '/admin/settings/shipping-methods' ? '/admin/settings/shipping-methods' : '/admin/settings#shipping';
    return res.redirect(target, 302);
  }

  @Post('/shipping-methods')
  async addShippingMethod(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const { name, cost, description, _redirectTo } = req.body as Record<string, string>;
    if (name && cost !== undefined) {
      await this.settingsService.addShippingMethod({
        name,
        cost: parseInt(cost, 10) || 0,
        description: description || null,
      });
    }
    const target = _redirectTo === '/admin/settings/shipping-methods' ? '/admin/settings/shipping-methods' : '/admin/settings#shipping';
    return res.redirect(target, 302);
  }

  @Post('/shipping-methods/:id')
  async editShippingMethod(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const { name, cost, description, _redirectTo } = req.body as Record<string, string>;
    if (name && cost !== undefined) {
      await this.settingsService.editShippingMethod(id, {
        name,
        cost: parseInt(cost, 10) || 0,
        description: description || null,
      });
    }
    const target = _redirectTo === '/admin/settings/shipping-methods' ? '/admin/settings/shipping-methods' : '/admin/settings#shipping';
    return res.redirect(target, 302);
  }

  @Post('/shipping-methods/:id/toggle')
  async toggleShippingMethod(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    await this.settingsService.toggleShippingMethod(id);
    const body = (req.body as Record<string, string>) || {};
    const target = body._redirectTo === '/admin/settings/shipping-methods' ? '/admin/settings/shipping-methods' : '/admin/settings#shipping';
    return res.redirect(target, 302);
  }

  @Post('/shipping-methods/:id/delete')
  async deleteShippingMethod(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    await this.settingsService.deleteShippingMethod(id);
    const body = (req.body as Record<string, string>) || {};
    const target = body._redirectTo === '/admin/settings/shipping-methods' ? '/admin/settings/shipping-methods' : '/admin/settings#shipping';
    return res.redirect(target, 302);
  }
}
