import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CheckoutController } from '../../controllers/checkout.controller';

describe('CheckoutController — Product Custom Shipping', () => {
  let controller: CheckoutController;
  let mockAuth: any;
  let mockProduct: any;
  let mockSession: any;
  let mockSettings: any;
  let mockOrder: any;
  let mockEmail: any;
  let mockAddress: any;
  let mockXendit: any;

  function req(overrides = {}) {
    return { t: (k: string) => k, lang: 'en', currency: 'IDR', currencies: [], cookies: {}, query: {}, body: {}, ...overrides } as any;
  }
  function res() {
    return { view: vi.fn(), redirect: vi.fn(), status: vi.fn().mockReturnThis(), send: vi.fn() } as any;
  }

  beforeEach(() => {
    mockAuth = { verifyToken: vi.fn().mockReturnValue(null), getUserById: vi.fn() };
    mockProduct = { getById: vi.fn(), deductStock: vi.fn() };
    mockSession = { getCart: vi.fn(), clearCart: vi.fn() };
    mockSettings = {
      get: vi.fn(async (k: string) => {
        if (k === 'delivery_enabled') return 'true';
        if (k === 'manual_transfer_enabled') return 'true';
        if (k === 'shipping_mode') return 'custom';
        if (k === 'auto_expire_hours') return '24';
        return null;
      }),
      getTaxRates: vi.fn().mockResolvedValue([]),
      getBankAccounts: vi.fn().mockResolvedValue([{ id: 'b1', isActive: true, bankName: 'BCA', accountNumber: '123', accountHolder: 'Toko' }]),
      getActiveShippingMethods: vi.fn().mockResolvedValue([{ id: 's1', name: 'JNE', cost: 18000 }]),
      getCurrencies: vi.fn().mockResolvedValue([]),
    };
    mockOrder = { create: vi.fn().mockResolvedValue({ id: 'ord-1', orderNumber: 'INV/1', total: 0 }), updatePaymentInfo: vi.fn() };
    mockEmail = { sendOrderCreatedManual: vi.fn(), sendOrderCreatedXendit: vi.fn() };
    mockAddress = { create: vi.fn(), getById: vi.fn(), listByUser: vi.fn() };
    mockXendit = { createInvoice: vi.fn() };

    controller = new CheckoutController(
      mockAuth,
      mockProduct,
      mockSession,
      mockSettings,
      mockOrder,
      mockEmail,
      mockAddress,
      mockXendit,
    );
  });

  it('uses flat custom shipping price regardless of quantity (qty 3 still flat)', async () => {
    mockSession.getCart.mockResolvedValue({
      sessionId: 's1',
      cart: [{ productId: 'p1', name: 'Mesin Jahit', price: 100000, qty: 3, weight: 1000, stock: 10 }],
    });
    mockProduct.getById.mockResolvedValue({
      id: 'p1',
      name: 'Mesin Jahit',
      price: 100000,
      customShippingEnabled: true,
      customShippingPrice: 25000,
    });

    const r = res();
    await controller.checkoutSubmit(
      req({
        body: {
          fulfillmentMethod: 'delivery',
          paymentMethod: 'manual_transfer',
          shippingCost: '25000',
          courier: 'Kurir Toko',
          courierService: 'Tarif Custom Produk',
          name: 'Budi',
          phone: '08123456789',
          addressLine: 'Jl. Merdeka',
          city: 'Lumajang',
        },
      }),
      r,
    );

    expect(mockOrder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        subtotal: 300000,
        shippingCost: 25000,
        total: 325000,
        courier: 'Kurir Toko',
      }),
    );
  });

  it('uses the highest custom shipping price when multiple enabled products are in cart', async () => {
    mockSession.getCart.mockResolvedValue({
      sessionId: 's1',
      cart: [
        { productId: 'p1', name: 'Produk A', price: 100000, qty: 1, weight: 500, stock: 10 },
        { productId: 'p2', name: 'Produk B', price: 200000, qty: 1, weight: 500, stock: 10 },
      ],
    });
    mockProduct.getById.mockImplementation(async (id: string) => {
      if (id === 'p1') return { id: 'p1', name: 'Produk A', price: 100000, customShippingEnabled: true, customShippingPrice: 25000 };
      return { id: 'p2', name: 'Produk B', price: 200000, customShippingEnabled: true, customShippingPrice: 40000 };
    });

    const r = res();
    await controller.checkoutSubmit(
      req({
        body: {
          fulfillmentMethod: 'delivery',
          paymentMethod: 'manual_transfer',
          shippingCost: '40000',
          courier: 'Kurir Toko',
          name: 'Siti',
          phone: '08123456789',
          addressLine: 'Jl. Sudirman',
          city: 'Lumajang',
        },
      }),
      r,
    );

    expect(mockOrder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        subtotal: 300000,
        shippingCost: 40000,
        total: 340000,
        courier: 'Kurir Toko',
      }),
    );
  });

  it('disables RajaOngkir & global shipping methods on GET /checkout when product custom shipping is active', async () => {
    mockSettings.get.mockImplementation(async (k: string) => {
      if (k === 'delivery_enabled') return 'true';
      if (k === 'manual_transfer_enabled') return 'true';
      if (k === 'shipping_mode') return 'both';
      if (k === 'rajaongkir_enabled') return 'true';
      if (k === 'rajaongkir_api_key') return 'rk-test';
      if (k === 'origin_city') return '255';
      if (k === 'local_delivery_enabled') return 'true';
      if (k === 'local_delivery_name') return 'Kurir Toko';
      return null;
    });
    mockSession.getCart.mockResolvedValue({
      sessionId: 's1',
      cart: [{ productId: 'p1', name: 'Mesin Jahit', price: 100000, qty: 1, weight: 1000, stock: 10 }],
    });
    mockProduct.getById.mockResolvedValue({
      id: 'p1',
      name: 'Mesin Jahit',
      price: 100000,
      customShippingEnabled: true,
      customShippingPrice: 25000,
    });

    const r = res();
    await controller.checkoutPage(req(), r);

    expect(r.view).toHaveBeenCalledWith(
      'storefront/checkout.ejs',
      expect.objectContaining({
        rajaOngkirActive: false,
        customShippingMethods: [],
        shippingMode: 'local_only',
        shipping: 25000,
        total: 125000,
      }),
    );
  });

  it('rejects non-local expedition courier on POST /checkout/submit when product custom shipping is active', async () => {
    mockSession.getCart.mockResolvedValue({
      sessionId: 's1',
      cart: [{ productId: 'p1', name: 'Mesin Jahit', price: 100000, qty: 1, weight: 1000, stock: 10 }],
    });
    mockProduct.getById.mockResolvedValue({
      id: 'p1',
      name: 'Mesin Jahit',
      price: 100000,
      customShippingEnabled: true,
      customShippingPrice: 25000,
    });

    const r = res();
    await controller.checkoutSubmit(
      req({
        body: {
          fulfillmentMethod: 'delivery',
          paymentMethod: 'manual_transfer',
          shippingCost: '18000',
          courier: 'JNE',
          courierService: 'REG',
          name: 'Budi',
          phone: '08123456789',
          addressLine: 'Jl. Merdeka',
          city: 'Lumajang',
        },
      }),
      r,
    );

    expect(mockOrder.create).not.toHaveBeenCalled();
    expect(r.redirect).toHaveBeenCalledWith(
      expect.stringContaining('/checkout?error='),
      302,
    );
  });

  it('keeps shippingCost = 0 when fulfillmentMethod is pickup', async () => {
    mockSession.getCart.mockResolvedValue({
      sessionId: 's1',
      cart: [{ productId: 'p1', name: 'Mesin Jahit', price: 100000, qty: 1, weight: 1000, stock: 10 }],
    });
    mockProduct.getById.mockResolvedValue({
      id: 'p1',
      name: 'Mesin Jahit',
      price: 100000,
      customShippingEnabled: true,
      customShippingPrice: 25000,
    });

    const r = res();
    await controller.checkoutSubmit(
      req({
        body: {
          fulfillmentMethod: 'pickup',
          paymentMethod: 'manual_transfer',
          name: 'Andi',
          phone: '08123456789',
        },
      }),
      r,
    );

    expect(mockOrder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        subtotal: 100000,
        shippingCost: 0,
        total: 100000,
        courier: 'pickup',
      }),
    );
  });
});
