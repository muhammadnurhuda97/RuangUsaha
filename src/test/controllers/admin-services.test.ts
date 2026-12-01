import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';

const mockDbChain: any = {
  select: vi.fn(),
  from: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  offset: vi.fn(),
  insert: vi.fn(),
  values: vi.fn(),
  returning: vi.fn(),
  update: vi.fn(),
  set: vi.fn(),
  delete: vi.fn(),
};

for (const fn of Object.keys(mockDbChain)) {
  if (fn !== 'returning') {
    mockDbChain[fn].mockReturnValue(mockDbChain);
  }
}

vi.mock('../../db', () => ({ db: mockDbChain }));

describe('ServiceOrderService', () => {
  let service: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    for (const fn of Object.keys(mockDbChain)) {
      if (fn !== 'returning') {
        mockDbChain[fn].mockReturnValue(mockDbChain);
      }
    }
    const { ServiceOrderService } = await import('../../services/service-order.service');
    service = new ServiceOrderService();
  });

  it('normalizePhone converts leading 0 to 62 and strips non-digits', () => {
    expect(service.normalizePhone('0812-3456-7890')).toBe('6281234567890');
    expect(service.normalizePhone('+62 813 9999 0000')).toBe('6281399990000');
  });

  it('create calculates subtotal and total from servicePrice and items', async () => {
    // generateInvoiceNumber query
    mockDbChain.where.mockResolvedValueOnce([{ count: 2 }]);
    const fakeCreated = {
      id: 'svc-1',
      invoiceNumber: 'SRV-20261127-003',
      customerName: 'Budi',
      customerPhone: '08123456789',
      servicePrice: 50000,
      items: [{ productId: 'p1', name: 'Bearing', price: 25000, qty: 2, subtotal: 50000 }],
      subtotal: 100000,
      total: 100000,
      status: 'pending',
    };
    mockDbChain.returning.mockResolvedValueOnce([fakeCreated]);

    const created = await service.create({
      customerName: 'Budi',
      customerPhone: '08123456789',
      servicePrice: 50000,
      items: [{ productId: 'p1', name: 'Bearing', price: 25000, qty: 2, subtotal: 50000 }],
    });

    expect(mockDbChain.values).toHaveBeenCalledWith(expect.objectContaining({
      servicePrice: 50000,
      subtotal: 100000,
      total: 100000,
      status: 'pending',
    }));
    expect(created.invoiceNumber).toBe('SRV-20261127-003');
  });

  it('buildWhatsAppInvoiceUrl includes customer phone, invoice url, and total', () => {
    const url = service.buildWhatsAppInvoiceUrl(
      {
        id: 'svc-1',
        invoiceNumber: 'SRV-20261127-001',
        customerName: 'Budi',
        customerPhone: '081234567890',
        customerAddress: 'Jl. Merdeka',
        serviceNotes: 'Bearing usang',
        servicePrice: 50000,
        items: [{ productId: 'p1', name: 'Bearing SKF', price: 30000, qty: 1, subtotal: 30000 }],
        subtotal: 80000,
        total: 80000,
        status: 'pending',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      'http://localhost:3000/SRV-20261127-001',
      'Toko Jaya',
    );

    expect(url).toContain('https://wa.me/6281234567890?text=');
    const decoded = decodeURIComponent(url.split('?text=')[1]);
    expect(decoded).toContain('SRV-20261127-001');
    expect(decoded).toContain('Bearing SKF');
    expect(decoded).toContain('http://localhost:3000/SRV-20261127-001');
  });

  it('update recalculates subtotal and total from servicePrice and items', async () => {
    mockDbChain.limit.mockResolvedValueOnce([{
      id: 'svc-1',
      invoiceNumber: 'SRV-20261127-001',
      status: 'pending',
    }]);
    mockDbChain.returning.mockResolvedValueOnce([{
      id: 'svc-1',
      servicePrice: 75000,
      subtotal: 125000,
      total: 125000,
      status: 'in_progress',
    }]);

    const updated = await service.update('svc-1', {
      customerName: 'Budi Updated',
      customerPhone: '08123456789',
      servicePrice: 75000,
      items: [{ productId: 'p1', name: 'Bearing', price: 25000, qty: 2, subtotal: 50000 }],
      status: 'in_progress',
    });

    expect(mockDbChain.set).toHaveBeenCalledWith(expect.objectContaining({
      customerName: 'Budi Updated',
      servicePrice: 75000,
      subtotal: 125000,
      total: 125000,
      status: 'in_progress',
    }));
    expect(updated?.total).toBe(125000);
  });
});

describe('AdminServicesController & ServiceInvoiceController', () => {
  let adminCtrl: any;
  let invoiceCtrl: any;
  let mockAuth: any, mockServiceOrder: any, mockProduct: any, mockSettings: any;

  function req(overrides = {}) {
    return {
      t: (k: string) => k,
      lang: 'id',
      currency: 'IDR',
      currencies: [],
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
    mockServiceOrder = {
      list: vi.fn(),
      getById: vi.fn(),
      getByInvoiceNumber: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      restoreItemStock: vi.fn(),
      updateStatus: vi.fn(),
      delete: vi.fn(),
      buildWhatsAppInvoiceUrl: vi.fn().mockReturnValue('https://wa.me/62812?text=hi'),
    };
    mockProduct = {
      list: vi.fn(),
      getById: vi.fn(),
      deductStock: vi.fn(),
    };
    mockSettings = {
      get: vi.fn().mockResolvedValue('Toko Jaya'),
      getMany: vi.fn().mockResolvedValue({ store_name: 'Toko Jaya', store_phone: '0812', whatsapp_number: '62812', pickup_store_address: '' }),
    };

    const { AdminServicesController } = await import('../../controllers/admin-services.controller');
    const { ServiceInvoiceController } = await import('../../controllers/service-invoice.controller');
    adminCtrl = new AdminServicesController(mockAuth, mockServiceOrder, mockProduct, mockSettings);
    invoiceCtrl = new ServiceInvoiceController(mockAuth, mockServiceOrder, mockSettings);
  });

  it('redirects unauthenticated user to /auth/login on /admin/services', async () => {
    mockAuth.verifyToken.mockReturnValue(null);
    const r = res();
    await adminCtrl.serviceList(req(), r);
    expect(r.redirect).toHaveBeenCalledWith('/auth/login', 302);
  });

  it('redirects customer role to /dashboard on /admin/services', async () => {
    mockAuth.verifyToken.mockReturnValue({ sub: 'u2', role: 'customer' });
    const r = res();
    await adminCtrl.serviceList(req(), r);
    expect(r.redirect).toHaveBeenCalledWith('/dashboard', 302);
  });

  it('createService validates DB product prices, deducts stock, and redirects to invoice with sendWa=1', async () => {
    mockProduct.getById.mockResolvedValue({ id: 'p1', name: 'Bearing', price: 25000 });
    mockServiceOrder.create.mockResolvedValue({ id: 's1', invoiceNumber: 'SRV-20261127-001' });

    const r = res();
    await adminCtrl.createService(
      req({
        body: {
          customerName: 'Budi',
          customerPhone: '08123456789',
          customerAddress: 'Jl. A',
          serviceNotes: 'Bearing aus',
          servicePrice: '50000',
          itemsJson: JSON.stringify([{ productId: 'p1', qty: 2 }]),
        },
      }),
      r,
    );

    expect(mockProduct.deductStock).toHaveBeenCalledWith('p1', undefined, 2);
    expect(mockServiceOrder.create).toHaveBeenCalledWith(expect.objectContaining({
      customerName: 'Budi',
      servicePrice: 50000,
      items: [{ productId: 'p1', name: 'Bearing', price: 25000, qty: 2, subtotal: 50000 }],
    }));
    expect(r.redirect).toHaveBeenCalledWith('/SRV-20261127-001?sendWa=1', 302);
  });

  it('ServiceInvoiceController throws NotFoundException when invoice missing', async () => {
    mockServiceOrder.getByInvoiceNumber.mockResolvedValue(null);
    await expect(invoiceCtrl.invoicePage('UNKNOWN-INV', req(), res())).rejects.toThrow(NotFoundException);
  });

  it('ServiceInvoiceController renders service-invoice.ejs when invoice exists', async () => {
    mockServiceOrder.getByInvoiceNumber.mockResolvedValue({
      id: 's1',
      invoiceNumber: 'SRV-20261127-001',
      customerName: 'Budi',
      customerPhone: '08123456789',
      servicePrice: 50000,
      items: [],
      subtotal: 50000,
      total: 50000,
      status: 'pending',
    });

    const r = res();
    await invoiceCtrl.invoicePage('SRV-20261127-001', req({ query: { sendWa: '1' } }), r);
    expect(r.view).toHaveBeenCalledWith(
      'storefront/service-invoice.ejs',
      expect.objectContaining({
        autoOpenWa: true,
        isAdmin: true,
        invoiceUrl: 'http://localhost:3000/SRV-20261127-001',
      }),
    );
  });

  it('editServicePage renders service-form with existing service or returns 404', async () => {
    mockServiceOrder.getById.mockResolvedValueOnce(null);
    const r404 = res();
    await adminCtrl.editServicePage('missing', req(), r404);
    expect(r404.status).toHaveBeenCalledWith(404);

    const existing = { id: 's1', invoiceNumber: 'SRV-20261127-001', customerName: 'Budi' };
    mockServiceOrder.getById.mockResolvedValueOnce(existing);
    mockProduct.list.mockResolvedValueOnce({ products: [{ id: 'p1', name: 'Bearing' }] });
    const r200 = res();
    await adminCtrl.editServicePage('s1', req(), r200);
    expect(r200.view).toHaveBeenCalledWith(
      'admin/service-form.ejs',
      expect.objectContaining({ service: existing }),
    );
  });

  it('updateService reconciles stock diffs and redirects to /admin/services', async () => {
    mockServiceOrder.getById.mockResolvedValueOnce({
      id: 's1',
      invoiceNumber: 'SRV-20261127-001',
      status: 'pending',
      items: [
        { productId: 'p1', name: 'Bearing', price: 25000, qty: 2, subtotal: 50000 },
        { productId: 'p2', name: 'Oli', price: 15000, qty: 3, subtotal: 45000 },
      ],
    });
    mockProduct.getById
      .mockResolvedValueOnce({ id: 'p1', name: 'Bearing', price: 25000 })
      .mockResolvedValueOnce({ id: 'p2', name: 'Oli', price: 15000 });

    const r = res();
    await adminCtrl.updateService(
      's1',
      req({
        body: {
          customerName: 'Budi Edit',
          customerPhone: '08123456789',
          servicePrice: '60000',
          status: 'in_progress',
          itemsJson: JSON.stringify([
            { productId: 'p1', qty: 4 }, // +2 -> deduct 2
            { productId: 'p2', qty: 1 }, // -2 -> restore 2
          ]),
        },
      }),
      r,
    );

    expect(mockProduct.deductStock).toHaveBeenCalledWith('p1', undefined, 2);
    expect(mockServiceOrder.restoreItemStock).toHaveBeenCalledWith('p2', 2);
    expect(mockServiceOrder.update).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        customerName: 'Budi Edit',
        servicePrice: 60000,
        status: 'in_progress',
      }),
    );
    expect(r.redirect).toHaveBeenCalledWith('/admin/services?tab=outlet', 302);
  });

  it('ServiceInvoiceController sets invoiceReady=false for pending booking and invoiceReady=true when completed', async () => {
    mockAuth.verifyToken.mockReturnValue(null);
    mockServiceOrder.getByInvoiceNumber.mockResolvedValueOnce({
      id: 'b1',
      invoiceNumber: 'SRV-20261201-001',
      serviceType: 'booking',
      status: 'pending',
      customerName: 'User A',
      customerPhone: '08123',
      items: [],
    });
    const rPending = res();
    await invoiceCtrl.invoicePage('SRV-20261201-001', req(), rPending);
    expect(rPending.view).toHaveBeenCalledWith(
      'storefront/service-invoice.ejs',
      expect.objectContaining({ invoiceReady: false, isAdmin: false }),
    );

    mockServiceOrder.getByInvoiceNumber.mockResolvedValueOnce({
      id: 'b1',
      invoiceNumber: 'SRV-20261201-001',
      serviceType: 'booking',
      status: 'completed',
      customerName: 'User A',
      customerPhone: '08123',
      items: [],
    });
    const rDone = res();
    await invoiceCtrl.invoicePage('SRV-20261201-001', req(), rDone);
    expect(rDone.view).toHaveBeenCalledWith(
      'storefront/service-invoice.ejs',
      expect.objectContaining({ invoiceReady: true }),
    );
  });

  it('serviceList filters by tab=booking and passes tabCounts', async () => {
    mockServiceOrder.list.mockResolvedValueOnce({ services: [], page: 1, pages: 1, total: 0 });
    mockServiceOrder.countByType = vi.fn().mockResolvedValueOnce({ outlet: 3, booking: 2 });

    const r = res();
    await adminCtrl.serviceList(req({ query: { tab: 'booking' } }), r);
    expect(mockServiceOrder.list).toHaveBeenCalledWith(expect.objectContaining({ serviceType: 'booking' }));
    expect(r.view).toHaveBeenCalledWith(
      'admin/services.ejs',
      expect.objectContaining({ activeTab: 'booking', tabCounts: { outlet: 3, booking: 2 } }),
    );
  });

  it('updateService rejects status=completed when servicePrice=0 and no items', async () => {
    mockServiceOrder.getById.mockResolvedValueOnce({
      id: 's1',
      invoiceNumber: 'SRV-20261201-002',
      serviceType: 'booking',
      status: 'pending',
      items: [],
    });

    const r = res();
    await adminCtrl.updateService(
      's1',
      req({
        body: {
          customerName: 'User A',
          customerPhone: '08123456789',
          servicePrice: '0',
          status: 'completed',
          serviceType: 'booking',
          itemsJson: '[]',
        },
      }),
      r,
    );

    expect(mockServiceOrder.update).not.toHaveBeenCalled();
    expect(r.redirect).toHaveBeenCalledWith('/admin/services/s1/edit?error=price_required', 302);
  });

  it('createService rejects past scheduledDate/scheduledTime (past_time) and outside operating hours (outside_hours)', async () => {
    const rPast = res();
    await adminCtrl.createService(
      req({
        body: {
          customerName: 'User Past',
          customerPhone: '08123456789',
          serviceType: 'booking',
          scheduledDate: '2020-01-01',
          scheduledTime: '10:00',
        },
      }),
      rPast,
    );
    expect(mockServiceOrder.create).not.toHaveBeenCalled();
    expect(rPast.redirect).toHaveBeenCalledWith('/admin/services/new?error=past_time&type=booking', 302);

    const rOutside = res();
    await adminCtrl.createService(
      req({
        body: {
          customerName: 'User Late',
          customerPhone: '08123456789',
          serviceType: 'booking',
          scheduledDate: '2099-01-01',
          scheduledTime: '18:00',
        },
      }),
      rOutside,
    );
    expect(mockServiceOrder.create).not.toHaveBeenCalled();
    expect(rOutside.redirect).toHaveBeenCalledWith('/admin/services/new?error=outside_hours&type=booking', 302);
  });

  it('updateService allows unchanged past schedule when updating price, but rejects changing schedule to past time', async () => {
    mockServiceOrder.getById.mockResolvedValue({
      id: 's1',
      invoiceNumber: 'SRV-20261201-003',
      serviceType: 'booking',
      status: 'pending',
      scheduledDate: '2020-01-01',
      scheduledTime: '10:00',
      items: [],
    });
    mockServiceOrder.update.mockResolvedValue({
      id: 's1',
      invoiceNumber: 'SRV-20261201-003',
      serviceType: 'booking',
      status: 'completed',
    });

    const rSame = res();
    await adminCtrl.updateService(
      's1',
      req({
        body: {
          customerName: 'User A',
          customerPhone: '08123456789',
          scheduledDate: '2020-01-01',
          scheduledTime: '10:00',
          servicePrice: '50000',
          status: 'completed',
          serviceType: 'booking',
          itemsJson: '[]',
        },
      }),
      rSame,
    );
    expect(mockServiceOrder.update).toHaveBeenCalled();

    mockServiceOrder.update.mockClear();
    const rChanged = res();
    await adminCtrl.updateService(
      's1',
      req({
        body: {
          customerName: 'User A',
          customerPhone: '08123456789',
          scheduledDate: '2020-01-02',
          scheduledTime: '10:00',
          servicePrice: '50000',
          status: 'pending',
          serviceType: 'booking',
          itemsJson: '[]',
        },
      }),
      rChanged,
    );
    expect(mockServiceOrder.update).not.toHaveBeenCalled();
    expect(rChanged.redirect).toHaveBeenCalledWith('/admin/services/s1/edit?error=past_time', 302);
  });

  it('saveAvailability and deleteAvailability persist blocked ranges and slots in settings', async () => {
    mockSettings.get = vi.fn().mockResolvedValue('{}');
    mockSettings.getMany = vi.fn().mockResolvedValue({ store_open_time: '08:00', store_close_time: '16:00' });
    mockSettings.set = vi.fn().mockResolvedValue(undefined);

    const rSave = res();
    await adminCtrl.saveAvailability(
      req({
        body: {
          date: '2026-12-02',
          slotsJson: '[]',
          rangesJson: JSON.stringify([
            { start: '08:00', end: '12:00' },
            { start: '13:00', end: '14:00' },
          ]),
          note: 'Teknisi luar kota',
        },
      }),
      rSave,
    );

    expect(mockSettings.set).toHaveBeenCalledWith(
      'service_blocked_schedule_json',
      expect.stringContaining('"2026-12-02"'),
    );
    expect(rSave.redirect).toHaveBeenCalledWith('/admin/services/availability?date=2026-12-02&saved=1', 302);

    mockSettings.get = vi.fn().mockResolvedValue(
      JSON.stringify({ '2026-12-02': { slots: [], ranges: [{ start: '08:00', end: '12:00' }] } }),
    );
    mockSettings.set.mockClear();
    const rDel = res();
    await adminCtrl.deleteAvailability(req({ body: { date: '2026-12-02' } }), rDel);
    expect(mockSettings.set).toHaveBeenCalledWith('service_blocked_schedule_json', '{}');
    expect(rDel.redirect).toHaveBeenCalledWith('/admin/services/availability?saved=1', 302);
  });
});
