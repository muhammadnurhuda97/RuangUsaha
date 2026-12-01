import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WA_TEMPLATES } from '../../common/wa-templates';

describe('AdminSettingsWhatsappController — Message Templates', () => {
  let controller: any;
  let mockAuth: any;
  let mockSettings: any;

  function req(overrides = {}) {
    return {
      cookies: { token: 'tok' },
      headers: { host: 'localhost:3000' },
      protocol: 'http',
      query: {},
      body: {},
      ...overrides,
    };
  }

  function res() {
    return {
      view: vi.fn(),
      redirect: vi.fn(),
      status: vi.fn().mockReturnThis(),
      send: vi.fn(),
    } as any;
  }

  beforeEach(async () => {
    mockAuth = {
      verifyToken: vi.fn().mockReturnValue({ sub: 'u1', role: 'seller' }),
      getUserById: vi.fn().mockResolvedValue({ id: 'u1', name: 'Admin' }),
    };
    mockSettings = {
      getMany: vi.fn().mockResolvedValue({
        wa_tpl_service_completed: 'Custom selesai {invoice_number}',
      }),
      setMany: vi.fn().mockResolvedValue(undefined),
    };

    const { AdminSettingsWhatsappController } = await import('../../controllers/admin-settings-whatsapp.controller');
    controller = new AdminSettingsWhatsappController(mockAuth, mockSettings);
  });

  it('GET /admin/settings/whatsapp/templates renders all templates with custom/default flags', async () => {
    const r = res();
    await controller.templatesPage(req({ query: { saved: '1' } }), r);

    expect(r.view).toHaveBeenCalledWith(
      'admin/settings-whatsapp-templates.ejs',
      expect.objectContaining({
        settingsActive: 'whatsapp',
        saved: true,
        templates: expect.any(Array),
      }),
    );

    const viewArgs = r.view.mock.calls[0][1];
    expect(viewArgs.templates.length).toBe(WA_TEMPLATES.length);
    expect(viewArgs.templates.some((t: any) => t.key === 'whatsapp_template')).toBe(false);
    const completedTpl = viewArgs.templates.find((t: any) => t.key === 'wa_tpl_service_completed');
    expect(completedTpl?.isCustom).toBe(true);
    expect(completedTpl?.value).toBe('Custom selesai {invoice_number}');
  });

  it('POST /admin/settings/whatsapp/templates saves custom values and stores empty string when matching default', async () => {
    const defaultCreated = WA_TEMPLATES.find((t) => t.key === 'wa_tpl_service_created')!;
    const r = res();

    await controller.saveTemplates(
      req({
        body: {
          wa_tpl_order_created_cash: 'Tunai baru #{order_number} ({shipping_cost})',
          wa_tpl_service_completed: 'Pesan custom selesai #{invoice_number}',
          wa_tpl_service_created: defaultCreated.defaultTemplate,
        },
      }),
      r,
    );

    expect(mockSettings.setMany).toHaveBeenCalledWith(
      expect.objectContaining({
        wa_tpl_order_created_cash: 'Tunai baru #{order_number} ({shipping_cost})',
        wa_tpl_service_completed: 'Pesan custom selesai #{invoice_number}',
        wa_tpl_service_created: '',
      }),
    );
    expect(r.redirect).toHaveBeenCalledWith('/admin/settings/whatsapp/templates?saved=1', 302);
  });
});
