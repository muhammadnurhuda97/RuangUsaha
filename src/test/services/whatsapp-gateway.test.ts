import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_WA_GATEWAY_BASE_URL, WhatsappGatewayService } from '../../services/whatsapp-gateway.service';
import { AdminSettingsWhatsappController } from '../../controllers/admin-settings-whatsapp.controller';

describe('WhatsappGatewayService', () => {
  let service: WhatsappGatewayService;
  let mockSettings: any;
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockSettings = {
      getMany: vi.fn().mockResolvedValue({
        wa_gateway_enabled: 'true',
        wa_gateway_base_url: 'https://whatsapp.rmt-lumajangnetwork.my.id/',
        wa_gateway_api_key: 'test-api-key',
        wa_gateway_sender: '6281234567890',
        wa_gateway_admin_numbers: '628111111111|628222222222',
        wa_gateway_footer: 'Pesan otomatis',
      }),
    };
    service = new WhatsappGatewayService(mockSettings);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('normalizes base URLs and falls back to default', () => {
    expect(service.normalizeBaseUrl('')).toBe(DEFAULT_WA_GATEWAY_BASE_URL);
    expect(service.normalizeBaseUrl('https://wa.example.com///')).toBe('https://wa.example.com');
    expect(service.normalizeBaseUrl('wa.example.com/')).toBe('https://wa.example.com');
  });

  it('normalizes single, multi-target, and JID phone numbers', () => {
    expect(service.normalizePhone('0812-3456-7890')).toBe('6281234567890');
    expect(service.normalizePhone('+62 811-1111-111 | 082222222222')).toBe('628111111111|6282222222222');
    expect(service.normalizePhone('120363000000@g.us')).toBe('120363000000@g.us');
  });

  it('returns connected device info from /info-devices', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        status: true,
        info: [{ body: '6281234567890', status: 'Connected' }],
      }),
    }) as any;

    const info = await service.getDeviceInfo();
    expect(info.ok).toBe(true);
    expect(info.connected).toBe(true);
    expect(info.statusText).toBe('Terhubung');
    expect(global.fetch).toHaveBeenCalledWith(
      'https://whatsapp.rmt-lumajangnetwork.my.id/info-devices',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('generates QR code data URL from /generate-qr', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        status: false,
        qrcode: 'data:image/png;base64,iVBORw0KGgo=',
        msg: 'Scan QR',
      }),
    }) as any;

    const qr = await service.generateQr({ force: true });
    expect(qr.ok).toBe(true);
    expect(qr.alreadyConnected).toBe(false);
    expect(qr.qrcode).toBe('data:image/png;base64,iVBORw0KGgo=');
  });

  it('detects already connected device on /generate-qr', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        status: false,
        msg: 'Device already connected!',
      }),
    }) as any;

    const qr = await service.generateQr();
    expect(qr.ok).toBe(true);
    expect(qr.alreadyConnected).toBe(true);
    expect(qr.qrcode).toBeNull();
  });

  it('logs out device via POST /logout-device and sends text via POST /send-message', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: true, msg: 'Message sent successfully!' }),
    }) as any;

    const sent = await service.sendMessage('081333444555', 'Halo tes');
    expect(sent.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(
      'https://whatsapp.rmt-lumajangnetwork.my.id/send-message',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          api_key: 'test-api-key',
          sender: '6281234567890',
          number: '6281333444555',
          message: 'Halo tes',
          footer: 'Pesan otomatis',
        }),
      }),
    );

    const out = await service.logoutDevice();
    expect(out.ok).toBe(true);
  });
});

describe('AdminSettingsWhatsappController gateway endpoints', () => {
  let controller: AdminSettingsWhatsappController;
  let mockAuth: any;
  let mockSettings: any;
  let mockWaGateway: any;

  function req(overrides = {}) {
    return { cookies: { token: 'jwt' }, query: {}, body: {}, ...overrides } as any;
  }
  function res() {
    return { view: vi.fn(), redirect: vi.fn(), status: vi.fn().mockReturnThis(), send: vi.fn() } as any;
  }

  beforeEach(() => {
    mockAuth = {
      verifyToken: vi.fn().mockReturnValue({ sub: 'u1', role: 'seller' }),
      getUserById: vi.fn().mockResolvedValue({ name: 'Admin' }),
    };
    mockSettings = { getMany: vi.fn().mockResolvedValue({}), setMany: vi.fn() };
    mockWaGateway = {
      normalizeBaseUrl: vi.fn((v) => v || DEFAULT_WA_GATEWAY_BASE_URL),
      normalizePhone: vi.fn((v) => v || ''),
      getDeviceInfo: vi.fn().mockResolvedValue({ ok: true, configured: true, connected: true, statusText: 'Terhubung' }),
      generateQr: vi.fn().mockResolvedValue({ ok: true, alreadyConnected: false, qrcode: 'data:image/png;base64,ABC' }),
      logoutDevice: vi.fn().mockResolvedValue({ ok: true, message: 'Disconnected' }),
      sendMessage: vi.fn().mockResolvedValue({ ok: true, message: 'Sent' }),
    };
    controller = new AdminSettingsWhatsappController(mockAuth, mockSettings, mockWaGateway);
  });

  it('serves status, qr, logout, and test endpoints for admin', async () => {
    const r1 = res();
    await controller.gatewayStatus(req(), r1);
    expect(r1.send).toHaveBeenCalledWith(expect.objectContaining({ connected: true }));

    const r2 = res();
    await controller.gatewayQr(req(), r2);
    expect(r2.send).toHaveBeenCalledWith(expect.objectContaining({ qrcode: 'data:image/png;base64,ABC' }));

    const r3 = res();
    await controller.gatewayLogout(req(), r3);
    expect(r3.send).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));

    const r4 = res();
    await controller.gatewayTestSend(req({ body: { number: '628123', message: 'Halo' } }), r4);
    expect(mockWaGateway.sendMessage).toHaveBeenCalledWith('628123', 'Halo');
    expect(r4.send).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  });
});
