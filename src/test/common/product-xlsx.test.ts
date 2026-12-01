import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { buildProductTemplateWorkbook, parseProductXlsxBuffer } from '../../common/product-xlsx.helper';

describe('product-xlsx.helper', () => {
  it('buildProductTemplateWorkbook generates a valid XLSX that round-trips via parseProductXlsxBuffer', async () => {
    const buffer = await buildProductTemplateWorkbook();
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(1000);

    const parsed = await parseProductXlsxBuffer(buffer);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows.length).toBe(2);
    expect(parsed.rows[0]).toEqual(expect.objectContaining({
      name: 'Keyboard Ringkas 65%',
      sku: 'ELK-001',
      category: 'Elektronik',
      rack: 'Rak A-01',
      price: 890000,
      wholesalePrice: 790000,
      wholesaleMinQty: 5,
      weight: 750,
      stock: 15,
      minOrder: 1,
      isActive: true,
    }));
  });

  it('parseProductXlsxBuffer reports invalid rows and skips empty rows', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Produk');
    ws.addRow(['Nama Produk*', 'Harga (IDR)*', 'Stok', 'Status Aktif (1/0)']);
    ws.addRow(['', 50000, 5, 1]); // missing name
    ws.addRow(['Produk Valid', 'Rp 125.000', 8, 0]);
    ws.addRow(['Harga Invalid', -100, 1, 1]);

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const parsed = await parseProductXlsxBuffer(buf);

    expect(parsed.rows.length).toBe(1);
    expect(parsed.rows[0]).toEqual(expect.objectContaining({
      name: 'Produk Valid',
      price: 125000,
      stock: 8,
      isActive: false,
    }));
    expect(parsed.errors.length).toBe(2);
  });
});
