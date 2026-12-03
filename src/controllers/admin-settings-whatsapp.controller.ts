import { Controller, Get, Optional, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { SettingsService } from '../services/settings.service';
import { DEFAULT_WA_GATEWAY_BASE_URL, WhatsappGatewayService } from '../services/whatsapp-gateway.service';
import { requireAdmin } from '../common/auth.helper';
import { WA_TEMPLATE_GROUPS, WA_TEMPLATE_KEYS, WA_TEMPLATES } from '../common/wa-templates';

const WHATSAPP_SETTING_KEYS = [
  'whatsapp_number',
  'whatsapp_enabled',
  'whatsapp_template',
  'pickup_store_address',
  'wa_gateway_enabled',
  'wa_gateway_base_url',
  'wa_gateway_api_key',
  'wa_gateway_sender',
  'wa_gateway_admin_numbers',
  'wa_gateway_footer',
];

const DEFAULT_WHATSAPP_TEMPLATE = `Halo, saya ingin memesan dari pesanan #{order_number}.
Nama: {customer_name}
Metode Pengambilan: {fulfillment}

Pesanan:
{items}

Total: {total}

Mohon konfirmasi pesanan saya. Terima kasih!`;

@Controller('/admin/settings/whatsapp')
export class AdminSettingsWhatsappController {
  constructor(
    private readonly authService: AuthService,
    private readonly settingsService: SettingsService,
    @Optional() private readonly waGateway?: WhatsappGatewayService,
  ) {}

  private async guardAdmin(req: FastifyRequest, res: FastifyReply) {
    return requireAdmin(req, res, this.authService);
  }

  private normalizeGatewayBaseUrl(raw?: string | null): string {
    if (this.waGateway) return this.waGateway.normalizeBaseUrl(raw);
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) return DEFAULT_WA_GATEWAY_BASE_URL;
    return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  }

  private normalizePhoneList(raw?: string): string {
    if (this.waGateway) return this.waGateway.normalizePhone(raw || '');
    return String(raw || '')
      .split('|')
      .map((part) => {
        const s = part.trim();
        if (!s) return '';
        let digits = s.replace(/\D/g, '');
        if (digits.startsWith('0')) digits = '62' + digits.slice(1);
        return digits;
      })
      .filter(Boolean)
      .join('|');
  }

  @Get()
  async whatsappPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const s = await this.settingsService.getMany(WHATSAPP_SETTING_KEYS);

    return res.view('admin/settings-whatsapp.ejs', {
      pageTitle: 'WhatsApp Settings — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'settings',
      settingsActive: 'whatsapp',
      whatsappSettings: {
        whatsappNumber: s.whatsapp_number || '',
        whatsappEnabled: s.whatsapp_enabled === 'true',
        whatsappTemplate: s.whatsapp_template || DEFAULT_WHATSAPP_TEMPLATE,
        pickupStoreAddress: s.pickup_store_address || '',
      },
      gatewaySettings: {
        enabled: s.wa_gateway_enabled === 'true',
        baseUrl: this.normalizeGatewayBaseUrl(s.wa_gateway_base_url || undefined),
        apiKey: s.wa_gateway_api_key || '',
        sender: s.wa_gateway_sender || '',
        adminNumbers: s.wa_gateway_admin_numbers || '',
        footer: s.wa_gateway_footer || '',
      },
    });
  }

  @Post()
  async saveWhatsappSettings(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, string>) || {};

    const pairs: Record<string, string> = {
      whatsapp_number: (body.whatsappNumber || '').trim(),
      pickup_store_address: (body.pickupStoreAddress || '').trim(),
      wa_gateway_enabled: body.waGatewayEnabled ? 'true' : 'false',
      wa_gateway_base_url: this.normalizeGatewayBaseUrl(body.waGatewayBaseUrl),
      wa_gateway_api_key: (body.waGatewayApiKey || '').trim(),
      wa_gateway_sender: this.normalizePhoneList(body.waGatewaySender),
      wa_gateway_admin_numbers: this.normalizePhoneList(body.waGatewayAdminNumbers),
      wa_gateway_footer: (body.waGatewayFooter || '').trim(),
    };

    if (body.whatsappEnabled !== undefined) {
      pairs.whatsapp_enabled = body.whatsappEnabled ? 'true' : 'false';
    }
    if (body.whatsappTemplate !== undefined) {
      pairs.whatsapp_template = body.whatsappTemplate || '';
    }

    await this.settingsService.setMany(pairs);
    return res.redirect('/admin/settings/whatsapp', 302);
  }

  @Get('/templates')
  async templatesPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const savedMap = typeof this.settingsService.getMany === 'function'
      ? await this.settingsService.getMany(WA_TEMPLATE_KEYS)
      : {};
    const query = (req.query as Record<string, string>) || {};

    const templates = WA_TEMPLATES.map((def) => {
      const savedRaw = String(savedMap[def.key] || '').replace(/\r\n/g, '\n').trim();
      const defaultNorm = def.defaultTemplate.replace(/\r\n/g, '\n').trim();
      const isCustom = Boolean(savedRaw && savedRaw !== defaultNorm);
      return {
        ...def,
        value: savedRaw || def.defaultTemplate,
        isCustom,
      };
    });

    return res.view('admin/settings-whatsapp-templates.ejs', {
      pageTitle: 'Template Pesan WhatsApp — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'settings',
      settingsActive: 'whatsapp',
      groups: WA_TEMPLATE_GROUPS,
      templates,
      saved: query.saved === '1',
    });
  }

  @Post('/templates')
  async saveTemplates(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const body = (req.body as Record<string, string>) || {};
    const pairs: Record<string, string> = {};

    for (const def of WA_TEMPLATES) {
      const incoming = String(body[def.key] || '').replace(/\r\n/g, '\n').trim();
      const defaultNorm = def.defaultTemplate.replace(/\r\n/g, '\n').trim();
      pairs[def.key] = !incoming || incoming === defaultNorm ? '' : incoming;
    }

    await this.settingsService.setMany(pairs);
    return res.redirect('/admin/settings/whatsapp/templates?saved=1', 302);
  }

  @Get('/status')
  async gatewayStatus(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    if (!this.waGateway) {
      return res.status(503).send({ ok: false, configured: false, connected: false, statusText: 'Unavailable', message: 'WA Gateway service unavailable' });
    }

    const q = (req.query as Record<string, string>) || {};
    const result = await this.waGateway.getDeviceInfo({
      baseUrl: q.baseUrl || undefined,
      sender: q.sender || undefined,
    });
    return res.send(result);
  }

  @Get('/qr')
  async gatewayQr(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    if (!this.waGateway) {
      return res.status(503).send({ ok: false, alreadyConnected: false, qrcode: null, message: 'WA Gateway service unavailable' });
    }

    const q = (req.query as Record<string, string>) || {};
    const result = await this.waGateway.generateQr({
      baseUrl: q.baseUrl || undefined,
      sender: q.sender || undefined,
      force: true,
    });
    return res.send(result);
  }

  @Post('/logout')
  async gatewayLogout(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    if (!this.waGateway) {
      return res.status(503).send({ ok: false, message: 'WA Gateway service unavailable' });
    }

    const body = (req.body as Record<string, string>) || {};
    const result = await this.waGateway.logoutDevice({
      baseUrl: body.baseUrl || undefined,
      sender: body.sender || undefined,
    });
    return res.send(result);
  }

  @Post('/test')
  async gatewayTestSend(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    if (!this.waGateway) {
      return res.status(503).send({ ok: false, message: 'WA Gateway service unavailable' });
    }

    const body = (req.body as Record<string, string>) || {};
    const number = String(body.number || '').trim();
    const message = String(body.message || '').trim();
    if (!number || !message) {
      return res.status(400).send({ ok: false, message: 'Nomor tujuan dan isi pesan tes wajib diisi.' });
    }

    const result = await this.waGateway.sendMessage(number, message, { skipRetry: true });
    return res.send(result);
  }
}
