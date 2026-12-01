import { describe, it, expect } from 'vitest';
import { InvoicePdfService } from '../../services/invoice-pdf.service';

describe('InvoicePdfService', () => {
  const service = new InvoicePdfService();
  const storeInfo = {
    name: 'Asuratech',
    phone: '085608715949',
    address: 'Jl. Raya Merdeka No. 12, Lumajang',
  };

  it('generates a non-empty valid PDF buffer for an order invoice (with discount & DP)', async () => {
    const pdf = await service.generateOrderInvoicePdf(
      {
        id: 'order-1',
        orderNumber: 'INV/20261201/001',
        status: 'paid',
        paymentMethod: 'manual_transfer',
        courier: 'jne',
        courierService: 'REG',
        shippingCost: 20000,
        subtotal: 2850000,
        discountAmount: 50000,
        total: 2820000,
        isDp: true,
        dpAmount: 1000000,
        dpSettled: false,
        createdAt: new Date('2026-12-01T10:00:00Z'),
        shippingAddress: {
          recipientName: 'Siti Aminah',
          phone: '081234567890',
          address: 'Jl. Melati No. 5',
          city: 'Lumajang',
          province: 'Jawa Timur',
          postalCode: '67311',
          notes: 'Tolong packing kayu',
        },
        items: [
          {
            name: 'Mesin Jahit Portable Brother',
            qty: 1,
            price: 2850000,
            originalPrice: 3000000,
            isFlashSale: true,
            discountPercent: 5,
            subtotal: 2850000,
          },
        ],
      },
      storeInfo,
    );

    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(pdf.length).toBeGreaterThan(2500);
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('/Type /Page');
    expect(text).toContain('/Contents ');
  });

  it('generates a non-empty valid PDF buffer for a service invoice (with machine type, schedule, transport & spareparts)', async () => {
    const pdf = await service.generateServiceInvoicePdf(
      {
        id: 'srv-1',
        invoiceNumber: 'SRV-20261201-005',
        status: 'completed',
        serviceType: 'booking',
        customerName: 'Santoso',
        customerPhone: '+6282245342997',
        customerAddress: 'Jl. Diponegoro No. 4',
        machineType: 'Mesin Obras 4 Benang Jack',
        scheduledDate: '2026-12-02',
        scheduledTime: '13:00',
        serviceNotes: 'Putus benang dan ganti jarum',
        servicePrice: 120000,
        transportFee: 25000,
        subtotal: 170000,
        discountAmount: 10000,
        total: 160000,
        dpAmount: 50000,
        remainingAmount: 110000,
        createdAt: new Date('2026-12-01T11:00:00Z'),
        items: [
          { name: 'Jarum Mesin Jahit Industri DBx1', qty: 1, price: 25000, subtotal: 25000 },
        ],
      },
      storeInfo,
    );

    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(pdf.length).toBeGreaterThan(2500);
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('/Type /Page');
    expect(text).toContain('/Contents ');
  });
});
