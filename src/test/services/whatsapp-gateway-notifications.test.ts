import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WhatsappGatewayService } from '../../services/whatsapp-gateway.service';

describe('WhatsappGatewayService Customer & Service Notifications', () => {
  let mockSettings: any;
  let service: WhatsappGatewayService;

  beforeEach(() => {
    vi.useFakeTimers();
    mockSettings = {
      getMany: vi.fn().mockResolvedValue({
        wa_gateway_enabled: 'true',
        wa_gateway_base_url: 'https://wa.example.com',
        wa_gateway_api_key: 'secret-key',
        wa_gateway_sender: '628111111111',
        wa_gateway_admin_numbers: '',
        wa_gateway_footer: '',
      }),
    };
    service = new WhatsappGatewayService(mockSettings);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('notifyOrderCreated skips when WA gateway disabled', async () => {
    mockSettings.getMany.mockResolvedValue({
      wa_gateway_enabled: 'false',
      wa_gateway_api_key: 'secret-key',
      wa_gateway_sender: '628111111111',
    });
    const spy = vi.spyOn(service, 'sendMessage');
    const res = await service.notifyOrderCreated({
      id: 'o1',
      orderNumber: 'INV/001',
      paymentMethod: 'whatsapp',
      total: 50000,
      shippingAddress: { recipientName: 'Budi', phone: '08123456789' },
      items: [],
    });
    expect(res.skipped).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it('notifyOrderCreated sends cash order with PDF invoice link', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const res = await service.notifyOrderCreated(
      {
        id: 'o1',
        orderNumber: 'INV/20261130/001',
        paymentMethod: 'whatsapp',
        total: 75000,
        courier: 'pickup',
        shippingAddress: { recipientName: 'Siti', phone: '081234567890' },
        items: [{ name: 'Kopi Arabika', qty: 2, price: 37500 }],
      },
      { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' },
    );

    expect(res.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    const [to, msg] = spy.mock.calls[0];
    expect(to).toBe('6281234567890');
    expect(msg).toContain('INV/20261130/001');
    expect(msg).toContain('http://localhost:3000/invoice/order/o1');
    expect(msg).not.toContain('http://localhost:3000/invoice/order/o1/pdf');
  });

  it('notifyOrderCreated sends xendit order with paymentUrl', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const res = await service.notifyOrderCreated(
      {
        id: 'o2',
        orderNumber: 'INV/20261130/002',
        paymentMethod: 'xendit',
        total: 50000,
        shippingAddress: { recipientName: 'Andi', phone: '081234567890' },
        items: [{ name: 'Produk X', qty: 1, price: 50000 }],
      },
      { storeName: 'Asuratech', baseUrl: 'http://localhost:3000', paymentUrl: 'https://checkout.xendit.co/pay/123' },
    );

    expect(res.ok).toBe(true);
    expect(spy.mock.calls[0][1]).toContain('https://checkout.xendit.co/pay/123');
  });

  it('notifyOrderCreated skips direct customer message for manual_transfer, and 5-minute timer sends reminder only if still pending', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const manualOrder = {
      id: 'o-manual-1',
      orderNumber: 'INV/20261130/003',
      paymentMethod: 'manual_transfer',
      status: 'pending',
      total: 120000,
      shippingAddress: { recipientName: 'Dina', phone: '081234567890' },
      items: [{ name: 'Produk M', qty: 1, price: 120000 }],
    };

    const immediateRes = await service.notifyOrderCreated(manualOrder, { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    expect(immediateRes.skipped).toBe(true);
    expect(spy).not.toHaveBeenCalled();

    service.scheduleManualTransferReminder(
      'o-manual-1',
      async () => ({ ...manualOrder, status: 'pending' }),
      {
        storeName: 'Asuratech',
        baseUrl: 'http://localhost:3000',
        bankAccounts: [{ bankName: 'BCA', accountNumber: '123456', accountHolder: 'Toko' }],
      },
    );

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toContain('http://localhost:3000/payment/confirm/o-manual-1');
    expect(spy.mock.calls[0][1]).toContain('BCA: 123456');

    // Should NOT send if status already changed to waiting_confirmation
    spy.mockClear();
    service.scheduleManualTransferReminder(
      'o-manual-2',
      async () => ({ ...manualOrder, id: 'o-manual-2', status: 'waiting_confirmation' }),
      { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' },
    );
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(spy).not.toHaveBeenCalled();
  });

  it('notifyOrderStatusChanged sends messages for paid, processing, shipped, completed (with PDF), cancelled, expired', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const order = {
      id: 'o3',
      orderNumber: 'INV/20261130/004',
      total: 100000,
      courier: 'JNE',
      courierService: 'REG',
      trackingNumber: 'JNE123456',
      shippingAddress: { recipientName: 'Andi', phone: '081999888777' },
    };

    await service.notifyOrderStatusChanged(order, 'paid', { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    expect(spy.mock.calls[0][1]).toContain('lunas');
    expect(spy.mock.calls[0][1]).toContain('http://localhost:3000/invoice/order/o3');

    await service.notifyOrderStatusChanged(order, 'processing', { storeName: 'Asuratech' });
    expect(spy.mock.calls[1][1]).toContain('diproses');

    await service.notifyOrderStatusChanged(order, 'shipped', { storeName: 'Asuratech' });
    expect(spy.mock.calls[2][1]).toContain('JNE123456');

    await service.notifyOrderStatusChanged(order, 'completed', { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    expect(spy.mock.calls[3][1]).toContain('selesai');
    expect(spy.mock.calls[3][1]).toContain('http://localhost:3000/invoice/order/o3');

    await service.notifyOrderStatusChanged(order, 'cancelled', { storeName: 'Asuratech' });
    expect(spy.mock.calls[4][1]).toContain('dibatalkan');

    await service.notifyOrderStatusChanged(order, 'expired', { storeName: 'Asuratech' });
    expect(spy.mock.calls[5][1]).toContain('kedaluwarsa');
  });

  it('notifyServiceCreated omits price/link, and notifyServiceStatusChanged sends total + invoice link on completed', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const svc = {
      id: 's1',
      invoiceNumber: 'SRV-20261130-001',
      customerName: 'Rudi',
      customerPhone: '081234567890',
      serviceNotes: 'Bearing rusak',
      total: 150000,
    };

    await service.notifyServiceCreated(svc, { storeName: 'Asuratech' });
    expect(spy.mock.calls[0][1]).toContain('dicatat');
    expect(spy.mock.calls[0][1]).not.toContain('150.000');
    expect(spy.mock.calls[0][1]).not.toContain('http://localhost:3000/SRV-20261130-001');

    await service.notifyServiceStatusChanged(svc, 'in_progress', { storeName: 'Asuratech' });
    expect(spy.mock.calls[1][1]).toContain('dikerjakan');

    await service.notifyServiceStatusChanged(svc, 'completed', { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    expect(spy.mock.calls[2][1]).toContain('telah *selesai*');
    expect(spy.mock.calls[2][1]).not.toContain('lunas');
    expect(spy.mock.calls[2][1]).toContain('150.000');
    expect(spy.mock.calls[2][1]).toContain('http://localhost:3000/SRV-20261130-001');

    const paidRes = await service.notifyServiceStatusChanged(svc, 'paid', { storeName: 'Asuratech' });
    expect(paidRes.skipped).toBe(true);
    expect(spy).toHaveBeenCalledTimes(3);

    await service.notifyServiceStatusChanged(svc, 'cancelled', { storeName: 'Asuratech' });
    expect(spy.mock.calls[3][1]).toContain('dibatalkan');
  });

  it('notifyServiceStatusChanged includes DP and Sisa/Kurang when dpAmount > 0', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const svcWithDp = {
      id: 's-dp',
      invoiceNumber: 'SRV-20261130-055',
      customerName: 'Dina',
      customerPhone: '081234567890',
      total: 200000,
      dpAmount: 75000,
      remainingAmount: 125000,
    };

    await service.notifyServiceCreated(svcWithDp, { storeName: 'Asuratech' });
    expect(spy.mock.calls[0][1]).toContain('Total Harga: Rp 200.000');
    expect(spy.mock.calls[0][1]).toContain('DP (Dibayar): *Rp 75.000*');
    expect(spy.mock.calls[0][1]).toContain('Sisa / Kurang: *Rp 125.000*');

    await service.notifyServiceStatusChanged(svcWithDp, 'in_progress', { storeName: 'Asuratech' });
    expect(spy.mock.calls[1][1]).toContain('Total Harga: Rp 200.000');
    expect(spy.mock.calls[1][1]).toContain('DP (Dibayar): *Rp 75.000*');
    expect(spy.mock.calls[1][1]).toContain('Sisa / Kurang: *Rp 125.000*');

    await service.notifyServiceStatusChanged(svcWithDp, 'completed', { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    expect(spy.mock.calls[2][1]).toContain('Total Harga: Rp 200.000');
    expect(spy.mock.calls[2][1]).toContain('DP (Dibayar): *Rp 75.000*');
    expect(spy.mock.calls[2][1]).toContain('Sisa / Kurang: *Rp 125.000*');
  });

  it('order WA notifications include Total Harga, DP (Dibayar), and Sisa / Kurang when order has DP', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const dpOrder = {
      id: 'o-dp-wa',
      orderNumber: 'INV/20261130/099',
      total: 300000,
      isDp: true,
      dpAmount: 100000,
      remainingAmount: 200000,
      shippingAddress: { recipientName: 'Fajar', phone: '081234567890' },
    };

    await service.notifyOrderPaymentProofReceived(dpOrder, { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    expect(spy.mock.calls[0][1]).toContain('Total Harga: Rp 300.000');
    expect(spy.mock.calls[0][1]).toContain('DP (Dibayar): *Rp 100.000*');
    expect(spy.mock.calls[0][1]).toContain('Sisa / Kurang: *Rp 200.000*');

    await service.notifyOrderPaymentConfirmed(dpOrder, { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    expect(spy.mock.calls[1][1]).toContain('Pembayaran DP');
    expect(spy.mock.calls[1][1]).toContain('Total Harga: Rp 300.000');
    expect(spy.mock.calls[1][1]).toContain('DP (Dibayar): *Rp 100.000*');
    expect(spy.mock.calls[1][1]).toContain('Sisa / Kurang: *Rp 200.000*');

    await service.notifyOrderStatusChanged(dpOrder, 'processing', { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    expect(spy.mock.calls[2][1]).toContain('Total Harga: Rp 300.000');
    expect(spy.mock.calls[2][1]).toContain('DP (Dibayar): *Rp 100.000*');
    expect(spy.mock.calls[2][1]).toContain('Sisa / Kurang: *Rp 200.000*');
  });

  it('notifyOrderCreated includes Ongkir line for courier or expedition deliveries', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const shippedOrder = {
      id: 'o-ship-1',
      orderNumber: 'INV/20261130/101',
      paymentMethod: 'whatsapp',
      courier: 'Kurir Toko',
      courierService: '12.91 km (±15 menit)',
      shippingCost: 20000,
      total: 3170000,
      items: [{ name: 'Mesin Jahit Portable', qty: 1, price: 3150000 }],
      shippingAddress: { recipientName: 'Santoso', phone: '081234567890' },
    };

    await service.notifyOrderCreated(shippedOrder, { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    expect(spy.mock.calls[0][1]).toContain('Pengiriman: Kurir Toko (12.91 km (±15 menit))');
    expect(spy.mock.calls[0][1]).toContain('Ongkir: Rp 20.000');

    const expOrder = { ...shippedOrder, id: 'o-ship-2', paymentMethod: 'xendit', courier: 'JNE', courierService: 'REG' };
    await service.notifyOrderCreated(expOrder, { storeName: 'Asuratech', paymentUrl: 'https://xendit.co/inv' });
    expect(spy.mock.calls[1][1]).toContain('Pengiriman: JNE (REG)');
    expect(spy.mock.calls[1][1]).toContain('Ongkir: Rp 20.000');

    const fullInvoiceOrder = {
      id: 'o-full-1',
      orderNumber: 'INV/20261130/202',
      paymentMethod: 'whatsapp',
      courier: 'JNE',
      courierService: 'YES',
      subtotal: 900000,
      taxTotal: 10000,
      shippingCost: 25000,
      discountAmount: 15000,
      total: 920000,
      isDp: true,
      dpAmount: 300000,
      remainingAmount: 620000,
      items: [{ name: 'Produk Promo', qty: 1, price: 900000, originalPrice: 1000000 }],
      shippingAddress: { recipientName: 'Budi', phone: '081234567890' },
    };
    await service.notifyOrderCreated(fullInvoiceOrder, { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    const fullMsg = spy.mock.calls[2][1];
    expect(fullMsg).toContain('Harga Normal: Rp 1.000.000');
    expect(fullMsg).toContain('Diskon / Flash Sale: -Rp 100.000');
    expect(fullMsg).toContain('Diskon Tambahan: -Rp 15.000');
    expect(fullMsg).toContain('Pajak: Rp 10.000');
    expect(fullMsg).toContain('Total Harga: Rp 895.000');
    expect(fullMsg).toContain('Ongkir (Terpisah): Rp 25.000');
    expect(fullMsg).toContain('*Total Bayar Tunai: Rp 920.000*');
    expect(fullMsg).toContain('DP (Dibayar): *Rp 300.000*');
    expect(fullMsg).toContain('Sisa / Kurang: *Rp 595.000*');

    await service.notifyOrderCreated(
      { ...fullInvoiceOrder, id: 'o-full-xendit', paymentMethod: 'xendit' },
      { storeName: 'Asuratech', paymentUrl: 'https://xendit.co/dp-inv' },
    );
    const xenditDpMsg = spy.mock.calls[3][1];
    expect(xenditDpMsg).toContain('pembayaran DP online');
    expect(xenditDpMsg).toContain('Total Harga: Rp 895.000');
    expect(xenditDpMsg).toContain('Ongkir (Terpisah): Rp 25.000');
    expect(xenditDpMsg).toContain('*Total Tagihan: Rp 920.000*');
    expect(xenditDpMsg).toContain('DP (Dibayar): *Rp 300.000*');
    expect(xenditDpMsg).toContain('Sisa / Kurang: *Rp 595.000*');
  });

  it('notifyOrderPaymentProofReceived sends confirmation message to customer', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const res = await service.notifyOrderPaymentProofReceived(
      {
        id: 'o4',
        orderNumber: 'INV/20261130/005',
        total: 250000,
        shippingAddress: { recipientName: 'Dewi', phone: '081298765432' },
      },
      { storeName: 'Asuratech' },
    );

    expect(res.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('6281298765432');
    expect(spy.mock.calls[0][1]).toContain('INV/20261130/005');
    expect(spy.mock.calls[0][1]).toContain('menunggu verifikasi admin');
  });

  it('resolves customer phone from database users table via customerId before shippingAddress fallback', async () => {
    const mockAuth = {
      getUserById: vi.fn().mockResolvedValue({
        id: 'cust-1',
        name: 'Member A',
        phone: '081777666555',
      }),
    } as any;
    const svcWithAuth = new WhatsappGatewayService(mockSettings, mockAuth);
    const spy = vi.spyOn(svcWithAuth, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });

    const res = await svcWithAuth.notifyOrderCreated(
      {
        id: 'o5',
        orderNumber: 'INV/20261130/006',
        customerId: 'cust-1',
        paymentMethod: 'whatsapp',
        total: 40000,
        shippingAddress: { recipientName: 'Member A', phone: '' },
        items: [{ name: 'Item A', qty: 1, price: 40000 }],
      },
      { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' },
    );

    expect(res.ok).toBe(true);
    expect(mockAuth.getUserById).toHaveBeenCalledWith('cust-1');
    expect(spy).toHaveBeenCalledWith('6281777666555', expect.stringContaining('INV/20261130/006'));
  });

  it('notifyOrderStatusChanged sends WA for waiting_confirmation and paid, and AdminOrdersController triggers both', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const order = {
      id: 'o6',
      orderNumber: 'INV/20261130/007',
      total: 90000,
      shippingAddress: { recipientName: 'Rina', phone: '081222333444' },
    };

    await service.notifyOrderStatusChanged(order, 'waiting_confirmation', { storeName: 'Asuratech' });
    expect(spy.mock.calls[0][1]).toContain('menunggu verifikasi admin');

    await service.notifyOrderStatusChanged(order, 'paid', { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    expect(spy.mock.calls[1][1]).toContain('diterima / lunas');
    expect(spy.mock.calls[1][1]).toContain('http://localhost:3000/invoice/order/o6');

    const { AdminOrdersController } = await import('../../controllers/admin-orders.controller');
    const mockAuth = { verifyToken: vi.fn().mockReturnValue({ sub: 'a1', role: 'seller' }) } as any;
    const mockOrder = { updateStatus: vi.fn().mockResolvedValue(order) } as any;
    const mockPc = {} as any;
    const mockEmail = { sendOrderCancelled: vi.fn(), sendOrderShipped: vi.fn() } as any;
    const mockSettings = { get: vi.fn().mockResolvedValue('Asuratech') } as any;
    const mockWa = { cancelManualTransferReminder: vi.fn(), notifyOrderStatusChanged: vi.fn().mockResolvedValue({ ok: true }) } as any;

    const ctrl = new AdminOrdersController(mockAuth, mockOrder, mockPc, mockEmail, mockSettings, mockWa);
    const res = { redirect: vi.fn() } as any;

    await ctrl.updateStatus('o6', { cookies: { token: 'jwt' }, headers: { host: 'localhost:3000' }, protocol: 'http', body: { status: 'waiting_confirmation' } } as any, res);
    expect(mockWa.notifyOrderStatusChanged).toHaveBeenCalledWith(order, 'waiting_confirmation', expect.objectContaining({ storeName: 'Asuratech' }));

    await ctrl.updateStatus('o6', { cookies: { token: 'jwt' }, headers: { host: 'localhost:3000' }, protocol: 'http', body: { status: 'paid' } } as any, res);
    expect(mockWa.notifyOrderStatusChanged).toHaveBeenCalledWith(order, 'paid', expect.objectContaining({ storeName: 'Asuratech' }));
  });

  it('OrderService.expireOverdueOrders cancels overdue pending orders after 24h and sends WA notification', async () => {
    const { OrderService } = await import('../../services/order.service');
    const { db } = await import('../../db');

    const overdueOrder = {
      id: 'o-overdue-1',
      orderNumber: 'INV/20261129/001',
      status: 'pending',
      expiresAt: new Date(Date.now() - 1000),
      items: [],
      shippingAddress: { recipientName: 'Budi', phone: '08123456789' },
    };

    const origSelect = db.select;
    const origUpdate = db.update;
    try {
      (db as any).select = vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([overdueOrder]),
        }),
      });
      const returning = vi.fn().mockResolvedValue([{ ...overdueOrder, status: 'cancelled' }]);
      (db as any).update = vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({ returning }),
        }),
      });

      const mockSettingsSvc = { get: vi.fn().mockResolvedValue('Asuratech') } as any;
      const mockWaSvc = {
        cancelManualTransferReminder: vi.fn(),
        notifyOrderStatusChanged: vi.fn().mockResolvedValue({ ok: true }),
      } as any;

      const orderSvc = new OrderService(mockSettingsSvc, mockWaSvc);
      const count = await orderSvc.expireOverdueOrders();

      expect(count).toBe(1);
      expect(mockWaSvc.cancelManualTransferReminder).toHaveBeenCalledWith('o-overdue-1');
      expect(mockWaSvc.notifyOrderStatusChanged).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'o-overdue-1', status: 'cancelled' }),
        'expired',
        { storeName: 'Asuratech' },
      );
    } finally {
      (db as any).select = origSelect;
      (db as any).update = origUpdate;
    }
  });

  it('normalizePhone converts +62, +620, 08, and bare 822... numbers cleanly to 628...', () => {
    expect(service.normalizePhone('+6282245342997')).toBe('6282245342997');
    expect(service.normalizePhone('+62082245342997')).toBe('6282245342997');
    expect(service.normalizePhone('82245342998')).toBe('6282245342998');
    expect(service.normalizePhone('082245342998')).toBe('6282245342998');
  });

  it('resolveBaseUrl prioritizes env URL, then proxy/request headers, then localhost fallback', async () => {
    const { resolveBaseUrl } = await import('../../common/url.helper');
    const prevApp = process.env.APP_URL;
    const prevBase = process.env.BASE_URL;
    const prevDomain = process.env.DOMAIN_URL;
    try {
      delete process.env.APP_URL;
      delete process.env.BASE_URL;
      delete process.env.DOMAIN_URL;

      expect(resolveBaseUrl({ headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'toko.example.com' } }))
        .toBe('https://toko.example.com');
      expect(resolveBaseUrl({ protocol: 'http', headers: { host: 'localhost:3000' } }))
        .toBe('http://localhost:3000');
      expect(resolveBaseUrl(null)).toBe(`http://localhost:${process.env.PORT || '4000'}`);

      process.env.DOMAIN_URL = 'shop.my.id/';
      expect(resolveBaseUrl({ protocol: 'http', headers: { host: 'localhost:3000' } }))
        .toBe('https://shop.my.id');
    } finally {
      if (prevApp !== undefined) process.env.APP_URL = prevApp; else delete process.env.APP_URL;
      if (prevBase !== undefined) process.env.BASE_URL = prevBase; else delete process.env.BASE_URL;
      if (prevDomain !== undefined) process.env.DOMAIN_URL = prevDomain; else delete process.env.DOMAIN_URL;
    }
  });

  it('notifyOrderStatusChanged includes full invoice URL on waiting_confirmation, processing, and shipped', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const order = {
      id: 'o7',
      orderNumber: 'INV/20261130/008',
      total: 50000,
      courier: 'JNE',
      trackingNumber: 'RESI99',
      shippingAddress: { recipientName: 'Tono', phone: '081234567890' },
    };

    await service.notifyOrderStatusChanged(order, 'waiting_confirmation', { storeName: 'Asuratech', baseUrl: 'https://toko.my.id' });
    expect(spy.mock.calls[0][1]).toContain('https://toko.my.id/invoice/order/o7');
    expect(spy.mock.calls[0][1]).not.toContain('/pdf');

    await service.notifyOrderStatusChanged(order, 'processing', { storeName: 'Asuratech', baseUrl: 'https://toko.my.id' });
    expect(spy.mock.calls[1][1]).toContain('https://toko.my.id/invoice/order/o7');
    expect(spy.mock.calls[1][1]).not.toContain('/pdf');

    await service.notifyOrderStatusChanged(order, 'shipped', { storeName: 'Asuratech', baseUrl: 'https://toko.my.id' });
    expect(spy.mock.calls[2][1]).toContain('https://toko.my.id/invoice/order/o7');
    expect(spy.mock.calls[2][1]).not.toContain('/pdf');
  });

  it('notifyOrderStatusChanged marks settled DP orders as LUNAS without remaining balance due', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const settledDpOrder = {
      id: 'o-dp-settled',
      orderNumber: 'INV/20261130/099',
      total: 3170000,
      shippingCost: 20000,
      courier: 'store_courier',
      isDp: true,
      dpAmount: 500000,
      dpSettled: true,
      remainingAmount: 0,
      shippingAddress: { recipientName: 'Santoso', phone: '081234567890' },
    };

    await service.notifyOrderStatusChanged(settledDpOrder, 'completed', { storeName: 'Asuratech', baseUrl: 'http://localhost:3000' });
    const message = spy.mock.calls[0][1];
    expect(message).toContain('DP Awal: Rp 500.000');
    expect(message).toContain('Pelunasan: Rp 2.650.000');
    expect(message).toContain('Status Pembayaran: *LUNAS*');
    expect(message).not.toContain('Sisa / Kurang');
  });

  it('notifyAdminServiceReminder sends reminder with schedule, machine type, and GPS link to admin', async () => {
    mockSettings.getMany.mockResolvedValue({
      wa_gateway_enabled: 'true',
      wa_gateway_base_url: 'https://wa.example.com',
      wa_gateway_api_key: 'secret-key',
      wa_gateway_sender: '628111111111',
      wa_gateway_admin_numbers: '08111222333',
      wa_gateway_footer: '',
    });
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const res = await service.notifyAdminServiceReminder(
      {
        invoiceNumber: 'SRV-20261201-007',
        customerName: 'Budi',
        customerPhone: '081234567890',
        machineType: 'Mesin Jahit Juki DDL-8700',
        scheduledDate: '2026-12-01',
        scheduledTime: '10:00',
        customerAddress: 'Jl. Merdeka No. 5',
        customerLat: '-8.1335',
        customerLng: '113.2248',
        serviceNotes: 'Macet pada dinamo',
      },
      { storeName: 'Asuratech', minutesLeft: 60 },
    );

    expect(res.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    const [targetPhone, text] = spy.mock.calls[0];
    expect(targetPhone).toBe('628111222333');
    expect(text).toContain('REMINDER JADWAL SERVICE (60 MENIT LAGI)');
    expect(text).toContain('#SRV-20261201-007');
    expect(text).toContain('Mesin Jahit Juki DDL-8700');
    expect(text).toContain('2026-12-01 · 10:00 WIB');
    expect(text).toContain('https://www.google.com/maps?q=');
  });

  it('uses custom templates from settingsService when configured for service_completed and order_status_shipped', async () => {
    mockSettings.get = vi.fn().mockImplementation(async (key: string) => {
      if (key === 'wa_tpl_service_completed') {
        return 'CUSTOM SELESAI: {customer_name} | #{invoice_number} | {total} | {invoice_url}';
      }
      if (key === 'wa_tpl_order_status_shipped') {
        return 'CUSTOM KIRIM: {customer_name} | #{order_number} | {courier} | Resi {tracking_number}';
      }
      return null;
    });
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });

    await service.notifyServiceStatusChanged(
      {
        invoiceNumber: 'SRV-999',
        customerName: 'Siti',
        customerPhone: '081234567890',
        total: 175000,
      },
      'completed',
      { storeName: 'Asuratech', baseUrl: 'https://asuratech.id' },
    );

    expect(spy).toHaveBeenCalledWith(
      '6281234567890',
      'CUSTOM SELESAI: Siti | #SRV-999 | Rp 175.000 | https://asuratech.id/SRV-999',
    );

    await service.notifyOrderStatusChanged(
      {
        id: 'o-ship-1',
        orderNumber: 'INV-101',
        courier: 'JNE',
        courierService: 'REG',
        trackingNumber: 'JNE12345',
        shippingAddress: { recipientName: 'Andi', phone: '085566778899' },
      },
      'shipped',
      { storeName: 'Asuratech', baseUrl: 'https://asuratech.id' },
    );

    expect(spy).toHaveBeenCalledWith(
      '6285566778899',
      'CUSTOM KIRIM: Andi | #INV-101 | JNE (REG) | Resi JNE12345',
    );
  });

  it('supplies discount_total, shipping_cost, dp_summary, service_summary, and transport_fee to custom templates', async () => {
    mockSettings.getMany.mockResolvedValue({
      wa_gateway_enabled: 'true',
      wa_gateway_base_url: 'https://wa.example.com',
      wa_gateway_api_key: 'secret-key',
      wa_gateway_sender: '628999888777',
      wa_gateway_admin_numbers: '628111222333',
      wa_gateway_footer: '',
    });
    mockSettings.get = vi.fn().mockImplementation(async (k: string) => {
      if (k === 'wa_tpl_order_created_cash') {
        return 'Order #{order_number} | Ongkir: {shipping_cost} | Diskon: {discount_total} | Total: {total}';
      }
      if (k === 'wa_tpl_admin_new_order') {
        return 'Admin #{order_number} | Diskon: {discount_total} | {dp_summary}';
      }
      if (k === 'wa_tpl_service_completed') {
        return 'Service #{invoice_number} | Transport: {transport_fee}\n{service_summary}';
      }
      return null;
    });
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });

    await service.notifyOrderCreated(
      {
        id: 'o-custom-tag-1',
        orderNumber: 'INV-TAG-1',
        paymentMethod: 'cash',
        courier: 'JNE',
        shippingCost: 20000,
        discountAmount: 10000,
        total: 160000,
        isDp: true,
        dpAmount: 50000,
        remainingAmount: 110000,
        items: [{ name: 'Mesin Mini', qty: 1, price: 150000, originalPrice: 200000 }],
        shippingAddress: { recipientName: 'Rudi', phone: '081234567890' },
      },
      { storeName: 'Asuratech', baseUrl: 'https://asuratech.id' },
    );

    expect(spy).toHaveBeenCalledWith(
      '628111222333',
      'Admin #INV-TAG-1 | Diskon: Rp 60.000 | Skema DP: *Rp 50.000* (Sisa: Rp 110.000)',
    );
    expect(spy).toHaveBeenCalledWith(
      '6281234567890',
      'Order #INV-TAG-1 | Ongkir: Rp 20.000 | Diskon: Rp 60.000 | Total: Rp 160.000',
    );

    await service.notifyServiceStatusChanged(
      {
        invoiceNumber: 'SRV-TAG-1',
        customerName: 'Dina',
        customerPhone: '081987654321',
        servicePrice: 100000,
        transportFee: 25000,
        items: [{ name: 'Jarum', qty: 2, price: 15000, subtotal: 30000 }],
        total: 155000,
      },
      'completed',
      { storeName: 'Asuratech', baseUrl: 'https://asuratech.id' },
    );

    expect(spy).toHaveBeenCalledWith(
      '6281987654321',
      'Service #SRV-TAG-1 | Transport: Rp 25.000\nBiaya Jasa Service: Rp 100.000\nBiaya Transportasi: Rp 25.000\nSparepart / Produk: Rp 30.000\n*Total Biaya: Rp 155.000*',
    );
  });

  it('notifyServiceBookingCreated sends default confirmation message with scheduled date and time', async () => {
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });

    const res = await service.notifyServiceBookingCreated(
      {
        invoiceNumber: 'SRV-20261201-010',
        customerName: 'Siti',
        customerPhone: '081234567890',
        machineType: 'Mesin Jahit Brother',
        scheduledDate: '2026-12-02',
        scheduledTime: '13:00',
        customerAddress: 'Jl. Melati No. 5',
        serviceNotes: 'Benang sering putus',
      },
      { storeName: 'Asuratech' },
    );

    expect(res.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('6281234567890');
    expect(spy.mock.calls[0][1]).toContain('Selamat, Anda berhasil booking');
    expect(spy.mock.calls[0][1]).toContain('2026-12-02 pukul 13:00 WIB');
    expect(spy.mock.calls[0][1]).toContain('SRV-20261201-010');
  });

  it('notifyServiceBookingCreated uses custom editable template wa_tpl_service_booking_created when set', async () => {
    mockSettings.get = vi.fn().mockImplementation(async (key: string) => {
      if (key === 'wa_tpl_service_booking_created') {
        return 'Selamat {customer_name}, booking #{invoice_number} dijadwalkan pada {scheduled_date} jam {scheduled_time} WIB.';
      }
      return null;
    });
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });

    const res = await service.notifyServiceBookingCreated(
      {
        invoiceNumber: 'SRV-20261201-011',
        customerName: 'Budi',
        customerPhone: '085612345678',
        machineType: 'Mesin Obras',
        scheduledDate: '2026-12-03',
        scheduledTime: '10:00',
        customerAddress: 'Jl. Kenanga No. 8',
        serviceNotes: 'Servis rutin',
      },
      { storeName: 'Asuratech' },
    );

    expect(res.ok).toBe(true);
    expect(spy).toHaveBeenCalledWith(
      '6285612345678',
      'Selamat Budi, booking #SRV-20261201-011 dijadwalkan pada 2026-12-03 jam 10:00 WIB.',
    );
  });

  it('notifyServiceCancelled sends notifications to both customer and admin with default and custom templates', async () => {
    mockSettings.getMany.mockResolvedValue({
      wa_gateway_enabled: 'true',
      wa_gateway_base_url: 'https://wa.example.com',
      wa_gateway_api_key: 'secret-key',
      wa_gateway_sender: '628111111111',
      wa_gateway_admin_numbers: '628111222333',
      wa_gateway_footer: '',
    });
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });
    const booking = {
      invoiceNumber: 'SRV-20261201-012',
      customerName: 'Rina',
      customerPhone: '081234567890',
      machineType: 'Mesin Jahit Singer',
      scheduledDate: '2026-12-04',
      scheduledTime: '14:00',
      customerAddress: 'Jl. Mawar No. 9',
    };

    const defaultRes = await service.notifyServiceCancelled(booking, {
      storeName: 'Asuratech',
      cancelledBy: 'Pelanggan',
    });

    expect(defaultRes.customer.ok).toBe(true);
    expect(defaultRes.admin.ok).toBe(true);
    expect(spy).toHaveBeenCalledWith('6281234567890', expect.stringContaining('SRV-20261201-012'));
    expect(spy).toHaveBeenCalledWith('6281234567890', expect.stringContaining('dibatalkan'));
    expect(spy).toHaveBeenCalledWith('628111222333', expect.stringContaining('Dibatalkan oleh: *Pelanggan*'));
    expect(spy).toHaveBeenCalledWith('628111222333', expect.stringContaining('2026-12-04 · 14:00 WIB'));

    spy.mockClear();
    mockSettings.get = vi.fn().mockImplementation(async (key: string) => {
      if (key === 'wa_tpl_service_cancelled') {
        return 'Booking #{invoice_number} ({machine_type} {scheduled_date} {scheduled_time}) dibatalkan.';
      }
      if (key === 'wa_tpl_admin_service_cancelled') {
        return 'Admin alert: #{invoice_number} oleh {cancelled_by} - {customer_name}';
      }
      return null;
    });

    await service.notifyServiceCancelled(booking, {
      storeName: 'Asuratech',
      cancelledBy: 'Pelanggan',
    });

    expect(spy).toHaveBeenCalledWith(
      '6281234567890',
      'Booking #SRV-20261201-012 (Mesin Jahit Singer 2026-12-04 14:00) dibatalkan.',
    );
    expect(spy).toHaveBeenCalledWith(
      '628111222333',
      'Admin alert: #SRV-20261201-012 oleh Pelanggan - Rina',
    );
  });

  it('notifyOrderCreated sends shipping address and Google Maps link to admin/staff on checkout', async () => {
    mockSettings.getMany.mockResolvedValue({
      wa_gateway_enabled: 'true',
      wa_gateway_base_url: 'https://wa.example.com',
      wa_gateway_api_key: 'secret-key',
      wa_gateway_sender: '628111111111',
      wa_gateway_admin_numbers: '628999888777',
      wa_gateway_footer: '',
    });
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });

    await service.notifyOrderCreated(
      {
        id: 'ord-map-1',
        orderNumber: 'INV/20261201/020',
        paymentMethod: 'cash',
        courier: 'local',
        courierService: 'Kurir Toko',
        shippingCost: 15000,
        total: 315000,
        shippingAddress: {
          recipientName: 'Andi',
          phone: '081234567890',
          addressLine: 'Jl. Ahmad Yani No. 10',
          city: 'Lumajang',
          province: 'Jawa Timur',
          latitude: '-8.1335',
          longitude: '113.2248',
        },
        items: [{ name: 'Mesin Jahit', qty: 1, price: 300000 }],
      },
      { storeName: 'Asuratech', baseUrl: 'https://asuratech.id' },
    );

    expect(spy).toHaveBeenCalledWith('628999888777', expect.stringContaining('Jl. Ahmad Yani No. 10, Lumajang, Jawa Timur'));
    expect(spy).toHaveBeenCalledWith('628999888777', expect.stringContaining('https://www.google.com/maps?q=-8.1335%2C113.2248'));
  });

  it('notifyOrderStatusChanged("shipped") notifies admin/staff with address, Google Maps link, and invoice link', async () => {
    mockSettings.getMany.mockResolvedValue({
      wa_gateway_enabled: 'true',
      wa_gateway_base_url: 'https://wa.example.com',
      wa_gateway_api_key: 'secret-key',
      wa_gateway_sender: '628111111111',
      wa_gateway_admin_numbers: '628999888777',
      wa_gateway_footer: '',
    });
    const spy = vi.spyOn(service, 'sendMessage').mockResolvedValue({ ok: true, message: 'Sent', raw: {} });

    await service.notifyOrderStatusChanged(
      {
        id: 'ord-ship-1',
        orderNumber: 'INV/20261201/021',
        courier: 'jne',
        courierService: 'REG',
        trackingNumber: 'JNE12345',
        total: 500000,
        shippingAddress: {
          recipientName: 'Budi',
          phone: '081234567890',
          addressLine: 'Jl. Panglima Sudirman No. 22',
          city: 'Lumajang',
        },
      },
      'shipped',
      { storeName: 'Asuratech', baseUrl: 'https://asuratech.id' },
    );

    expect(spy).toHaveBeenCalledWith('6281234567890', expect.stringContaining('telah *dikirim*'));
    expect(spy).toHaveBeenCalledWith('628999888777', expect.stringContaining('Jl. Panglima Sudirman No. 22, Lumajang'));
    expect(spy).toHaveBeenCalledWith('628999888777', expect.stringContaining('https://www.google.com/maps/search/?api=1&query='));
    expect(spy).toHaveBeenCalledWith('628999888777', expect.stringContaining('https://asuratech.id/invoice/order/ord-ship-1'));
  });
});
