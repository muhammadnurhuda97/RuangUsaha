import { Injectable } from '@nestjs/common';
import * as PDFDocumentModule from 'pdfkit';

const PDFDocument: typeof import('pdfkit') =
  (PDFDocumentModule as any).default || PDFDocumentModule;

export interface StoreReceiptInfo {
  name: string;
  phone: string;
  address: string;
  whatsappNumber?: string;
}

@Injectable()
export class InvoicePdfService {
  sanitizeFilename(raw: string): string {
    const cleaned = String(raw || 'invoice')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    return cleaned || 'invoice';
  }

  private formatRp(amount: number): string {
    return 'Rp ' + new Intl.NumberFormat('id-ID').format(Math.round(Number(amount) || 0));
  }

  private formatDate(val: unknown): string {
    if (!val) return '-';
    const d = new Date(val as any);
    if (isNaN(d.getTime())) return String(val);
    return d.toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    });
  }

  private formatScheduledDate(iso?: string | null): string {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '-';
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }

  private getOrderStatusLabel(status?: string): string {
    const map: Record<string, string> = {
      pending: 'Menunggu Pembayaran',
      waiting_confirmation: 'Menunggu Konfirmasi',
      paid: 'Lunas',
      processing: 'Diproses',
      shipped: 'Dikirim',
      completed: 'Selesai',
      cancelled: 'Dibatalkan',
      expired: 'Kedaluwarsa',
    };
    return map[status || 'pending'] || (status || 'Pending');
  }

  private getServiceStatusLabel(status?: string, serviceType?: string): string {
    const map: Record<string, string> = {
      pending: 'Menunggu',
      in_progress: serviceType === 'booking' ? 'Dalam Perjalanan' : 'Dalam Pengerjaan',
      completed: 'Selesai',
      paid: 'Lunas',
      cancelled: 'Dibatalkan',
    };
    return map[status || 'pending'] || (status || 'Menunggu');
  }

  private getStatusColors(status?: string): { bg: string; text: string } {
    if (status === 'paid' || status === 'completed') return { bg: '#dcfce7', text: '#15803d' };
    if (status === 'in_progress' || status === 'processing' || status === 'shipped' || status === 'waiting_confirmation') {
      return { bg: '#dbeafe', text: '#1d4ed8' };
    }
    if (status === 'cancelled' || status === 'expired') return { bg: '#fee2e2', text: '#b91c1c' };
    return { bg: '#fef3c7', text: '#b45309' };
  }

  private getPaymentLabel(method?: string): string {
    if (method === 'xendit') return 'Virtual Account / Xendit';
    if (method === 'whatsapp' || method === 'cash') return 'Tunai';
    if (method === 'manual_transfer') return 'Transfer Bank';
    return method || '-';
  }

  private startBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
  }

  private drawHeader(
    doc: PDFKit.PDFDocument,
    storeInfo: StoreReceiptInfo,
    title: string,
    numberText: string,
    status: string | undefined,
    statusLabel: string,
    dateText: string,
  ): number {
    const pageWidth = doc.page.width;
    const leftX = 40;
    const rightX = 330;
    const rightW = pageWidth - 40 - rightX;

    // Top accent bar
    doc.rect(0, 0, pageWidth, 8).fill('#0f172a');

    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(18).text(storeInfo.name || 'RuangUsaha', leftX, 34, { width: 270 });
    let leftY = doc.y + 4;
    doc.font('Helvetica').fontSize(9.5).fillColor('#475569');
    if (storeInfo.address) {
      doc.text(storeInfo.address, leftX, leftY, { width: 270 });
      leftY = doc.y + 2;
    }
    if (storeInfo.phone) {
      doc.text(`Telp/WA: ${storeInfo.phone}`, leftX, leftY, { width: 270 });
      leftY = doc.y + 2;
    }

    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#64748b').text(title, rightX, 34, { width: rightW, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(15).fillColor('#0f172a').text(`#${numberText}`, rightX, doc.y + 2, { width: rightW, align: 'right' });

    // Status pill badge
    const badgeY = doc.y + 5;
    const badgeColors = this.getStatusColors(status);
    doc.font('Helvetica-Bold').fontSize(8.5);
    const badgeTextW = doc.widthOfString(statusLabel);
    const badgeW = Math.min(rightW, badgeTextW + 18);
    const badgeX = pageWidth - 40 - badgeW;
    doc.roundedRect(badgeX, badgeY, badgeW, 18, 9).fill(badgeColors.bg);
    doc.fillColor(badgeColors.text).text(statusLabel, badgeX, badgeY + 4.5, { width: badgeW, align: 'center' });

    doc.font('Helvetica').fontSize(9).fillColor('#475569').text(`Tanggal: ${dateText}`, rightX, badgeY + 23, { width: rightW, align: 'right' });
    const rightY = doc.y;

    const lineY = Math.max(leftY, rightY) + 14;
    doc.moveTo(40, lineY).lineTo(pageWidth - 40, lineY).strokeColor('#cbd5e1').lineWidth(1).stroke();
    return lineY + 14;
  }

  private drawInfoCard(
    doc: PDFKit.PDFDocument,
    y: number,
    leftLines: Array<{ text: string; bold?: boolean; size?: number; color?: string }>,
    rightLines: Array<{ text: string; bold?: boolean; size?: number; color?: string }>,
    leftTitle: string,
    rightTitle: string,
  ): number {
    const pageWidth = doc.page.width;
    const cardX = 40;
    const cardW = pageWidth - 80;
    const colW = (cardW - 36) / 2;
    const leftX = cardX + 12;
    const rightX = cardX + 24 + colW;

    const measureCol = (title: string, lines: typeof leftLines) => {
      let h = 14;
      doc.font('Helvetica-Bold').fontSize(8.5);
      h += doc.heightOfString(title, { width: colW }) + 4;
      for (const l of lines) {
        doc.font(l.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(l.size || 9.5);
        h += doc.heightOfString(l.text, { width: colW }) + 3;
      }
      return h + 10;
    };

    const cardH = Math.max(measureCol(leftTitle, leftLines), measureCol(rightTitle, rightLines), 58);
    doc.roundedRect(cardX, y, cardW, cardH, 8).fillAndStroke('#f8fafc', '#e2e8f0');

    let ly = y + 11;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#64748b').text(leftTitle, leftX, ly, { width: colW });
    ly = doc.y + 4;
    for (const l of leftLines) {
      doc.font(l.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(l.size || 9.5).fillColor(l.color || '#334155');
      doc.text(l.text, leftX, ly, { width: colW });
      ly = doc.y + 3;
    }

    let ry = y + 11;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#64748b').text(rightTitle, rightX, ry, { width: colW });
    ry = doc.y + 4;
    for (const l of rightLines) {
      doc.font(l.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(l.size || 9.5).fillColor(l.color || '#334155');
      doc.text(l.text, rightX, ry, { width: colW });
      ry = doc.y + 3;
    }

    return y + cardH + 16;
  }

  private drawTableHeader(doc: PDFKit.PDFDocument, y: number, cols: { label: string; x: number; w: number; align?: 'left' | 'right' | 'center' }[]): number {
    const pageWidth = doc.page.width;
    doc.roundedRect(40, y, pageWidth - 80, 24, 5).fill('#0f172a');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9);
    for (const c of cols) {
      doc.text(c.label, c.x, y + 7, { width: c.w, align: c.align || 'left' });
    }
    return y + 28;
  }

  private ensureSpace(doc: PDFKit.PDFDocument, currentY: number, neededHeight: number): number {
    if (currentY + neededHeight > doc.page.height - 60) {
      doc.addPage();
      return 40;
    }
    return currentY;
  }

  async generateOrderInvoicePdf(order: any, storeInfo: StoreReceiptInfo): Promise<Buffer> {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const bufferPromise = this.startBuffer(doc);

    const addr = (order?.shippingAddress || {}) as Record<string, any>;
    const items = Array.isArray(order?.items) ? order.items : [];
    const pageWidth = doc.page.width;
    const isDpOrder = Boolean(order?.isDp && Number(order?.dpAmount || 0) > 0);

    let y = this.drawHeader(
      doc,
      storeInfo,
      'INVOICE PEMBELIAN',
      String(order?.orderNumber || order?.id || '-'),
      order?.status,
      this.getOrderStatusLabel(order?.status),
      this.formatDate(order?.createdAt),
    );

    const leftLines: Array<{ text: string; bold?: boolean; size?: number; color?: string }> = [
      { text: String(addr.recipientName || addr.name || order?.customerName || 'Pelanggan'), bold: true, size: 10.5, color: '#0f172a' },
    ];
    if (addr.phone) leftLines.push({ text: String(addr.phone) });
    const fullAddr = [addr.address || addr.addressLine, addr.city, addr.province, addr.postalCode].filter(Boolean).join(', ');
    if (fullAddr) leftLines.push({ text: fullAddr });

    const courierText = order?.courier === 'pickup'
      ? (order?.courierService || 'Ambil di Toko / Outlet')
      : [order?.courier, order?.courierService].filter(Boolean).join(' - ') || '-';
    const paymentText = addr.paymentLabel ? String(addr.paymentLabel) : this.getPaymentLabel(order?.paymentMethod);
    const rightLines: Array<{ text: string; bold?: boolean; size?: number; color?: string }> = [
      { text: `Pembayaran: ${paymentText}` },
    ];
    if (isDpOrder) {
      rightLines.push(Boolean(order?.dpSettled)
        ? { text: 'Skema: DP (LUNAS)', bold: true, color: '#15803d' }
        : { text: 'Skema: DP (Uang Muka)', bold: true, color: '#1d4ed8' });
    }
    rightLines.push({ text: `Pengiriman: ${courierText}` });
    if (addr.notes) rightLines.push({ text: `Catatan: ${addr.notes}` });

    y = this.drawInfoCard(doc, y, leftLines, rightLines, 'DITUJUKAN KEPADA', 'DETAIL PEMBAYARAN & PENGIRIMAN');

    // Items table
    const cols = [
      { label: 'Produk', x: 48, w: 228, align: 'left' as const },
      { label: 'Qty', x: 282, w: 45, align: 'center' as const },
      { label: 'Harga Satuan', x: 335, w: 100, align: 'right' as const },
      { label: 'Subtotal', x: 445, w: 102, align: 'right' as const },
    ];
    y = this.drawTableHeader(doc, y, cols);

    let totalDiscount = 0;
    let originalSubtotal = 0;
    let rowIdx = 0;

    for (const item of items) {
      const qty = Number(item.qty || item.quantity || 1);
      const price = Number(item.price || 0);
      const origPrice = Number(item.originalPrice || 0);
      const hasDiscount = origPrice > price;
      const lineTotal = Number(item.subtotal || price * qty);
      if (hasDiscount) {
        totalDiscount += (origPrice - price) * qty;
        originalSubtotal += origPrice * qty;
      } else {
        originalSubtotal += lineTotal;
      }

      const promoTag = hasDiscount
        ? (item.isFlashSale
          ? `Flash Sale${item.discountPercent ? ` (-${item.discountPercent}%)` : ''}`
          : 'Harga Diskon')
        : '';
      const baseLabel = item.variant ? `${item.name} (${item.variant})` : String(item.name || '-');
      const label = promoTag ? `${baseLabel}\n${promoTag}` : baseLabel;
      const rowHeight = Math.max(hasDiscount ? 32 : 24, doc.heightOfString(label, { width: 228 }) + 12);

      y = this.ensureSpace(doc, y, rowHeight + 10);
      if (rowIdx % 2 === 1) {
        doc.rect(40, y, pageWidth - 80, rowHeight).fill('#f8fafc');
      }

      doc.font('Helvetica').fontSize(9.5).fillColor('#0f172a').text(baseLabel, 48, y + 6, { width: 228 });
      if (promoTag) {
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#dc2626').text(promoTag, 48, doc.y + 1, { width: 228 });
      }
      doc.font('Helvetica').fontSize(9.5).fillColor('#334155').text(String(qty), 282, y + 6, { width: 45, align: 'center' });
      doc.text(this.formatRp(price), 335, y + 6, { width: 100, align: 'right' });
      if (hasDiscount) {
        doc.fontSize(7.5).fillColor('#64748b').text(`Normal: ${this.formatRp(origPrice)}`, 335, doc.y + 1, { width: 100, align: 'right' });
      }
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#0f172a').text(this.formatRp(lineTotal), 445, y + 6, { width: 102, align: 'right' });

      y += rowHeight;
      doc.moveTo(40, y).lineTo(pageWidth - 40, y).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
      rowIdx++;
    }

    y = this.ensureSpace(doc, y + 16, (totalDiscount > 0 ? 140 : 105) + (isDpOrder ? 45 : 0));

    // Totals
    const sumLabelX = 305;
    const sumValX = 445;
    const drawSummaryRow = (label: string, val: string, bold = false, color = '#475569') => {
      const labelColor = color !== '#475569' ? color : (bold ? '#0f172a' : color);
      const valColor = color !== '#475569' ? color : '#0f172a';
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(bold ? 11.5 : 9.5)
        .fillColor(labelColor)
        .text(label, sumLabelX, y, { width: 130, align: 'right' });
      doc.fillColor(valColor)
        .text(val, sumValX, y, { width: 102, align: 'right' });
      y += bold ? 20 : 16;
    };

    if (totalDiscount > 0) {
      drawSummaryRow('Harga Normal', this.formatRp(originalSubtotal));
      drawSummaryRow('Diskon / Flash Sale', `-${this.formatRp(totalDiscount)}`, false, '#15803d');
    }
    drawSummaryRow('Subtotal', this.formatRp(order?.subtotal ?? 0));
    if (Number(order?.discountAmount || 0) > 0) {
      drawSummaryRow('Diskon Tambahan', `-${this.formatRp(order.discountAmount)}`, false, '#15803d');
    }
    if (Number(order?.taxTotal || 0) > 0) {
      drawSummaryRow('Pajak', this.formatRp(order.taxTotal));
    }
    const shipCost = Math.max(0, Number(order?.shippingCost || 0));
    const hasCourier = Boolean(order?.courier && order.courier !== 'pickup') || shipCost > 0;
    const productNetTotal = Math.max(0, Number(order?.total ?? 0) - shipCost);

    drawSummaryRow('Total Harga', this.formatRp(productNetTotal));
    if (hasCourier) {
      drawSummaryRow(isDpOrder ? 'Ongkos Kirim (Terpisah)' : 'Ongkos Kirim', shipCost > 0 ? this.formatRp(shipCost) : 'Gratis');
    }

    doc.roundedRect(sumLabelX - 10, y + 2, pageWidth - 40 - (sumLabelX - 10), 26, 6).fill('#f1f5f9');
    y += 8;
    drawSummaryRow('TOTAL', this.formatRp(order?.total ?? 0), true);
    y += 4;

    if (isDpOrder) {
      const dpAmt = Math.max(0, Number(order.dpAmount || 0));
      if (Boolean(order?.dpSettled)) {
        const settlementAmt = Math.max(0, productNetTotal - dpAmt);
        drawSummaryRow('DP Awal', this.formatRp(dpAmt), false, '#1d4ed8');
        drawSummaryRow('Pelunasan (Lunas)', this.formatRp(settlementAmt), false, '#15803d');
        drawSummaryRow('Sisa / Kurang', 'Rp 0 (LUNAS)', true, '#15803d');
      } else {
        const remainAmt = Math.max(0, productNetTotal - dpAmt);
        drawSummaryRow('DP (Dibayar)', this.formatRp(dpAmt), false, '#1d4ed8');
        drawSummaryRow('Sisa / Kurang', this.formatRp(remainAmt), true, '#b45309');
      }
    }
    if (addr.cashReceived && Number(addr.cashReceived) > 0) {
      drawSummaryRow('Uang Diterima', this.formatRp(Number(addr.cashReceived)));
      drawSummaryRow('Kembalian', this.formatRp(Number(addr.changeAmount || 0)), true, '#15803d');
    }

    y += 18;
    doc.font('Helvetica').fontSize(9).fillColor('#64748b')
      .text(`Terima kasih telah berbelanja di ${storeInfo.name || 'RuangUsaha'}.`, 40, y, { width: pageWidth - 80, align: 'center' });

    doc.end();
    return bufferPromise;
  }

  async generateServiceInvoicePdf(service: any, storeInfo: StoreReceiptInfo): Promise<Buffer> {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const bufferPromise = this.startBuffer(doc);

    const items = Array.isArray(service?.items) ? service.items : [];
    const pageWidth = doc.page.width;

    let y = this.drawHeader(
      doc,
      storeInfo,
      'INVOICE SERVICE',
      String(service?.invoiceNumber || '-'),
      service?.status,
      this.getServiceStatusLabel(service?.status, service?.serviceType),
      this.formatDate(service?.createdAt),
    );

    const leftLines: Array<{ text: string; bold?: boolean; size?: number; color?: string }> = [
      { text: String(service?.customerName || 'Pelanggan'), bold: true, size: 10.5, color: '#0f172a' },
    ];
    if (service?.customerPhone) leftLines.push({ text: String(service.customerPhone) });
    if (service?.customerAddress) leftLines.push({ text: String(service.customerAddress) });

    const rightLines: Array<{ text: string; bold?: boolean; size?: number; color?: string }> = [];
    if (service?.machineType) rightLines.push({ text: `Mesin: ${service.machineType}`, bold: true, color: '#0f172a' });
    if (service?.scheduledDate) {
      const timeSuffix = service?.scheduledTime ? ` · ${service.scheduledTime} WIB` : '';
      rightLines.push({ text: `Jadwal: ${this.formatScheduledDate(service.scheduledDate)}${timeSuffix}` });
    }
    if (service?.serviceNotes) rightLines.push({ text: `Keluhan: ${service.serviceNotes}` });
    if (rightLines.length === 0) rightLines.push({ text: 'Layanan Service Mesin Jahit' });

    y = this.drawInfoCard(doc, y, leftLines, rightLines, 'DITUJUKAN KEPADA', 'DETAIL LAYANAN SERVICE');

    const cols = [
      { label: 'Deskripsi Layanan / Sparepart', x: 48, w: 228, align: 'left' as const },
      { label: 'Qty', x: 282, w: 45, align: 'center' as const },
      { label: 'Harga Satuan', x: 335, w: 100, align: 'right' as const },
      { label: 'Subtotal', x: 445, w: 102, align: 'right' as const },
    ];
    y = this.drawTableHeader(doc, y, cols);

    let rowIdx = 0;
    const drawServiceRow = (label: string, qty: number, unitPrice: number, subtotal: number) => {
      const rowHeight = Math.max(24, doc.heightOfString(label, { width: 228 }) + 12);
      y = this.ensureSpace(doc, y, rowHeight + 10);
      if (rowIdx % 2 === 1) {
        doc.rect(40, y, pageWidth - 80, rowHeight).fill('#f8fafc');
      }
      doc.font('Helvetica').fontSize(9.5).fillColor('#0f172a').text(label, 48, y + 6, { width: 228 });
      doc.fillColor('#334155').text(String(qty), 282, y + 6, { width: 45, align: 'center' });
      doc.text(this.formatRp(unitPrice), 335, y + 6, { width: 100, align: 'right' });
      doc.font('Helvetica-Bold').fillColor('#0f172a').text(this.formatRp(subtotal), 445, y + 6, { width: 102, align: 'right' });
      y += rowHeight;
      doc.moveTo(40, y).lineTo(pageWidth - 40, y).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
      rowIdx++;
    };

    const servicePrice = Number(service?.servicePrice || 0);
    drawServiceRow('Biaya Jasa Service', 1, servicePrice, servicePrice);

    const transportFee = Number(service?.transportFee || 0);
    if (transportFee > 0) {
      drawServiceRow('Biaya Transportasi', 1, transportFee, transportFee);
    }

    for (const item of items) {
      const qty = Number(item.qty || 1);
      const price = Number(item.price || 0);
      const lineTotal = Number(item.subtotal || price * qty);
      drawServiceRow(`${item.name || '-'} (Sparepart)`, qty, price, lineTotal);
    }

    const svcDpAmt = Math.max(0, Number(service?.dpAmount || 0));
    const svcRemainAmt = service?.remainingAmount != null
      ? Math.max(0, Number(service.remainingAmount))
      : Math.max(0, Number(service?.total || 0) - svcDpAmt);

    y = this.ensureSpace(doc, y + 16, 95 + (svcDpAmt > 0 ? 45 : 0));

    const sumLabelX = 335;
    const sumValX = 445;
    doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text('Sub Total', sumLabelX, y, { width: 100, align: 'right' });
    doc.fillColor('#0f172a').text(this.formatRp(service?.subtotal ?? 0), sumValX, y, { width: 102, align: 'right' });
    y += 18;

    if (Number(service?.discountAmount || 0) > 0) {
      doc.font('Helvetica').fontSize(9.5).fillColor('#15803d').text('Diskon', sumLabelX, y, { width: 100, align: 'right' });
      doc.fillColor('#15803d').text(`-${this.formatRp(service.discountAmount)}`, sumValX, y, { width: 102, align: 'right' });
      y += 18;
    }

    doc.roundedRect(sumLabelX - 10, y + 2, pageWidth - 40 - (sumLabelX - 10), 26, 6).fill('#f1f5f9');
    y += 8;
    doc.font('Helvetica-Bold').fontSize(11.5).fillColor('#0f172a').text('TOTAL', sumLabelX, y, { width: 100, align: 'right' });
    doc.text(this.formatRp(service?.total ?? 0), sumValX, y, { width: 102, align: 'right' });
    y += 26;

    if (svcDpAmt > 0) {
      doc.font('Helvetica').fontSize(9.5).fillColor('#1d4ed8').text('DP (Dibayar)', sumLabelX, y, { width: 100, align: 'right' });
      doc.fillColor('#1d4ed8').text(this.formatRp(svcDpAmt), sumValX, y, { width: 102, align: 'right' });
      y += 16;

      doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#b45309').text('Sisa / Kurang', sumLabelX, y, { width: 100, align: 'right' });
      doc.fillColor('#b45309').text(this.formatRp(svcRemainAmt), sumValX, y, { width: 102, align: 'right' });
      y += 22;
    } else {
      y += 6;
    }

    doc.font('Helvetica').fontSize(9).fillColor('#64748b')
      .text(`Terima kasih telah menggunakan layanan ${storeInfo.name || 'RuangUsaha'}.`, 40, y, { width: pageWidth - 80, align: 'center' });

    doc.end();
    return bufferPromise;
  }
}
