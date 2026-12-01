# Labora Payment Server (Midtrans Sandbox)

Backend ringan untuk integrasi **Payment Gateway Midtrans Sandbox** pada **SRS 023** dan **SRS 024** agar `MIDTRANS_SERVER_KEY` tetap aman di sisi server (tidak pernah disimpan di aplikasi React Native).

## 1. Instalasi & Konfigurasi

1. Masuk ke folder backend:
   ```bash
   cd backend/payment-server
   npm install
   ```
2. Salin `.env.example` menjadi `.env` lalu isi `MIDTRANS_SERVER_KEY` Sandbox Anda:
   ```env
   PORT=4000
   MIDTRANS_SERVER_KEY=SB-Mid-server-xxxxxxxxxxxx
   FIREBASE_SERVICE_ACCOUNT_PATH=../../service-account.json
   ```
3. Pastikan file `service-account.json` Firebase sudah berada di root proyek (`Labora/service-account.json`).

## 2. Menjalankan Server

```bash
npm start
```

Uji kesehatan server di browser: `http://localhost:4000/health`

## 3. Menghubungkan Aplikasi Mobile ke Backend

- Jika HP dan laptop berada di **Wi-Fi yang sama** saat menjalankan `npx expo start`, aplikasi Labora **otomatis mendeteksi IP laptop port `4000`** (`http://<IP-LAPTOP>:4000`).
- Atau Anda bisa mengatur URL backend (misal URL `ngrok` atau server deploy) di file `.env.local` pada root proyek Labora:
  ```env
  EXPO_PUBLIC_PAYMENT_API_URL=https://xxxx.ngrok-free.app
  ```
  *(Hanya URL publik backend — jangan pernah menaruh `MIDTRANS_SERVER_KEY` di `.env.local` React Native).*

## 4. Pengujian Webhook Midtrans & Simulator Pembayaran

1. Ekspos port `4000` dengan `ngrok` (atau deploy backend):
   ```bash
   ngrok http 4000
   ```
2. Buka **Midtrans Dashboard (Sandbox)** → **Settings** → **Configuration** → isi **Payment Notification URL** dengan:
   ```
   https://<url-ngrok-anda>/api/payments/webhook
   ```
3. Di aplikasi Labora, buka menu **Denda** → klik **Bayar Denda** → pilih metode bayar (misal **BCA Virtual Account** atau **QRIS**) → salin Nomor VA / Kode Pembayaran.
4. Buka **Midtrans Sandbox Simulator**: https://simulator.sandbox.midtrans.com/ → masukkan Nomor VA → klik **Pay**.
5. Webhook Midtrans otomatis masuk ke `/api/payments/webhook`, memverifikasi `signature_key`, mengubah status di Firestore (`paymentTransactions` → `success`, `fines` → `paid`), dan mengirim notifikasi ke HP praktikan.
