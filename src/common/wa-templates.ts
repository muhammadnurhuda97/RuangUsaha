export type WaTemplateGroupKey = 'checkout' | 'order_status' | 'service' | 'admin';

export interface WaTemplatePlaceholder {
  tag: string;
  desc: string;
}

export interface WaTemplateDefinition {
  key: string;
  group: WaTemplateGroupKey;
  title: string;
  description: string;
  placeholders: WaTemplatePlaceholder[];
  defaultTemplate: string;
}

export const WA_TEMPLATE_GROUPS: Record<WaTemplateGroupKey, { label: string; description: string }> = {
  checkout: {
    label: 'Checkout & Pembayaran',
    description: 'Pesan otomatis saat pesanan dibuat (Online/Tunai), pengingat transfer manual, serta konfirmasi/verifikasi pembayaran.',
  },
  order_status: {
    label: 'Update Status Pesanan',
    description: 'Notifikasi otomatis ke pelanggan ketika status pesanan produk berubah.',
  },
  service: {
    label: 'Layanan Service',
    description: 'Notifikasi otomatis ke pelanggan terkait pendaftaran dan progres layanan service.',
  },
  admin: {
    label: 'Notifikasi Admin',
    description: 'Pesan otomatis ke nomor admin toko saat ada pesanan baru, bukti transfer, atau pengingat jadwal service.',
  },
};

export const WA_TEMPLATES: WaTemplateDefinition[] = [
  {
    key: 'wa_tpl_order_created_xendit',
    group: 'checkout',
    title: 'Pesanan Baru (Pembayaran Online / Xendit)',
    description: 'Dikirim ke pelanggan saat pesanan dibuat dengan metode pembayaran online Xendit.',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{items}', desc: 'Daftar rincian produk (harga aktif / Flash Sale)' },
      { tag: '{summary}', desc: 'Ringkasan lengkap (pengiriman, Flash Sale, diskon, pajak, ongkir, total, & DP)' },
      { tag: '{shipping_cost}', desc: 'Biaya ongkir' },
      { tag: '{discount_total}', desc: 'Total potongan Flash Sale & diskon' },
      { tag: '{total}', desc: 'Total tagihan' },
      { tag: '{payment_link}', desc: 'Tautan pembayaran online' },
    ],
    defaultTemplate: `Halo *{customer_name}*, terima kasih telah memesan di *{store_name}*!

Pesanan Anda *#{order_number}* sedang menunggu pembayaran online.

*Rincian Pesanan:*
{items}

{summary}

Silakan selesaikan pembayaran melalui tautan berikut:
{payment_link}`,
  },
  {
    key: 'wa_tpl_order_created_cash',
    group: 'checkout',
    title: 'Pesanan Baru (Tunai / Bayar di Outlet / Kurir Toko)',
    description: 'Dikirim ke pelanggan saat pesanan tunai berhasil dibuat.',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{items}', desc: 'Daftar rincian produk (harga aktif / Flash Sale)' },
      { tag: '{summary}', desc: 'Ringkasan lengkap (pengiriman, Flash Sale, diskon, pajak, ongkir, total, & DP)' },
      { tag: '{shipping_cost}', desc: 'Biaya ongkir' },
      { tag: '{discount_total}', desc: 'Total potongan Flash Sale & diskon' },
      { tag: '{total}', desc: 'Total bayar tunai' },
      { tag: '{invoice_url}', desc: 'Link PDF / halaman invoice' },
    ],
    defaultTemplate: `Halo *{customer_name}*, terima kasih telah berbelanja di *{store_name}*!

Pesanan tunai Anda *#{order_number}* berhasil dibuat.

*Rincian Pesanan:*
{items}

{summary}

Link Invoice: {invoice_url}`,
  },
  {
    key: 'wa_tpl_order_manual_reminder',
    group: 'checkout',
    title: 'Pengingat Pembayaran Transfer Manual (5 Menit)',
    description: 'Dikirim ke pelanggan bila pesanan Transfer Bank masih pending setelah 5 menit.',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{summary}', desc: 'Ringkasan lengkap (pengiriman, Flash Sale, diskon, pajak, ongkir, total, & DP)' },
      { tag: '{shipping_cost}', desc: 'Biaya ongkir' },
      { tag: '{discount_total}', desc: 'Total potongan Flash Sale & diskon' },
      { tag: '{total}', desc: 'Total transfer' },
      { tag: '{bank_accounts}', desc: 'Daftar rekening tujuan toko' },
      { tag: '{confirm_url}', desc: 'Link halaman unggah bukti transfer' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Pesanan Anda *#{order_number}* di *{store_name}* masih menunggu konfirmasi pembayaran Transfer Bank.

{summary}

*Rekening Tujuan:*
{bank_accounts}

Unggah bukti transfer di sini:
{confirm_url}`,
  },
  {
    key: 'wa_tpl_order_payment_proof_received',
    group: 'checkout',
    title: 'Bukti Pembayaran Diterima (Menunggu Verifikasi)',
    description: 'Dikirim ke pelanggan setelah mengunggah bukti transfer bank.',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{total}', desc: 'Total tagihan' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika skema DP)' },
      { tag: '{invoice_url}', desc: 'Link invoice pesanan' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Konfirmasi pembayaran untuk pesanan *#{order_number}* di *{store_name}* ({total}) telah kami terima.
{dp_summary}
Saat ini pembayaran Anda sedang menunggu verifikasi admin. Kami akan mengabari kembali setelah pembayaran dikonfirmasi.

Link Invoice: {invoice_url}`,
  },
  {
    key: 'wa_tpl_order_payment_confirmed',
    group: 'checkout',
    title: 'Pembayaran Dikonfirmasi / Lunas',
    description: 'Dikirim ke pelanggan saat pembayaran atau DP diverifikasi oleh admin/gateway.',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{total}', desc: 'Total tagihan' },
      { tag: '{dp_summary}', desc: 'Rincian DP / pelunasan (jika ada)' },
      { tag: '{invoice_url}', desc: 'Link invoice pesanan' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Pembayaran untuk pesanan *#{order_number}* di *{store_name}* telah *diterima / lunas* (*{total}*). Pesanan Anda segera kami proses.
{dp_summary}

Link Invoice: {invoice_url}`,
  },
  {
    key: 'wa_tpl_order_payment_rejected',
    group: 'checkout',
    title: 'Bukti Pembayaran Ditolak',
    description: 'Dikirim ke pelanggan apabila admin menolak bukti transfer.',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{reason}', desc: 'Alasan penolakan dari admin' },
      { tag: '{confirm_url}', desc: 'Link unggah ulang bukti transfer' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Mohon maaf, bukti transfer untuk pesanan *#{order_number}* di *{store_name}* ditolak.
Alasan: {reason}

Silakan unggah ulang bukti transfer di sini:
{confirm_url}`,
  },
  {
    key: 'wa_tpl_order_status_processing',
    group: 'order_status',
    title: 'Status Pesanan: Diproses',
    description: 'Dikirim ke pelanggan saat status pesanan diubah ke Diproses (processing).',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika ada)' },
      { tag: '{invoice_url}', desc: 'Link invoice pesanan' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Pesanan Anda *#{order_number}* di *{store_name}* saat ini sedang *diproses / disiapkan*. Kami akan mengabari Anda kembali setelah pesanan siap.
{dp_summary}

Link Invoice: {invoice_url}`,
  },
  {
    key: 'wa_tpl_order_status_shipped',
    group: 'order_status',
    title: 'Status Pesanan: Dikirim',
    description: 'Dikirim ke pelanggan saat status pesanan diubah ke Dikirim (shipped).',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{courier}', desc: 'Nama kurir / layanan pengiriman' },
      { tag: '{tracking_number}', desc: 'Nomor resi pengiriman' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika ada)' },
      { tag: '{invoice_url}', desc: 'Link invoice pesanan' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Pesanan Anda *#{order_number}* di *{store_name}* telah *dikirim* via {courier}.
No. Resi: *{tracking_number}*
{dp_summary}

Link Invoice: {invoice_url}`,
  },
  {
    key: 'wa_tpl_order_status_completed',
    group: 'order_status',
    title: 'Status Pesanan: Selesai',
    description: 'Dikirim ke pelanggan saat status pesanan diubah ke Selesai (completed).',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika ada)' },
      { tag: '{invoice_url}', desc: 'Link invoice pesanan' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Pesanan Anda *#{order_number}* di *{store_name}* telah *selesai*. Terima kasih telah berbelanja bersama kami!
{dp_summary}

Link Invoice: {invoice_url}`,
  },
  {
    key: 'wa_tpl_order_status_cancelled',
    group: 'order_status',
    title: 'Status Pesanan: Dibatalkan',
    description: 'Dikirim ke pelanggan saat status pesanan diubah ke Dibatalkan (cancelled).',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Pesanan Anda *#{order_number}* di *{store_name}* telah *dibatalkan*. Jika ada pertanyaan, silakan hubungi admin kami.`,
  },
  {
    key: 'wa_tpl_order_status_expired',
    group: 'order_status',
    title: 'Status Pesanan: Kedaluwarsa',
    description: 'Dikirim ke pelanggan saat pesanan melewati batas waktu pembayaran (expired).',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Pesanan Anda *#{order_number}* di *{store_name}* otomatis *kedaluwarsa / dibatalkan* karena melewati batas waktu pembayaran.`,
  },
  {
    key: 'wa_tpl_order_instore_completed',
    group: 'order_status',
    title: 'Pembelian Langsung di Toko (Struk / Invoice)',
    description: 'Dikirim ke pelanggan saat transaksi pembelian langsung di toko disimpan (tanpa ongkos kirim/ekspedisi).',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor nota / order' },
      { tag: '{items_list}', desc: 'Daftar barang yang dibeli' },
      { tag: '{payment_method}', desc: 'Metode pembayaran (Tunai/Transfer/QRIS)' },
      { tag: '{total}', desc: 'Total pembelian' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika ada)' },
      { tag: '{invoice_url}', desc: 'Link invoice resmi' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Terima kasih telah berbelanja langsung di *{store_name}*!
No. Nota: *#{order_number}*
Metode Pembayaran: {payment_method}

Rincian Barang:
{items_list}

*Total: {total}*
{dp_summary}

Link Invoice: {invoice_url}`,
  },
  {
    key: 'wa_tpl_service_booking_created',
    group: 'service',
    title: 'Booking Service Berhasil (Pelanggan)',
    description: 'Dikirim otomatis ke pelanggan ketika berhasil melakukan booking jadwal service.',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{invoice_number}', desc: 'Nomor booking service' },
      { tag: '{machine_type}', desc: 'Jenis mesin jahit' },
      { tag: '{scheduled_date}', desc: 'Tanggal kunjungan' },
      { tag: '{scheduled_time}', desc: 'Jam kunjungan (WIB)' },
      { tag: '{customer_address}', desc: 'Alamat lokasi pelanggan' },
      { tag: '{service_notes}', desc: 'Keluhan / catatan kerusakan' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Selamat, Anda berhasil booking layanan service di *{store_name}*!

No. Booking: *#{invoice_number}*
Jenis Mesin: {machine_type}
Jadwal Kunjungan: *{scheduled_date} pukul {scheduled_time} WIB*
Alamat: {customer_address}
Keluhan / Catatan: {service_notes}

Tim teknisi kami akan menghubungi Anda sebelum berangkat ke lokasi. Terima kasih!`,
  },
  {
    key: 'wa_tpl_service_created',
    group: 'service',
    title: 'Service Baru Dicatat',
    description: 'Dikirim ke pelanggan ketika data service baru dicatat di admin.',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{invoice_number}', desc: 'Nomor service / invoice' },
      { tag: '{machine_type}', desc: 'Jenis mesin jahit' },
      { tag: '{service_notes}', desc: 'Keluhan / catatan kerusakan' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika ada)' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Layanan service Anda *#{invoice_number}* di *{store_name}* telah *dicatat* dan masuk antrean.
Jenis Mesin: {machine_type}
Keluhan / Catatan: {service_notes}
{dp_summary}

Kami akan mengirimkan informasi dan link invoice setelah pengerjaan selesai.`,
  },
  {
    key: 'wa_tpl_service_direct_in_progress',
    group: 'service',
    title: 'Servis Langsung Outlet: Sedang Dikerjakan',
    description: 'Dikirim ke pelanggan saat servis langsung di outlet mulai dikerjakan (pelanggan menunggu di outlet, tanpa transportasi).',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{invoice_number}', desc: 'Nomor service / invoice' },
      { tag: '{machine_type}', desc: 'Jenis mesin jahit' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika ada)' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Layanan service langsung Anda *#{invoice_number}* di *{store_name}* saat ini *sedang dikerjakan* oleh teknisi kami di outlet. Silakan menunggu sebentar.
Jenis Mesin: {machine_type}
{dp_summary}`,
  },
  {
    key: 'wa_tpl_service_direct_completed',
    group: 'service',
    title: 'Servis Langsung Outlet: Selesai (Kirim Link Invoice)',
    description: 'Dikirim ke pelanggan saat servis langsung di outlet selesai beserta total biaya dan link invoice (tanpa transportasi).',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{invoice_number}', desc: 'Nomor service / invoice' },
      { tag: '{machine_type}', desc: 'Jenis mesin jahit' },
      { tag: '{service_summary}', desc: 'Ringkasan biaya jasa, sparepart, & total' },
      { tag: '{service_price}', desc: 'Biaya jasa service' },
      { tag: '{sparepart_total}', desc: 'Total sparepart / produk' },
      { tag: '{total}', desc: 'Total biaya service + sparepart' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika ada)' },
      { tag: '{invoice_url}', desc: 'Link invoice resmi service' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Layanan service langsung Anda *#{invoice_number}* di *{store_name}* telah *selesai* dikerjakan!
Jenis Mesin: {machine_type}
*Total Biaya: {total}*
{dp_summary}

Link Invoice: {invoice_url}

Terima kasih telah menunggu dan menggunakan layanan kami!`,
  },
  {
    key: 'wa_tpl_service_in_progress',
    group: 'service',
    title: 'Status Service: Dalam Perjalanan / Dikerjakan',
    description: 'Dikirim ke pelanggan saat status service diubah ke Dalam Perjalanan (in_progress).',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{invoice_number}', desc: 'Nomor service / invoice' },
      { tag: '{machine_type}', desc: 'Jenis mesin jahit' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika ada)' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Layanan service Anda *#{invoice_number}* di *{store_name}* saat ini sedang *dalam perjalanan / dikerjakan* oleh teknisi kami.
Jenis Mesin: {machine_type}
{dp_summary}`,
  },
  {
    key: 'wa_tpl_service_completed',
    group: 'service',
    title: 'Status Service: Selesai (Kirim Link Invoice)',
    description: 'Dikirim ke pelanggan saat service selesai beserta rincian biaya, total, dan link invoice.',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{invoice_number}', desc: 'Nomor service / invoice' },
      { tag: '{machine_type}', desc: 'Jenis mesin jahit' },
      { tag: '{service_summary}', desc: 'Ringkasan biaya jasa, transportasi, sparepart, & total' },
      { tag: '{service_price}', desc: 'Biaya jasa service' },
      { tag: '{transport_fee}', desc: 'Biaya transportasi' },
      { tag: '{sparepart_total}', desc: 'Total sparepart / produk' },
      { tag: '{total}', desc: 'Total biaya service + transportasi + sparepart' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika ada)' },
      { tag: '{invoice_url}', desc: 'Link invoice resmi service' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Layanan service Anda *#{invoice_number}* di *{store_name}* telah *selesai*!
Jenis Mesin: {machine_type}
*Total Biaya: {total}*
{dp_summary}

Link Invoice: {invoice_url}

Terima kasih telah menggunakan layanan kami!`,
  },
  {
    key: 'wa_tpl_service_cancelled',
    group: 'service',
    title: 'Status Service: Dibatalkan',
    description: 'Dikirim ke pelanggan saat layanan service dibatalkan.',
    placeholders: [
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{invoice_number}', desc: 'Nomor service / invoice' },
      { tag: '{machine_type}', desc: 'Jenis mesin jahit' },
      { tag: '{scheduled_date}', desc: 'Tanggal kunjungan' },
      { tag: '{scheduled_time}', desc: 'Jam kunjungan (WIB)' },
    ],
    defaultTemplate: `Halo *{customer_name}*,

Layanan service *#{invoice_number}* di *{store_name}* telah *dibatalkan*. Jika ada pertanyaan, silakan hubungi admin kami.`,
  },
  {
    key: 'wa_tpl_admin_new_order',
    group: 'admin',
    title: 'Notifikasi Admin: Pesanan Baru Masuk',
    description: 'Dikirim ke nomor admin / petugas toko ketika ada pesanan baru masuk.',
    placeholders: [
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{customer_phone}', desc: 'Nomor HP pelanggan' },
      { tag: '{payment_method}', desc: 'Metode pembayaran' },
      { tag: '{courier}', desc: 'Kurir / metode pengambilan' },
      { tag: '{shipping_address}', desc: 'Alamat tujuan pengiriman' },
      { tag: '{maps_url}', desc: 'Link Google Maps lokasi pengiriman' },
      { tag: '{shipping_cost}', desc: 'Biaya ongkir' },
      { tag: '{discount_total}', desc: 'Total potongan Flash Sale & diskon' },
      { tag: '{total}', desc: 'Total pesanan' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika skema DP)' },
    ],
    defaultTemplate: `*[{store_name}] Pesanan Baru Masuk*
No. Order: *#{order_number}*
Pelanggan: {customer_name} ({customer_phone})
Pembayaran: {payment_method}
Kurir: {courier}
Alamat Kirim: {shipping_address}
Lokasi Maps: {maps_url}
Ongkir: {shipping_cost}
Total: *{total}*
{dp_summary}`,
  },
  {
    key: 'wa_tpl_admin_order_shipped',
    group: 'admin',
    title: 'Notifikasi Admin / Petugas: Pesanan Dikirim',
    description: 'Dikirim ke nomor admin / petugas saat status pesanan diubah ke Dikirim (lengkap dengan alamat, link Google Maps, dan link invoice).',
    placeholders: [
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{customer_phone}', desc: 'Nomor HP pelanggan' },
      { tag: '{courier}', desc: 'Kurir / layanan pengiriman' },
      { tag: '{tracking_number}', desc: 'Nomor resi (jika ada)' },
      { tag: '{shipping_address}', desc: 'Alamat tujuan pengiriman' },
      { tag: '{maps_url}', desc: 'Link Google Maps lokasi pengiriman' },
      { tag: '{total}', desc: 'Total pesanan' },
      { tag: '{dp_summary}', desc: 'Rincian DP (jika skema DP)' },
      { tag: '{invoice_url}', desc: 'Link PDF invoice pesanan' },
    ],
    defaultTemplate: `🚚 *[{store_name}] Pesanan Siap / Sedang Dikirim*
No. Order: *#{order_number}*
Pelanggan: {customer_name} ({customer_phone})
Kurir: {courier}
No. Resi: {tracking_number}
Alamat Kirim: {shipping_address}
Lokasi Maps: {maps_url}
Total: *{total}*
{dp_summary}
Link Invoice: {invoice_url}`,
  },
  {
    key: 'wa_tpl_admin_payment_proof',
    group: 'admin',
    title: 'Notifikasi Admin: Bukti Transfer Diunggah',
    description: 'Dikirim ke nomor admin ketika pelanggan mengunggah bukti transfer manual.',
    placeholders: [
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{order_number}', desc: 'Nomor pesanan' },
      { tag: '{sender_name}', desc: 'Nama pengirim transfer' },
      { tag: '{sender_bank}', desc: 'Bank pengirim' },
      { tag: '{amount}', desc: 'Nominal transfer' },
    ],
    defaultTemplate: `*[{store_name}] Bukti Transfer Diunggah*
No. Order: *#{order_number}*
Pengirim: {sender_name} ({sender_bank})
Nominal: *{amount}*
Status: Menunggu verifikasi admin.`,
  },
  {
    key: 'wa_tpl_admin_service_reminder',
    group: 'admin',
    title: 'Reminder Admin: Jadwal Service (1 Jam Sebelumnya)',
    description: 'Dikirim ke admin otomatis ±1 jam sebelum jadwal kunjungan teknisi dimulai.',
    placeholders: [
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{minutes_left}', desc: 'Sisa menit menuju jadwal' },
      { tag: '{invoice_number}', desc: 'Nomor booking service' },
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{customer_phone}', desc: 'Nomor HP pelanggan' },
      { tag: '{machine_type}', desc: 'Jenis mesin' },
      { tag: '{scheduled_date}', desc: 'Tanggal kunjungan' },
      { tag: '{scheduled_time}', desc: 'Jam kunjungan (WIB)' },
      { tag: '{customer_address}', desc: 'Alamat lokasi service' },
      { tag: '{maps_url}', desc: 'Link Google Maps GPS (jika ada)' },
      { tag: '{service_notes}', desc: 'Keluhan / keterangan kerusakan' },
    ],
    defaultTemplate: `⏰ *REMINDER JADWAL SERVICE ({minutes_left} MENIT LAGI)*

Toko: *{store_name}*
No. Booking: *#{invoice_number}*
Pelanggan: *{customer_name}* ({customer_phone})
Jenis Mesin: {machine_type}
Jadwal: *{scheduled_date} · {scheduled_time} WIB* (±{minutes_left} menit lagi)
Alamat: {customer_address}
Lokasi GPS: {maps_url}
Keluhan: {service_notes}`,
  },
  {
    key: 'wa_tpl_admin_service_cancelled',
    group: 'admin',
    title: 'Notifikasi Admin: Booking Service Dibatalkan',
    description: 'Dikirim ke nomor admin ketika booking service dibatalkan oleh pelanggan atau admin.',
    placeholders: [
      { tag: '{store_name}', desc: 'Nama toko' },
      { tag: '{invoice_number}', desc: 'Nomor booking service' },
      { tag: '{customer_name}', desc: 'Nama pelanggan' },
      { tag: '{customer_phone}', desc: 'Nomor HP pelanggan' },
      { tag: '{machine_type}', desc: 'Jenis mesin' },
      { tag: '{scheduled_date}', desc: 'Tanggal kunjungan semula' },
      { tag: '{scheduled_time}', desc: 'Jam kunjungan semula (WIB)' },
      { tag: '{customer_address}', desc: 'Alamat lokasi pelanggan' },
      { tag: '{cancelled_by}', desc: 'Pihak yang membatalkan (Pelanggan / Admin)' },
    ],
    defaultTemplate: `❌ *[{store_name}] Booking Service Dibatalkan*

No. Booking: *#{invoice_number}*
Dibatalkan oleh: *{cancelled_by}*
Pelanggan: *{customer_name}* ({customer_phone})
Jenis Mesin: {machine_type}
Jadwal Semula: {scheduled_date} · {scheduled_time} WIB
Alamat: {customer_address}`,
  },
];

export const WA_TEMPLATE_KEYS = WA_TEMPLATES.map((t) => t.key);

export function renderWaTemplateString(
  template: string,
  vars: Record<string, string | number | undefined | null>,
): string {
  let out = String(template || '').replace(/\r\n/g, '\n');
  for (const [key, val] of Object.entries(vars)) {
    const token = `{${key}}`;
    const replacement = val === undefined || val === null ? '' : String(val);
    out = out.split(token).join(replacement);
  }
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
