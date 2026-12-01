# RuangUsaha

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**RuangUsaha** adalah platform eCommerce, booking layanan teknisi ke lokasi, dan operasional toko berbasis web yang ringan, cepat, dan dirancang untuk berjalan hemat sumber daya (cocok untuk single-node VPS / Docker).

---

## Lintas Bisnis (Fleksibel untuk Berbagai Sektor Usaha)

RuangUsaha tidak terikat pada satu jenis usaha tertentu. Seluruh identitas, alur transaksi, hingga template komunikasi dapat disesuaikan langsung dari **Panel Admin** (`/admin/settings`), sehingga cocok digunakan untuk berbagai bidang bisnis, antara lain:

- **Toko Retail & Grosir**: Elektronik, komputer, perlengkapan kantor, aksesoris, bahan bangunan, fashion, dan produk UMKM lainnya (mendukung harga eceran maupun grosiran).
- **Usaha Jasa & Teknisi ke Lokasi**: Servis mesin, AC, elektronik rumah tangga, bengkel panggilan, perawatan alat, hingga layanan home-service dengan jadwal kunjungan per jam.
- **Kuliner / F&B & Produk Lokal**: Pengiriman lokal berbasis jarak (Kurir Toko + titik koordinat peta) maupun opsi *Ambil di Outlet / Toko*.
- **Hybrid (Jual Produk + Layanan Servis)**: Satu platform terpadu untuk penjualan sparepart/unit sekaligus pemesanan teknisi.

---

## Fitur Utama

### Storefront & Checkout
- **Katalog Produk & Varian**: Kategori, pencarian, pengurutan, varian produk, gambar galeri, serta dukungan **Flash Sale**.
- **Keranjang & Checkout Responsif**: Optimal di mobile, tablet, laptop, hingga desktop.
- **Pengiriman Fleksibel**:
  - **Kurir Toko Berbasis Jarak (GPS / Pin Peta)** dengan perhitungan ongkir otomatis per kilometer.
  - **Ekspedisi Nasional** via RajaOngkir (Komerce API v1) + metode pengiriman custom.
  - **Ambil di Outlet / Toko** lengkap dengan tautan Google Maps lokasi toko.
- **Metode & Skema Pembayaran**:
  - Pembayaran online (**Xendit**: Virtual Account, QRIS, E-Wallet).
  - **Transfer Bank Manual** dengan unggah bukti transfer & verifikasi admin langsung di detail pesanan.
  - **Tunai / COD**.
  - Dukungan **Bayar Penuh** maupun **Bayar DP (Uang Muka)** pada produk yang diizinkan.

### Booking Layanan Teknisi (Service ke Lokasi)
- **Kalender & Slot Ketersediaan Real-time**: Menampilkan jadwal kosong sesuai jam operasional toko dan blokir jadwal teknisi.
- **Validasi Bentrok 1 Jam**: Mencegah pemesanan bertabrakan dalam rentang 60 menit per sesi.
- **Deteksi GPS & Pin Peta**: Pelanggan dapat menandai lokasi kunjungan langsung di peta.
- **Pembatalan Mandiri**: Pelanggan maupun admin dapat membatalkan booking dengan notifikasi otomatis ke kedua belah pihak.

### Notifikasi WhatsApp Gateway & Email
- **Integrasi WhatsApp Gateway** dengan dukungan QR login dan pengujian kirim pesan.
- **Template Pesan Kustom** di `/admin/settings/whatsapp/templates` untuk:
  - Order baru, pembayaran diterima, status dikirim (lengkap dengan alamat & tautan Google Maps untuk kurir/petugas).
  - Booking service baru, pengingat admin **H-1 jam** sebelum kunjungan, pembaruan status teknisi, serta pembatalan booking (pelanggan & admin).
- **Email SMTP (Nodemailer)** untuk notifikasi pesanan dan reset password.

### Invoice, Cetak Struk, & Dashboard Admin
- **Invoice Web & Unduh PDF** untuk pesanan produk maupun layanan service.
- **Cetak Struk Thermal** (Bluetooth / Web Serial).
- **Dashboard Pendapatan Akurat**: Hanya menghitung transaksi berstatus selesai/dibayar (tidak memasukkan transaksi pending, belum dibayar, atau dibatalkan), dilengkapi **filter pilihan bulan** (bulan ini, bulan lalu, maupun riwayat bulan sebelumnya).
- **Manajemen Lengkap**: Produk, pesanan, layanan service, pelanggan, akun bank, pajak, multi-mata uang, SEO, serta bantuan generator deskripsi/SEO AI (OpenAI-compatible API).

---

## Tech Stack

| Layer | Teknologi |
|---|---|
| Backend | NestJS + Fastify |
| ORM | Drizzle ORM (SQL-first) |
| Database | PostgreSQL 15 |
| Frontend | EJS (Server-Side Rendering) + Custom CSS |
| Auth | JWT (`httpOnly` cookie) + CSRF Double Submit Cookie |
| PDF & Dokumen | PDFKit |
| Pembayaran | Xendit + Transfer Manual + Tunai |
| Pengiriman | Kurir Toko (Haversine/GPS) + RajaOngkir + Custom |
| Notifikasi | WhatsApp Gateway + Nodemailer (SMTP) |
| Storage | Local filesystem atau S3-compatible |

---

## Quick Start

### Prasyarat
- Node.js 20+
- PostgreSQL 15+ (atau gunakan Docker)

### Menjalankan Tanpa Docker

```bash
# Install dependencies
npm install

# Salin konfigurasi environment
cp .env.example .env

# Terapkan migrasi database
npm run db:migrate

# Build aplikasi
npm run build

# Jalankan mode produksi
npm run start:prod
```

Aplikasi berjalan secara default di `http://localhost:4000`. Kunjungan pertama akan diarahkan ke `/setup`.

### Menjalankan Dengan Docker

```bash
docker compose up -d
```

Perintah ini menjalankan container aplikasi (port `4000`) dan PostgreSQL 15 dengan konfigurasi hemat memori.

---

## Environment Variables

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `DATABASE_URL` | Ya | `postgres://app:app@localhost:5432/app` | Connection string PostgreSQL |
| `JWT_SECRET` | Ya | — | Secret untuk signing JWT (wajib diganti di produksi) |
| `PORT` | Tidak | `4000` | Port server HTTP |
| `APP_URL` | Tidak | `http://localhost:4000` | URL publik aplikasi (untuk link invoice & callback) |
| `STORAGE_TYPE` | Tidak | `local` | `local` atau `s3` |
| `SETUP_SECRET` | Tidak | _(kosong)_ | Kunci halaman `/setup` saat deployment awal |
| `S3_ENDPOINT` | Tidak | — | Endpoint S3-compatible |
| `S3_BUCKET` | Tidak | — | Nama bucket S3 |
| `S3_ACCESS_KEY` | Tidak | — | Access key S3 |
| `S3_SECRET_KEY` | Tidak | — | Secret key S3 |

Konfigurasi lanjutan (identitas toko, rekening bank, RajaOngkir, Xendit, SMTP, WhatsApp Gateway, dan API AI) diatur melalui **Panel Admin** (`/admin/settings`) setelah setup awal.

---

## Lisensi

[MIT License](LICENSE) — bebas digunakan, dimodifikasi, dan didistribusikan.
