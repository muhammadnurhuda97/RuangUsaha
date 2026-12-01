import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { InvoicePdfService } from '../../services/invoice-pdf.service';
import { InvoiceController } from '../../controllers/invoice.controller';

describe('InvoicePdfService', () => {
  let service: InvoicePdfService;

  beforeEach(() => {
    service = new InvoicePdfService();
  });

  it('sanitizes slashes and unsafe filename characters', () => {
    expect(service.sanitizeFilename('INV/20261129/001')).toBe('INV-20261129-001');
    expect(service.sanitizeFilename('  SVC#001 / test  ')).toBe('SVC-001-test');
    expect(service.sanitizeFilename('')).toBe('invoice');
  });

  it('generates a valid PDF buffer for an order invoice', async () => {
    const order = {
      id: 'ord-1',
      orderNumber: 'INV/20261129/001',
      status: 'paid',
      paymentMethod: 'manual_transfer',
      courier: 'pickup',
      courierService: 'Ambil di Toko / Outlet',
      subtotal: 150000,
      taxTotal: 16500,
      shippingCost: 0,
      total: 166500,
      createdAt: '2026-11-29T10:00:00Z',
      shippingAddress: {
        recipientName: 'Budi Santoso',
        phone: '081234567890',
        address: 'Jl. Merdeka No. 10',
        city: 'Lumajang',
        province: 'Jawa Timur',
        postalCode: '67311',
      },
      items: [
        { name: 'Dinamo Mesin Jahit', variant: '250W', qty: 1, price: 150000, subtotal: 150000 },
      ],
    };

    const buffer = await service.generateOrderInvoicePdf(order, {
      name: 'Toko Mesin Jahit Assegaf',
      phone: '08123456789',
      address: 'Jl. PB Sudirman No. 1',
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('generates a valid PDF buffer for a settled DP order invoice (LUNAS)', async () => {
    const order = {
      id: 'ord-dp-settled',
      orderNumber: 'INV/20261130/100',
      status: 'completed',
      paymentMethod: 'whatsapp',
      courier: 'store_courier',
      courierService: 'Kurir Toko',
      subtotal: 3150000,
      taxTotal: 0,
      shippingCost: 20000,
      discountAmount: 0,
      total: 3170000,
      isDp: true,
      dpAmount: 500000,
      dpSettled: true,
      remainingAmount: 0,
      createdAt: '2026-11-30T04:00:00Z',
      shippingAddress: {
        recipientName: 'Santoso',
        phone: '081234567890',
      },
      items: [
        { name: 'Mesin Jahit Portable', qty: 1, price: 3150000, subtotal: 3150000 },
      ],
    };

    const buffer = await service.generateOrderInvoicePdf(order, {
      name: 'Asuratech',
      phone: '08123456789',
      address: 'Jl. PB Sudirman No. 1',
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('generates a valid PDF buffer for an order invoice with Flash Sale discounts', async () => {
    const order = {
      id: 'ord-fs-1',
      orderNumber: 'INV/20261130/002',
      status: 'paid',
      paymentMethod: 'whatsapp',
      courier: 'pickup',
      courierService: 'Ambil di Toko / Outlet',
      subtotal: 120000,
      taxTotal: 0,
      shippingCost: 0,
      total: 120000,
      createdAt: '2026-11-30T02:00:00Z',
      shippingAddress: {
        recipientName: 'Dewi',
        phone: '081234567890',
      },
      items: [
        {
          name: 'Mesin Obras Portable',
          variant: 'Putih',
          qty: 1,
          price: 120000,
          originalPrice: 150000,
          discountAmount: 30000,
          isFlashSale: true,
          flashSaleEvent: 'Promo Akhir Bulan',
          discountPercent: 20,
        },
      ],
    };

    const buffer = await service.generateOrderInvoicePdf(order, {
      name: 'Toko Mesin Jahit Assegaf',
      phone: '08123456789',
      address: 'Jl. PB Sudirman No. 1',
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('generates a valid PDF buffer for a settled DP order invoice (LUNAS)', async () => {
    const order = {
      id: 'ord-dp-settled',
      orderNumber: 'INV/20261130/100',
      status: 'completed',
      paymentMethod: 'whatsapp',
      courier: 'store_courier',
      courierService: 'Kurir Toko',
      subtotal: 3150000,
      taxTotal: 0,
      shippingCost: 20000,
      discountAmount: 0,
      total: 3170000,
      isDp: true,
      dpAmount: 500000,
      dpSettled: true,
      remainingAmount: 0,
      createdAt: '2026-11-30T04:00:00Z',
      shippingAddress: {
        recipientName: 'Santoso',
        phone: '081234567890',
      },
      items: [
        { name: 'Mesin Jahit Portable', qty: 1, price: 3150000, subtotal: 3150000 },
      ],
    };

    const buffer = await service.generateOrderInvoicePdf(order, {
      name: 'Asuratech',
      phone: '08123456789',
      address: 'Jl. PB Sudirman No. 1',
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('generates a valid PDF buffer for a DP order invoice with dpAmount and remainingAmount', async () => {
    const order = {
      id: 'ord-dp-1',
      orderNumber: 'INV/20261130/099',
      status: 'pending',
      paymentMethod: 'manual_transfer',
      courier: 'pickup',
      courierService: 'Ambil di Toko / Outlet',
      subtotal: 200000,
      taxTotal: 0,
      shippingCost: 0,
      discountAmount: 0,
      total: 200000,
      isDp: true,
      dpAmount: 50000,
      remainingAmount: 150000,
      createdAt: '2026-11-30T03:00:00Z',
      shippingAddress: {
        recipientName: 'Rina',
        phone: '081234567890',
      },
      items: [
        { name: 'Mesin Jahit', qty: 1, price: 200000, subtotal: 200000 },
      ],
    };

    const buffer = await service.generateOrderInvoicePdf(order, {
      name: 'Toko Mesin Jahit Assegaf',
      phone: '08123456789',
      address: 'Jl. PB Sudirman No. 1',
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('generates a valid PDF buffer for a settled DP order invoice (LUNAS)', async () => {
    const order = {
      id: 'ord-dp-settled',
      orderNumber: 'INV/20261130/100',
      status: 'completed',
      paymentMethod: 'whatsapp',
      courier: 'store_courier',
      courierService: 'Kurir Toko',
      subtotal: 3150000,
      taxTotal: 0,
      shippingCost: 20000,
      discountAmount: 0,
      total: 3170000,
      isDp: true,
      dpAmount: 500000,
      dpSettled: true,
      remainingAmount: 0,
      createdAt: '2026-11-30T04:00:00Z',
      shippingAddress: {
        recipientName: 'Santoso',
        phone: '081234567890',
      },
      items: [
        { name: 'Mesin Jahit Portable', qty: 1, price: 3150000, subtotal: 3150000 },
      ],
    };

    const buffer = await service.generateOrderInvoicePdf(order, {
      name: 'Asuratech',
      phone: '08123456789',
      address: 'Jl. PB Sudirman No. 1',
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('generates a valid PDF buffer for a service invoice', async () => {
    const svc = {
      id: 'svc-1',
      invoiceNumber: 'SVC-20261129-001',
      status: 'completed',
      customerName: 'Siti Aminah',
      customerPhone: '085612345678',
      customerAddress: 'Jl. Diponegoro No. 5',
      serviceNotes: 'Ganti jarum & servis dinamo macet',
      servicePrice: 75000,
      subtotal: 125000,
      total: 125000,
      createdAt: '2026-11-29T11:30:00Z',
      items: [
        { name: 'Jarum Organ No. 14', qty: 2, price: 25000, subtotal: 50000 },
      ],
    };

    const buffer = await service.generateServiceInvoicePdf(svc, {
      name: 'Toko Mesin Jahit Assegaf',
      phone: '08123456789',
      address: 'Jl. PB Sudirman No. 1',
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('generates a valid PDF buffer for a service invoice with DP', async () => {
    const svc = {
      id: 'svc-dp-1',
      invoiceNumber: 'SRV-20261130-099',
      status: 'pending',
      customerName: 'Budi',
      customerPhone: '081234567890',
      servicePrice: 100000,
      subtotal: 150000,
      dpAmount: 50000,
      remainingAmount: 100000,
      total: 150000,
      createdAt: '2026-11-30T04:00:00Z',
      items: [{ name: 'Belt', qty: 1, price: 50000, subtotal: 50000 }],
    };

    const buffer = await service.generateServiceInvoicePdf(svc, {
      name: 'Toko Mesin Jahit Assegaf',
      phone: '08123456789',
      address: 'Jl. PB Sudirman No. 1',
    });

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });
});

describe('InvoiceController', () => {
  let controller: InvoiceController;
  let mockOrderService: any;
  let mockServiceOrderService: any;
  let mockSettingsService: any;
  let pdfService: InvoicePdfService;

  function mockRes() {
    return {
      header: vi.fn(),
      send: vi.fn(),
    } as any;
  }

  beforeEach(() => {
    mockOrderService = { getById: vi.fn() };
    mockServiceOrderService = { getByInvoiceNumber: vi.fn() };
    mockSettingsService = {
      getMany: vi.fn().mockResolvedValue({
        store_name: 'Toko Test',
        store_phone: '081111111',
        store_address: 'Jl. Test 123',
      }),
    };
    pdfService = new InvoicePdfService();
    controller = new InvoiceController(
      mockOrderService,
      mockServiceOrderService,
      mockSettingsService,
      pdfService,
    );
  });

  it('throws NotFoundException when order is missing', async () => {
    mockOrderService.getById.mockResolvedValue(null);
    await expect(controller.orderInvoicePdf('missing', mockRes())).rejects.toThrow(NotFoundException);
  });

  it('streams PDF attachment for orderInvoicePdf', async () => {
    mockOrderService.getById.mockResolvedValue({
      id: 'ord-99',
      orderNumber: 'INV/20261129/099',
      status: 'paid',
      paymentMethod: 'whatsapp',
      subtotal: 50000,
      taxTotal: 0,
      shippingCost: 0,
      total: 50000,
      items: [{ name: 'Minyak Mesin', qty: 1, price: 50000 }],
      shippingAddress: { recipientName: 'Andi' },
      createdAt: '2026-11-29T12:00:00Z',
    });

    const res = mockRes();
    await controller.orderInvoicePdf('ord-99', res);

    expect(res.header).toHaveBeenCalledWith('Content-Type', 'application/pdf');
    expect(res.header).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="Invoice-INV-20261129-099.pdf"',
    );
    const sent = res.send.mock.calls[0][0];
    expect(Buffer.isBuffer(sent)).toBe(true);
    expect(sent.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('throws NotFoundException when service invoice is missing', async () => {
    mockServiceOrderService.getByInvoiceNumber.mockResolvedValue(null);
    await expect(controller.serviceInvoicePdf('SVC-MISSING', mockRes())).rejects.toThrow(NotFoundException);
  });

  it('streams PDF attachment for serviceInvoicePdf', async () => {
    mockServiceOrderService.getByInvoiceNumber.mockResolvedValue({
      id: 'svc-99',
      invoiceNumber: 'SVC-20261129-099',
      status: 'paid',
      customerName: 'Rina',
      customerPhone: '081222333',
      servicePrice: 60000,
      subtotal: 60000,
      total: 60000,
      items: [],
      createdAt: '2026-11-29T12:00:00Z',
    });

    const res = mockRes();
    await controller.serviceInvoicePdf('SVC-20261129-099', res);

    expect(res.header).toHaveBeenCalledWith('Content-Type', 'application/pdf');
    expect(res.header).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="Invoice-Service-SVC-20261129-099.pdf"',
    );
    const sent = res.send.mock.calls[0][0];
    expect(Buffer.isBuffer(sent)).toBe(true);
    expect(sent.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('rejects updateOrderDiscount and updateServiceDiscount when user is not seller', async () => {
    const mockAuth = { verifyToken: vi.fn().mockReturnValue({ sub: 'u2', role: 'customer' }) } as any;
    const ctrl = new InvoiceController(
      mockOrderService,
      mockServiceOrderService,
      mockSettingsService,
      pdfService,
      mockAuth,
    );
    const res1 = { status: vi.fn().mockReturnThis(), send: vi.fn() } as any;
    await ctrl.updateOrderDiscount('ord-1', { cookies: { token: 't' }, body: { discountAmount: 5000 } } as any, res1);
    expect(res1.status).toHaveBeenCalledWith(403);

    const res2 = { status: vi.fn().mockReturnThis(), send: vi.fn() } as any;
    await ctrl.updateServiceDiscount('svc-1', { cookies: { token: 't' }, body: { discountAmount: 5000 } } as any, res2);
    expect(res2.status).toHaveBeenCalledWith(403);
  });

  it('allows seller to updateOrderDiscount and updateServiceDiscount', async () => {
    const mockAuth = { verifyToken: vi.fn().mockReturnValue({ sub: 'u1', role: 'seller' }) } as any;
    mockOrderService.applyAdminDiscount = vi.fn().mockResolvedValue({ id: 'ord-1', discountAmount: 10000, total: 90000 });
    mockServiceOrderService.applyAdminDiscount = vi.fn().mockResolvedValue({ id: 'svc-1', discountAmount: 5000, total: 55000 });

    const ctrl = new InvoiceController(
      mockOrderService,
      mockServiceOrderService,
      mockSettingsService,
      pdfService,
      mockAuth,
    );

    const res1 = { status: vi.fn().mockReturnThis(), send: vi.fn() } as any;
    await ctrl.updateOrderDiscount('ord-1', { cookies: { token: 't' }, body: { discountAmount: 10000 } } as any, res1);
    expect(mockOrderService.applyAdminDiscount).toHaveBeenCalledWith('ord-1', 10000);
    expect(res1.send).toHaveBeenCalledWith({ ok: true, discountAmount: 10000, total: 90000 });

    const res2 = { status: vi.fn().mockReturnThis(), send: vi.fn() } as any;
    await ctrl.updateServiceDiscount('svc-1', { cookies: { token: 't' }, body: { discountAmount: 5000 } } as any, res2);
    expect(mockServiceOrderService.applyAdminDiscount).toHaveBeenCalledWith('svc-1', 5000);
    expect(res2.send).toHaveBeenCalledWith({ ok: true, discountAmount: 5000, total: 55000 });
  });

  it('renders public order-invoice.ejs page for orderInvoicePage', async () => {
    const order = {
      id: 'ord-pub-1',
      orderNumber: 'INV/20261130/777',
      total: 150000,
      items: [],
    };
    mockOrderService.getById.mockResolvedValue(order);
    const res = { view: vi.fn() } as any;
    await controller.orderInvoicePage('ord-pub-1', res);
    expect(res.view).toHaveBeenCalledWith(
      'storefront/order-invoice.ejs',
      expect.objectContaining({
        pageTitle: 'Invoice #INV/20261130/777',
        order,
      }),
    );
  });
});
