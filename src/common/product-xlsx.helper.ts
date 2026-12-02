import * as ExcelJS from 'exceljs';

function createWorkbook(): ExcelJS.Workbook {
  const Ctor = (ExcelJS as any).Workbook || (ExcelJS as any).default?.Workbook;
  return new Ctor();
}

export type ProductCondition = 'new' | 'used_like_new' | 'used_good' | 'used_fair';

export function normalizeProductCondition(raw: unknown): ProductCondition | null {
  const val = String(raw ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!val || val === 'none' || val === 'tidak ada' || val === 'kosong') return null;
  if (val === 'new' || val === 'baru') return 'new';
  if (val === 'used like new' || val === 'bekas seperti baru' || val === 'seperti baru' || val === 'like new') {
    return 'used_like_new';
  }
  if (val === 'used good' || val === 'bekas baik' || val === 'used' || val === 'bekas') {
    return 'used_good';
  }
  if (val === 'used fair' || val === 'bekas cukup baik' || val === 'cukup baik') {
    return 'used_fair';
  }
  return null;
}

export interface ParsedProductRow {
  name: string;
  sku: string | null;
  category: string | null;
  condition: ProductCondition | null;
  rack: string | null;
  price: number;
  wholesalePrice: number | null;
  wholesaleMinQty: number | null;
  weight: number;
  stock: number;
  minOrder: number;
  isActive: boolean;
  description: string | null;
}

/** Build downloadable XLSX template for bulk product import */
export async function buildProductTemplateWorkbook(): Promise<Buffer> {
  const workbook = createWorkbook();
  workbook.creator = 'RuangUsaha';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Produk', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: 'Nama Produk*', key: 'name', width: 32 },
    { header: 'Kode Barang / SKU', key: 'sku', width: 18 },
    { header: 'Kategori', key: 'category', width: 20 },
    { header: 'Kondisi', key: 'condition', width: 22 },
    { header: 'Rak / Lokasi', key: 'rack', width: 16 },
    { header: 'Harga (IDR)*', key: 'price', width: 16 },
    { header: 'Harga Grosir (IDR)', key: 'wholesalePrice', width: 20 },
    { header: 'Min. Beli Grosir', key: 'wholesaleMinQty', width: 18 },
    { header: 'Berat (gram)', key: 'weight', width: 15 },
    { header: 'Stok', key: 'stock', width: 12 },
    { header: 'Min Order', key: 'minOrder', width: 12 },
    { header: 'Status Aktif (1/0)', key: 'isActive', width: 18 },
    { header: 'Deskripsi', key: 'description', width: 42 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FF1C241E' }, size: 11 };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFEFF4EC' },
  };
  headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
  headerRow.height = 24;

  sheet.addRow({
    name: 'Keyboard Ringkas 65%',
    sku: 'ELK-001',
    category: 'Elektronik',
    condition: 'Baru',
    rack: 'Rak A-01',
    price: 890000,
    wholesalePrice: 790000,
    wholesaleMinQty: 5,
    weight: 750,
    stock: 15,
    minOrder: 1,
    isActive: 1,
    description: 'Keyboard mekanikal ringkas untuk kerja harian.',
  });

  sheet.addRow({
    name: 'Kabel USB-C Braided 1.5m',
    sku: 'AKS-012',
    category: 'Aksesoris',
    condition: 'Bekas Seperti Baru',
    rack: 'Rak B-04',
    price: 95000,
    wholesalePrice: 75000,
    wholesaleMinQty: 10,
    weight: 120,
    stock: 40,
    minOrder: 1,
    isActive: 1,
    description: 'Kabel pengisian cepat dengan balutan nilon kuat.',
  });

  const guide = workbook.addWorksheet('Petunjuk');
  guide.columns = [
    { header: 'Kolom', key: 'col', width: 24 },
    { header: 'Keterangan', key: 'note', width: 64 },
  ];
  guide.getRow(1).font = { bold: true };
  guide.addRow({ col: 'Nama Produk*', note: 'Wajib diisi. Nama produk yang tampil di toko.' });
  guide.addRow({ col: 'Kode Barang / SKU', note: 'Opsional. Kode internal barang/SKU.' });
  guide.addRow({ col: 'Kategori', note: 'Opsional. Kategori baru otomatis ditambahkan ke daftar kategori admin.' });
  guide.addRow({ col: 'Kondisi', note: 'Opsional. Kosongkan jika tidak perlu, atau isi: Baru, Bekas Seperti Baru, Bekas Baik, atau Bekas Cukup Baik.' });
  guide.addRow({ col: 'Rak / Lokasi', note: 'Opsional. Lokasi penyimpanan di gudang/toko.' });
  guide.addRow({ col: 'Harga (IDR)*', note: 'Wajib diisi angka bulat tanpa titik/Rp (contoh: 150000).' });
  guide.addRow({ col: 'Harga Grosir (IDR)', note: 'Opsional. Harga khusus untuk akun Grosir (contoh: 125000).' });
  guide.addRow({ col: 'Min. Beli Grosir', note: 'Opsional. Jumlah minimal pembelian untuk mendapat harga grosir (contoh: 5).' });
  guide.addRow({ col: 'Berat (gram)', note: 'Opsional (default 0). Berat dalam gram untuk ongkos kirim.' });
  guide.addRow({ col: 'Stok', note: 'Opsional (default 0). Jumlah stok tersedia.' });
  guide.addRow({ col: 'Min Order', note: 'Opsional (default 1). Minimal pembelian per transaksi.' });
  guide.addRow({ col: 'Status Aktif (1/0)', note: 'Isi 1 untuk Aktif (tampil di toko) atau 0 untuk Arsip.' });
  guide.addRow({ col: 'Deskripsi', note: 'Opsional. Penjelasan singkat mengenai produk.' });

  const buf = await workbook.xlsx.writeBuffer();
  return Buffer.from(buf);
}

function cellToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if ('text' in val && typeof (val as any).text === 'string') return (val as any).text;
    if ('result' in val) return String((val as any).result ?? '');
    if ('richText' in val && Array.isArray((val as any).richText)) {
      return (val as any).richText.map((r: any) => r.text || '').join('');
    }
  }
  return String(val).trim();
}

function parseIntSafe(val: string, fallback: number | null): number | null {
  if (!val) return fallback;
  const cleaned = val.replace(/rp/gi, '').replace(/[^\d-]/g, '');
  if (!cleaned || cleaned === '-') return fallback;
  const parsed = parseInt(cleaned, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function normalizeHeader(raw: string): string {
  return raw.toLowerCase().replace(/\*/g, '').trim();
}

/** Parse uploaded XLSX buffer into validated product rows */
export async function parseProductXlsxBuffer(
  buffer: Buffer,
): Promise<{ rows: ParsedProductRow[]; errors: string[] }> {
  const workbook = createWorkbook();
  await workbook.xlsx.load(buffer as any);

  const sheet = workbook.getWorksheet('Produk') || workbook.worksheets[0];
  if (!sheet) {
    return { rows: [], errors: ['Sheet Produk tidak ditemukan dalam file XLSX.'] };
  }

  const colMap: Record<string, number> = {};
  const headerRow = sheet.getRow(1);
  headerRow.eachCell((cell, colNumber) => {
    const h = normalizeHeader(cellToString(cell.value));
    if (h.includes('nama produk') || h === 'name') colMap.name = colNumber;
    else if (h.includes('sku') || h.includes('kode barang')) colMap.sku = colNumber;
    else if (h.includes('kategori') || h === 'category') colMap.category = colNumber;
    else if (h.includes('kondisi') || h === 'condition') colMap.condition = colNumber;
    else if (h.includes('rak') || h === 'rack') colMap.rack = colNumber;
    else if (h.includes('harga grosir') || h === 'wholesale_price' || h === 'wholesaleprice') colMap.wholesalePrice = colNumber;
    else if ((h.includes('min') && h.includes('grosir')) || h === 'wholesale_min_qty' || h === 'wholesaleminqty') colMap.wholesaleMinQty = colNumber;
    else if (h.includes('harga') || h === 'price') colMap.price = colNumber;
    else if (h.includes('berat') || h === 'weight') colMap.weight = colNumber;
    else if (h.includes('stok') || h === 'stock') colMap.stock = colNumber;
    else if (h.includes('min order') || h === 'min_order' || h === 'minorder') colMap.minOrder = colNumber;
    else if (h.includes('status') || h.includes('aktif') || h === 'is_active') colMap.isActive = colNumber;
    else if (h.includes('deskripsi') || h === 'description') colMap.description = colNumber;
  });

  if (!colMap.name || !colMap.price) {
    return {
      rows: [],
      errors: ['Header kolom wajib "Nama Produk*" dan "Harga (IDR)*" tidak ditemukan. Gunakan template resmi.'],
    };
  }

  const rows: ParsedProductRow[] = [];
  const errors: string[] = [];
  const maxRows = Math.min(sheet.rowCount, 501);

  for (let r = 2; r <= maxRows; r++) {
    const row = sheet.getRow(r);
    const name = cellToString(row.getCell(colMap.name).value);
    const priceRaw = cellToString(row.getCell(colMap.price).value);
    const sku = colMap.sku ? cellToString(row.getCell(colMap.sku).value) : '';
    const category = colMap.category ? cellToString(row.getCell(colMap.category).value) : '';
    const conditionRaw = colMap.condition ? cellToString(row.getCell(colMap.condition).value) : '';
    const rack = colMap.rack ? cellToString(row.getCell(colMap.rack).value) : '';
    const wholesalePriceRaw = colMap.wholesalePrice ? cellToString(row.getCell(colMap.wholesalePrice).value) : '';
    const wholesaleMinQtyRaw = colMap.wholesaleMinQty ? cellToString(row.getCell(colMap.wholesaleMinQty).value) : '';
    const weightRaw = colMap.weight ? cellToString(row.getCell(colMap.weight).value) : '';
    const stockRaw = colMap.stock ? cellToString(row.getCell(colMap.stock).value) : '';
    const minOrderRaw = colMap.minOrder ? cellToString(row.getCell(colMap.minOrder).value) : '';
    const activeRaw = colMap.isActive ? cellToString(row.getCell(colMap.isActive).value).toLowerCase() : '';
    const description = colMap.description ? cellToString(row.getCell(colMap.description).value) : '';

    if (!name && !priceRaw && !sku && !category && !description) continue;

    if (!name) {
      errors.push(`Baris ${r}: Nama Produk wajib diisi.`);
      continue;
    }

    const price = parseIntSafe(priceRaw, null);
    if (price === null || price < 0) {
      errors.push(`Baris ${r} (${name}): Harga harus berupa angka >= 0.`);
      continue;
    }

    const parsedWholesalePrice = parseIntSafe(wholesalePriceRaw, null);
    const wholesalePrice = parsedWholesalePrice !== null && parsedWholesalePrice >= 0 ? parsedWholesalePrice : null;
    const parsedWholesaleMin = parseIntSafe(wholesaleMinQtyRaw, null);
    const wholesaleMinQty = parsedWholesaleMin !== null && parsedWholesaleMin >= 1 ? parsedWholesaleMin : null;
    const weight = Math.max(0, parseIntSafe(weightRaw, 0) ?? 0);
    const stock = Math.max(0, parseIntSafe(stockRaw, 0) ?? 0);
    const minOrder = Math.max(1, parseIntSafe(minOrderRaw, 1) ?? 1);
    const isActive = !['0', 'false', 'tidak', 'nonaktif', 'no'].includes(activeRaw);

    rows.push({
      name,
      sku: sku || null,
      category: category || null,
      condition: normalizeProductCondition(conditionRaw),
      rack: rack || null,
      price,
      wholesalePrice,
      wholesaleMinQty,
      weight,
      stock,
      minOrder,
      isActive,
      description: description || null,
    });
  }

  return { rows, errors };
}
