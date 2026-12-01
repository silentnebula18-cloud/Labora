const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const cors = require("cors");
const dotenv = require("dotenv");
const express = require("express");
const admin = require("firebase-admin");

dotenv.config({ path: path.resolve(__dirname, "..", ".env") });

const PORT = Number(process.env.PORT) || 4000;
const MIDTRANS_SNAP_URL =
  "https://app.sandbox.midtrans.com/snap/v1/transactions";
const MIDTRANS_CORE_BASE_URL = "https://api.sandbox.midtrans.com/v2";
const PAYMENT_EXPIRY_HOURS = 24;
const PAYMENT_REMINDER_HOURS = 12;
const PAYMENT_EXPIRY_MS = PAYMENT_EXPIRY_HOURS * 60 * 60 * 1000;
const PAYMENT_REMINDER_MS = PAYMENT_REMINDER_HOURS * 60 * 60 * 1000;
const LIFECYCLE_CHECK_INTERVAL_MS = 15 * 1000;

function getMidtransServerKey() {
  const key = (process.env.MIDTRANS_SERVER_KEY || "").trim();
  if (!key || key.includes("GANTI_DENGAN_SERVER_KEY")) {
    return "";
  }
  return key;
}

function getMidtransAuthHeader() {
  const serverKey = getMidtransServerKey();
  if (!serverKey) {
    throw new Error(
      "MIDTRANS_SERVER_KEY belum dikonfigurasi di backend/payment-server/.env",
    );
  }
  return `Basic ${Buffer.from(`${serverKey}:`).toString("base64")}`;
}

function initFirebaseAdmin() {
  if (admin.apps.length > 0) {
    return admin.app();
  }

  const rawJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (rawJson) {
    const parsed = JSON.parse(rawJson);
    return admin.initializeApp({
      credential: admin.credential.cert(parsed),
    });
  }

  const configuredPath =
    (process.env.FIREBASE_SERVICE_ACCOUNT_PATH || "").trim() ||
    "../../service-account.json";
  const resolvedPath = path.isAbsolute(configuredPath)
    ? configuredPath
    : path.resolve(__dirname, "..", configuredPath);

  if (!fs.existsSync(resolvedPath)) {
    throw new Error(
      `File service account Firebase tidak ditemukan di: ${resolvedPath}`,
    );
  }

  const serviceAccount = JSON.parse(fs.readFileSync(resolvedPath, "utf8"));
  return admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
}

let db = null;
let auth = null;
let fcm = null;
let firebaseInitError = null;

try {
  initFirebaseAdmin();
  db = admin.firestore();
  auth = admin.auth();
  fcm = admin.messaging();
  console.log("[PaymentServer] Firebase Admin SDK berhasil diinisialisasi.");
} catch (err) {
  firebaseInitError = err instanceof Error ? err.message : String(err);
  console.error("[PaymentServer] Gagal inisialisasi Firebase Admin:", firebaseInitError);
}

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatRupiah(amount) {
  const safe = Number.isFinite(Number(amount)) ? Math.round(Number(amount)) : 0;
  return `Rp ${safe.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

function sanitizeOrderIdSegment(value) {
  return String(value || "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 8)
    .toUpperCase();
}

function generateOrderId(fineId) {
  const ts = Date.now();
  const suffix = crypto.randomBytes(2).toString("hex").toUpperCase();
  const prefix = sanitizeOrderIdSegment(fineId) || "FINE";
  // Midtrans max order_id length is 50 chars
  return `LABORA-${prefix}-${ts}-${suffix}`.slice(0, 50);
}

/**
 * Verifikasi keaslian signature_key dari webhook Midtrans:
 * SHA512(order_id + status_code + gross_amount + ServerKey)
 */
function verifyMidtransSignature({
  order_id,
  status_code,
  gross_amount,
  signature_key,
}) {
  const serverKey = getMidtransServerKey();
  if (!serverKey || !signature_key) return false;

  const payload = `${String(order_id || "")}${String(status_code || "")}${String(gross_amount || "")}${serverKey}`;
  const expected = crypto.createHash("sha512").update(payload).digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const receivedBuf = Buffer.from(String(signature_key).toLowerCase(), "utf8");
  if (expectedBuf.length !== receivedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

/**
 * Pemetaan status Midtrans Sandbox ke status aplikasi Labora (SRS 023):
 * - capture (accept) / settlement -> transactionStatus: "success", fineStatus: "paid"
 * - pending / capture (challenge) -> transactionStatus: "pending", fineStatus: "pending"
 * - deny / cancel / expire / failure -> transactionStatus: "failed", fineStatus: "failed"
 */
function mapMidtransStatus(rawTransactionStatus, fraudStatus) {
  const raw = String(rawTransactionStatus || "").toLowerCase();
  const fraud = String(fraudStatus || "").toLowerCase();

  if (raw === "settlement") {
    return {
      transactionStatus: "success",
      legacyStatus: "paid",
      fineStatus: "paid",
    };
  }

  if (raw === "capture") {
    if (fraud === "challenge") {
      return {
        transactionStatus: "pending",
        legacyStatus: "pending",
        fineStatus: "pending",
      };
    }
    if (fraud === "deny") {
      return {
        transactionStatus: "failed",
        legacyStatus: "failed",
        fineStatus: "failed",
      };
    }
    return {
      transactionStatus: "success",
      legacyStatus: "paid",
      fineStatus: "paid",
    };
  }

  if (raw === "pending") {
    return {
      transactionStatus: "pending",
      legacyStatus: "pending",
      fineStatus: "pending",
    };
  }

  if (raw === "expire") {
    return {
      transactionStatus: "failed",
      legacyStatus: "expired",
      fineStatus: "failed",
    };
  }

  if (raw === "deny" || raw === "cancel" || raw === "failure") {
    return {
      transactionStatus: "failed",
      legacyStatus: "failed",
      fineStatus: "failed",
    };
  }

  return {
    transactionStatus: "pending",
    legacyStatus: "pending",
    fineStatus: "pending",
  };
}

/**
 * Kirim notifikasi pembayaran ke Firestore (`notifications`) & FCM Push (SRS 024).
 */
async function dispatchPaymentNotification({
  studentId,
  orderId,
  fineId,
  mataKuliah,
  nominal,
  transactionStatus,
  rawGatewayStatus,
}) {
  if (!db || !studentId) return;
  if (transactionStatus !== "success" && transactionStatus !== "failed") return;

  const isSuccess = transactionStatus === "success";
  const notifType = isSuccess ? "payment_success" : "payment_failed";
  const title = isSuccess
    ? "Pembayaran Denda Berhasil"
    : "Pembayaran Denda Gagal";
  const courseLabel = mataKuliah || "Praktikum";
  const formattedAmount = formatRupiah(nominal);
  const normalizedReason = String(rawGatewayStatus || "").toLowerCase();
  let failedBody;
  if (normalizedReason === "expire") {
    failedBody = `Pembayaran denda ${courseLabel} sebesar ${formattedAmount} telah kedaluwarsa karena melewati batas waktu 24 jam. Silakan coba bayar kembali.`;
  } else if (normalizedReason === "cancel") {
    failedBody = `Pembayaran denda ${courseLabel} sebesar ${formattedAmount} dibatalkan. Silakan coba bayar kembali.`;
  } else {
    failedBody = `Pembayaran denda ${courseLabel} sebesar ${formattedAmount} tidak berhasil diproses. Silakan coba bayar kembali.`;
  }
  const body = isSuccess
    ? `Pembayaran denda ${courseLabel} sebesar ${formattedAmount} telah terverifikasi lunas.`
    : failedBody;

  const notifRef = db.collection("notifications").doc();
  await notifRef.set({
    recipientUid: studentId,
    recipientRole: "praktikan",
    title,
    body,
    type: notifType,
    data: {
      orderId,
      fineId,
      transactionStatus,
      type: notifType,
    },
    isRead: false,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  // Kirim FCM push ke status bar perangkat praktikan jika token tersedia
  try {
    const userSnap = await db.collection("users").doc(studentId).get();
    const fcmToken =
      userSnap.exists && typeof userSnap.data()?.fcmToken === "string"
        ? userSnap.data().fcmToken
        : null;

    if (fcm && fcmToken) {
      await fcm.send({
        token: fcmToken,
        notification: { title, body },
        data: {
          notificationId: notifRef.id,
          orderId: String(orderId),
          fineId: String(fineId),
          type: notifType,
        },
        android: {
          priority: "high",
          notification: {
            sound: "default",
            channelId: "default",
          },
        },
      });
    }
  } catch (pushErr) {
    console.warn("[PaymentServer] FCM push gagal (fallback Firestore tetap tersimpan):", pushErr.message);
  }
}

/**
 * Perbarui dokumen `paymentTransactions/{orderId}` dan `fines/{fineId}` secara atomik
 * berdasarkan status terverifikasi dari Midtrans (webhook atau Core API status).
 * Catatan SRS 023: TIDAK mengubah status kehadiran di `sessions/{sessionId}/attendance/{studentId}`.
 */
async function applyVerifiedMidtransStatus({
  orderId,
  rawTransactionStatus,
  fraudStatus,
  paymentType,
  settlementTime,
  webhookVerified,
}) {
  const txRef = db.collection("paymentTransactions").doc(orderId);
  const txSnap = await txRef.get();

  if (!txSnap.exists) {
    return { found: false };
  }

  const txData = txSnap.data();
  const fineId = txData.fineId;
  const fineRef = fineId ? db.collection("fines").doc(fineId) : null;

  const mapped = mapMidtransStatus(rawTransactionStatus, fraudStatus);
  const nowField = admin.firestore.FieldValue.serverTimestamp();

  // Jangan menurunkan status jika transaksi ini sudah pernah lunas (idempotent)
  if (txData.transactionStatus === "success" && mapped.transactionStatus !== "success") {
    return {
      found: true,
      orderId,
      fineId,
      transactionStatus: "success",
      fineStatus: "paid",
      paymentType: txData.paymentType || paymentType || null,
      rawGatewayStatus: txData.rawGatewayStatus || rawTransactionStatus,
      alreadyFinal: true,
    };
  }

  let paidAtValue = txData.paidAt || null;
  if (mapped.transactionStatus === "success" && !paidAtValue) {
    if (settlementTime) {
      const parsed = new Date(String(settlementTime).replace(" ", "T") + "+07:00");
      paidAtValue = Number.isNaN(parsed.getTime())
        ? admin.firestore.Timestamp.now()
        : admin.firestore.Timestamp.fromDate(parsed);
    } else {
      paidAtValue = admin.firestore.Timestamp.now();
    }
  }

  const shouldNotify =
    (mapped.transactionStatus === "success" ||
      mapped.transactionStatus === "failed") &&
    txData.notifiedStatus !== mapped.transactionStatus;

  const batch = db.batch();
  const txUpdate = {
    transactionStatus: mapped.transactionStatus,
    status: mapped.legacyStatus,
    rawGatewayStatus: String(rawTransactionStatus || ""),
    webhookVerified: Boolean(txData.webhookVerified || webhookVerified),
    updatedAt: nowField,
  };
  if (paymentType) {
    txUpdate.paymentType = String(paymentType);
  }
  if (mapped.transactionStatus === "success") {
    txUpdate.paidAt = paidAtValue;
  }
  if (shouldNotify) {
    txUpdate.notifiedStatus = mapped.transactionStatus;
  }

  batch.update(txRef, txUpdate);

  if (fineRef) {
    const fineSnap = await fineRef.get();
    if (fineSnap.exists) {
      const fineData = fineSnap.data();
      // Jika denda sudah lunas lewat orderId lain, jangan ditimpa status gagal
      if (fineData.status !== "paid" || mapped.fineStatus === "paid") {
        const fineUpdate = {
          status: mapped.fineStatus,
          latestOrderId: orderId,
          updatedAt: nowField,
        };
        if (mapped.fineStatus === "paid") {
          fineUpdate.paidAt = paidAtValue;
          fineUpdate.pendingExpiresAt = null;
        } else if (mapped.fineStatus === "failed") {
          fineUpdate.pendingExpiresAt = null;
        }
        batch.update(fineRef, fineUpdate);
      }
    }
  }

  await batch.commit();

  if (shouldNotify) {
    await dispatchPaymentNotification({
      studentId: txData.studentId,
      orderId,
      fineId,
      mataKuliah: txData.mataKuliah,
      nominal: txData.nominal,
      transactionStatus: mapped.transactionStatus,
      rawGatewayStatus: rawTransactionStatus,
    }).catch((err) => {
      console.warn("[PaymentServer] Gagal mengirim notifikasi pembayaran:", err.message);
    });
  }

  return {
    found: true,
    orderId,
    fineId,
    transactionStatus: mapped.transactionStatus,
    fineStatus: mapped.fineStatus,
    paymentType: paymentType || txData.paymentType || null,
    rawGatewayStatus: String(rawTransactionStatus || ""),
    webhookVerified: Boolean(txData.webhookVerified || webhookVerified),
  };
}

// ─── Middleware Auth Firebase ID Token ────────────────────────────────────────

async function requireFirebaseAuth(req, res, next) {
  if (!auth || !db) {
    return res.status(503).json({
      ok: false,
      message: `Firebase Admin belum siap: ${firebaseInitError || "cek service-account.json"}`,
    });
  }

  const authHeader = req.headers.authorization || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({
      ok: false,
      message: "Token autentikasi Firebase tidak ditemukan.",
    });
  }

  try {
    const decoded = await auth.verifyIdToken(match[1]);
    req.user = decoded;
    return next();
  } catch (err) {
    return res.status(401).json({
      ok: false,
      message: "Token autentikasi tidak valid atau kedaluwarsa.",
    });
  }
}

// ─── Routes ───────────────────────────────────────────────────────────────────

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    service: "labora-payment-server",
    environment: "sandbox",
    midtransConfigured: Boolean(getMidtransServerKey()),
    firebaseConfigured: Boolean(db && auth),
    firebaseError: firebaseInitError,
  });
});

/**
 * Halaman landing sederhana ketika Midtrans Snap selesai / kembali (untuk WebView).
 */
app.get("/payment-return", (req, res) => {
  const status = String(req.query.transaction_status || "selesai");
  const orderId = String(req.query.order_id || "");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Labora Pembayaran</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #F8F9FA; color: #111827; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { background: #fff; border: 1px solid #E5E7EB; border-radius: 14px; padding: 24px; max-width: 360px; text-align: center; }
    h2 { margin: 0 0 8px; color: #0E6F5C; font-size: 18px; }
    p { margin: 0; color: #6B7280; font-size: 14px; line-height: 1.5; }
    .code { margin-top: 12px; font-size: 12px; color: #475569; background: #F1F5F9; padding: 6px 10px; border-radius: 8px; }
  </style>
</head>
<body>
  <div class="card">
    <h2>Kembali ke Aplikasi Labora</h2>
    <p>Proses di halaman Midtrans (${status}) telah selesai. Silakan tutup layar ini untuk memverifikasi status pembayaran terbaru di aplikasi.</p>
    ${orderId ? `<div class="code">Order ID: ${orderId}</div>` : ""}
  </div>
</body>
</html>`);
});

/**
 * SRS 023: Membuat transaksi baru ke Midtrans Snap Sandbox
 * POST /api/payments/create-transaction
 */
app.post("/api/payments/create-transaction", requireFirebaseAuth, async (req, res) => {
  try {
    const serverKey = getMidtransServerKey();
    if (!serverKey) {
      return res.status(503).json({
        ok: false,
        message:
          "MIDTRANS_SERVER_KEY belum diatur di backend/payment-server/.env.",
      });
    }

    const uid = req.user.uid;
    const fineId = String(req.body?.fineId || "").trim();
    const forceNew = Boolean(req.body?.forceNew);

    if (!fineId) {
      return res.status(400).json({
        ok: false,
        message: "Parameter fineId wajib diisi.",
      });
    }

    const fineRef = db.collection("fines").doc(fineId);
    const fineSnap = await fineRef.get();
    if (!fineSnap.exists) {
      return res.status(404).json({
        ok: false,
        message: "Data tagihan denda tidak ditemukan.",
      });
    }

    const fine = fineSnap.data();
    if (fine.studentId !== uid) {
      return res.status(403).json({
        ok: false,
        message: "Anda tidak berhak membayar tagihan denda milik pengguna lain.",
      });
    }

    if (fine.status === "paid") {
      return res.status(409).json({
        ok: false,
        message: "Tagihan denda ini sudah lunas.",
      });
    }

    // Jika sudah ada transaksi pending dan belum melewati batas 24 jam, gunakan kembali
    if (!forceNew && fine.status === "pending" && fine.latestOrderId) {
      const prevTxSnap = await db
        .collection("paymentTransactions")
        .doc(fine.latestOrderId)
        .get();
      if (prevTxSnap.exists) {
        const prevTx = prevTxSnap.data();
        const prevCreatedMs = prevTx.createdAt?.toMillis?.() ?? 0;
        const prevExpiresMs =
          prevTx.expiresAt?.toMillis?.() ??
          (prevCreatedMs ? prevCreatedMs + PAYMENT_EXPIRY_MS : 0);
        const notExpired = !prevExpiresMs || Date.now() < prevExpiresMs;

        if (
          prevTx.transactionStatus === "pending" &&
          notExpired &&
          typeof prevTx.redirectUrl === "string" &&
          prevTx.redirectUrl.startsWith("http")
        ) {
          return res.json({
            ok: true,
            reused: true,
            orderId: prevTx.orderId,
            snapToken: prevTx.snapToken,
            redirectUrl: prevTx.redirectUrl,
            transactionStatus: "pending",
          });
        }
      }
    }

    const nominal = Math.round(Number(fine.nominal || 0));
    if (!Number.isFinite(nominal) || nominal <= 0) {
      return res.status(400).json({
        ok: false,
        message: "Nominal tagihan denda tidak valid.",
      });
    }

    // Ambil email mahasiswa dari users/{uid}
    const userSnap = await db.collection("users").doc(uid).get();
    const userData = userSnap.exists ? userSnap.data() : {};
    const customerEmail =
      userData.email || req.user.email || "praktikan@labora.local";
    const customerName = fine.nama || userData.nama || "Praktikan Labora";
    const customerNim = fine.nim || userData.nim || "";

    const orderId = generateOrderId(fineId);
    const itemName = `Denda ${fine.mataKuliah || "Praktikum"} P${fine.nomorPraktikum || 1}`.slice(
      0,
      50,
    );

    const protocol = req.headers["x-forwarded-proto"] || req.protocol || "http";
    const host = req.headers["x-forwarded-host"] || req.get("host");
    const returnUrl = `${protocol}://${host}/payment-return`;

    const snapPayload = {
      transaction_details: {
        order_id: orderId,
        gross_amount: nominal,
      },
      item_details: [
        {
          id: fineId.slice(0, 50),
          price: nominal,
          quantity: 1,
          name: itemName,
        },
      ],
      customer_details: {
        first_name: customerName.slice(0, 50),
        email: customerEmail,
        notes: customerNim ? `NIM ${customerNim}` : undefined,
      },
      callbacks: {
        finish: returnUrl,
        error: returnUrl,
        pending: returnUrl,
      },
      expiry: {
        unit: "hours",
        duration: PAYMENT_EXPIRY_HOURS,
      },
    };

    const midtransRes = await fetch(MIDTRANS_SNAP_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: getMidtransAuthHeader(),
      },
      body: JSON.stringify(snapPayload),
    });

    const midtransBody = await midtransRes.json().catch(() => ({}));
    if (!midtransRes.ok || !midtransBody.token || !midtransBody.redirect_url) {
      const gatewayMsg = Array.isArray(midtransBody.error_messages)
        ? midtransBody.error_messages.join(", ")
        : midtransBody.status_message || "Midtrans menolak permintaan transaksi.";
      console.error("[PaymentServer] Midtrans Snap error:", midtransRes.status, midtransBody);
      return res.status(502).json({
        ok: false,
        message: `Gagal membuat transaksi Midtrans Sandbox: ${gatewayMsg}`,
      });
    }

    const nowField = admin.firestore.FieldValue.serverTimestamp();
    const expiresAtTimestamp = admin.firestore.Timestamp.fromMillis(
      Date.now() + PAYMENT_EXPIRY_MS,
    );
    const batch = db.batch();

    // Simpan ke collection paymentTransactions/{orderId} sesuai SRS 023 & F.9
    batch.set(db.collection("paymentTransactions").doc(orderId), {
      orderId,
      fineId,
      studentId: uid,
      nama: customerName,
      nim: customerNim,
      sessionId: fine.sessionId || "",
      classId: fine.classId || "",
      mataKuliah: fine.mataKuliah || "Praktikum",
      nomorPraktikum: Number(fine.nomorPraktikum || 1),
      namaPraktikum: fine.namaPraktikum || "Sesi Praktikum",
      ruang: fine.ruang || "",
      nominal,
      snapToken: midtransBody.token,
      redirectUrl: midtransBody.redirect_url,
      paymentType: null,
      transactionStatus: "pending",
      status: "pending",
      rawGatewayStatus: "initiated",
      webhookVerified: false,
      expiresAt: expiresAtTimestamp,
      reminder12hSent: false,
      paidAt: null,
      createdAt: nowField,
      updatedAt: nowField,
    });

    batch.update(fineRef, {
      status: "pending",
      latestOrderId: orderId,
      pendingExpiresAt: expiresAtTimestamp,
      updatedAt: nowField,
    });

    await batch.commit();

    return res.json({
      ok: true,
      reused: false,
      orderId,
      snapToken: midtransBody.token,
      redirectUrl: midtransBody.redirect_url,
      transactionStatus: "pending",
    });
  } catch (err) {
    console.error("[PaymentServer] create-transaction error:", err);
    return res.status(500).json({
      ok: false,
      message: err instanceof Error ? err.message : "Terjadi kesalahan server.",
    });
  }
});

/**
 * SRS 023: Webhook Midtrans Sandbox
 * POST /api/payments/webhook
 * Memverifikasi signature_key Midtrans lalu memperbarui `paymentTransactions` dan `fines`.
 */
app.post("/api/payments/webhook", async (req, res) => {
  try {
    if (!db) {
      return res.status(503).json({
        ok: false,
        message: "Firebase Admin belum siap.",
      });
    }

    const payload = req.body || {};
    const {
      order_id,
      status_code,
      gross_amount,
      signature_key,
      transaction_status,
      fraud_status,
      payment_type,
      settlement_time,
    } = payload;

    if (!order_id || !status_code || !gross_amount || !signature_key) {
      return res.status(400).json({
        ok: false,
        message: "Payload webhook Midtrans tidak lengkap.",
      });
    }

    const isValid = verifyMidtransSignature({
      order_id,
      status_code,
      gross_amount,
      signature_key,
    });

    if (!isValid) {
      console.warn("[PaymentServer] Signature webhook Midtrans TIDAK VALID untuk order:", order_id);
      return res.status(403).json({
        ok: false,
        message: "Invalid signature_key.",
      });
    }

    const result = await applyVerifiedMidtransStatus({
      orderId: String(order_id),
      rawTransactionStatus: transaction_status,
      fraudStatus: fraud_status,
      paymentType: payment_type,
      settlementTime: settlement_time,
      webhookVerified: true,
    });

    if (!result.found) {
      // Midtrans kadang mengirim test notification dari Dashboard
      console.log("[PaymentServer] Webhook diterima untuk orderId tidak dikenal:", order_id);
      return res.status(200).json({ ok: true, ignored: true });
    }

    console.log(
      `[PaymentServer] Webhook terverifikasi: order=${order_id} -> tx=${result.transactionStatus}, fine=${result.fineStatus}`,
    );

    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    console.error("[PaymentServer] webhook error:", err);
    return res.status(500).json({
      ok: false,
      message: "Gagal memproses webhook Midtrans.",
    });
  }
});

/**
 * Verifikasi status transaksi langsung dari Backend ke Midtrans Core API Sandbox
 * GET /api/payments/status/:orderId
 * Digunakan saat praktikan menutup halaman Snap atau menekan tombol "Cek Status".
 */
app.get("/api/payments/status/:orderId", requireFirebaseAuth, async (req, res) => {
  try {
    const orderId = String(req.params.orderId || "").trim();
    if (!orderId) {
      return res.status(400).json({
        ok: false,
        message: "orderId wajib diisi.",
      });
    }

    const txRef = db.collection("paymentTransactions").doc(orderId);
    const txSnap = await txRef.get();
    if (!txSnap.exists) {
      return res.status(404).json({
        ok: false,
        message: "Transaksi pembayaran tidak ditemukan.",
      });
    }

    const txData = txSnap.data();
    if (txData.studentId !== req.user.uid) {
      return res.status(403).json({
        ok: false,
        message: "Anda tidak berhak memeriksa transaksi ini.",
      });
    }

    // Jika sudah lunas terverifikasi, langsung kembalikan status terbaru
    if (txData.transactionStatus === "success") {
      return res.json({
        ok: true,
        orderId,
        fineId: txData.fineId,
        transactionStatus: "success",
        fineStatus: "paid",
        paymentType: txData.paymentType || null,
        rawGatewayStatus: txData.rawGatewayStatus || "settlement",
      });
    }

    // Cek status otoritatif ke Midtrans Sandbox API dari sisi server
    const midtransRes = await fetch(
      `${MIDTRANS_CORE_BASE_URL}/${encodeURIComponent(orderId)}/status`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: getMidtransAuthHeader(),
        },
      },
    );

    const midtransBody = await midtransRes.json().catch(() => ({}));

    // 404 dari Midtrans berarti praktikan menutup halaman Snap sebelum memilih metode bayar
    if (midtransRes.status === 404 || midtransBody.status_code === "404") {
      const createdMs = txData.createdAt?.toMillis?.() ?? 0;
      const expiresMs =
        txData.expiresAt?.toMillis?.() ??
        (createdMs ? createdMs + PAYMENT_EXPIRY_MS : 0);

      if (expiresMs && Date.now() >= expiresMs) {
        const expiredResult = await applyVerifiedMidtransStatus({
          orderId,
          rawTransactionStatus: "expire",
          fraudStatus: "",
          paymentType: txData.paymentType || null,
          settlementTime: null,
          webhookVerified: true,
        });
        return res.json({ ok: true, ...expiredResult });
      }

      return res.json({
        ok: true,
        orderId,
        fineId: txData.fineId,
        transactionStatus: txData.transactionStatus || "pending",
        fineStatus: "pending",
        paymentType: null,
        rawGatewayStatus: "awaiting_method",
        message:
          "Pembayaran belum diselesaikan. Silakan lanjutkan pembayaran sebelum batas waktu 24 jam berakhir.",
      });
    }

    if (!midtransRes.ok || !midtransBody.transaction_status) {
      return res.status(502).json({
        ok: false,
        message:
          midtransBody.status_message ||
          "Gagal memverifikasi status transaksi ke Midtrans Sandbox.",
      });
    }

    const result = await applyVerifiedMidtransStatus({
      orderId,
      rawTransactionStatus: midtransBody.transaction_status,
      fraudStatus: midtransBody.fraud_status,
      paymentType: midtransBody.payment_type,
      settlementTime: midtransBody.settlement_time,
      webhookVerified: true,
    });

    return res.json({ ok: true, ...result });
  } catch (err) {
    console.error("[PaymentServer] status check error:", err);
    return res.status(500).json({
      ok: false,
      message: err instanceof Error ? err.message : "Gagal memeriksa status pembayaran.",
    });
  }
});

/**
 * Kirim notifikasi pengingat pembayaran tepat 1 kali setelah 12 jam pending (In-App + FCM).
 */
async function dispatchPayment12hReminder({
  studentId,
  orderId,
  fineId,
  mataKuliah,
  nominal,
}) {
  if (!db || !studentId) return;

  const title = "Pengingat Pembayaran Denda";
  const courseLabel = mataKuliah || "Praktikum";
  const formattedAmount = formatRupiah(nominal);
  const body = `Pembayaran denda ${courseLabel} sebesar ${formattedAmount} telah menunggu 12 jam. Segera selesaikan sebelum batas waktu 24 jam berakhir.`;

  const notifRef = db.collection("notifications").doc();
  await notifRef.set({
    recipientUid: studentId,
    recipientRole: "praktikan",
    title,
    body,
    type: "payment_reminder",
    data: {
      orderId,
      fineId,
      type: "payment_reminder",
    },
    isRead: false,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  try {
    const userSnap = await db.collection("users").doc(studentId).get();
    const fcmToken =
      userSnap.exists && typeof userSnap.data()?.fcmToken === "string"
        ? userSnap.data().fcmToken
        : null;

    if (fcm && fcmToken) {
      await fcm.send({
        token: fcmToken,
        notification: { title, body },
        data: {
          notificationId: notifRef.id,
          orderId: String(orderId),
          fineId: String(fineId),
          type: "payment_reminder",
        },
        android: {
          priority: "high",
          notification: {
            sound: "default",
            channelId: "default",
          },
        },
      });
    }
  } catch (pushErr) {
    console.warn("[PaymentServer] FCM reminder 12 jam gagal:", pushErr.message);
  }
}

/**
 * Scheduler latar belakang (berjalan tiap 15 detik):
 * 1. Memverifikasi status transaksi pending ke Midtrans Core API sebagai fallback webhook
 *    sehingga pembayaran lunas/gagal langsung tersinkronisasi real-time & memicu FCM.
 * 2. Menandai transaksi kedaluwarsa (`failed`) secara otomatis saat melewati 24 jam belum dibayar.
 * 3. Mengirim notifikasi pengingat 1x saat transaksi pending melewati 12 jam (In-App + FCM).
 */
let lifecycleRunning = false;
async function runPendingPaymentLifecycleCheck() {
  if (!db || lifecycleRunning) return;
  lifecycleRunning = true;

  try {
    const snap = await db
      .collection("paymentTransactions")
      .where("transactionStatus", "==", "pending")
      .get();

    const nowMs = Date.now();
    const hasServerKey = Boolean(getMidtransServerKey());

    for (const docSnap of snap.docs) {
      const tx = docSnap.data();
      const orderId = tx.orderId || docSnap.id;
      const createdMs = tx.createdAt?.toMillis?.() ?? 0;
      if (!createdMs) continue;

      const expiresMs =
        tx.expiresAt?.toMillis?.() ?? createdMs + PAYMENT_EXPIRY_MS;

      // 1. Verifikasi status terbaru ke Midtrans Core API (fallback otomatis selain webhook)
      if (hasServerKey) {
        try {
          const mtRes = await fetch(
            `${MIDTRANS_CORE_BASE_URL}/${encodeURIComponent(orderId)}/status`,
            {
              method: "GET",
              headers: {
                Accept: "application/json",
                Authorization: getMidtransAuthHeader(),
              },
            },
          );
          const mtBody = await mtRes.json().catch(() => ({}));

          if (mtRes.ok && mtBody.transaction_status) {
            const mapped = mapMidtransStatus(
              mtBody.transaction_status,
              mtBody.fraud_status,
            );

            if (
              mapped.transactionStatus === "success" ||
              mapped.transactionStatus === "failed"
            ) {
              await applyVerifiedMidtransStatus({
                orderId,
                rawTransactionStatus: mtBody.transaction_status,
                fraudStatus: mtBody.fraud_status || "",
                paymentType: mtBody.payment_type || tx.paymentType || null,
                settlementTime: mtBody.settlement_time || null,
                webhookVerified: true,
              });
              console.log(
                `[PaymentServer] Sinkronisasi otomatis Midtrans: order=${orderId} -> ${mtBody.transaction_status} (${mapped.transactionStatus})`,
              );
              continue;
            }
          }
        } catch (syncErr) {
          console.warn(
            `[PaymentServer] Gagal cek status otomatis Midtrans untuk order ${orderId}:`,
            syncErr.message,
          );
        }
      }

      // 2. Sudah lewat 24 jam & belum lunas -> tandai kedaluwarsa (`failed`) + kirim notif
      if (nowMs >= expiresMs) {
        try {
          await applyVerifiedMidtransStatus({
            orderId,
            rawTransactionStatus: "expire",
            fraudStatus: "",
            paymentType: tx.paymentType || null,
            settlementTime: null,
            webhookVerified: true,
          });
          console.log(
            `[PaymentServer] Lifecycle 24 jam: order=${orderId} -> expire (failed)`,
          );
        } catch (expErr) {
          console.warn(
            `[PaymentServer] Gagal memproses expiry order ${orderId}:`,
            expErr.message,
          );
        }
        continue;
      }

      // 3. Sudah 12 jam (tapi belum 24 jam) & belum pernah diingatkan -> kirim notif 1x
      if (nowMs - createdMs >= PAYMENT_REMINDER_MS && !tx.reminder12hSent) {
        try {
          await docSnap.ref.update({
            reminder12hSent: true,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
          await dispatchPayment12hReminder({
            studentId: tx.studentId,
            orderId,
            fineId: tx.fineId,
            mataKuliah: tx.mataKuliah,
            nominal: tx.nominal,
          });
          console.log(
            `[PaymentServer] Pengingat 12 jam terkirim untuk order=${orderId}`,
          );
        } catch (remErr) {
          console.warn(
            `[PaymentServer] Gagal mengirim pengingat 12 jam order ${orderId}:`,
            remErr.message,
          );
        }
      }
    }
  } catch (err) {
    console.warn("[PaymentServer] Lifecycle check error:", err.message);
  } finally {
    lifecycleRunning = false;
  }
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`[PaymentServer] Berjalan di http://0.0.0.0:${PORT} (Midtrans Sandbox)`);
  console.log(`[PaymentServer] Health check: http://localhost:${PORT}/health`);
  void runPendingPaymentLifecycleCheck();
  setInterval(() => {
    void runPendingPaymentLifecycleCheck();
  }, LIFECYCLE_CHECK_INTERVAL_MS);
});
