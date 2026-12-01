import {
  collection,
  onSnapshot,
  query,
  where,
} from "@react-native-firebase/firestore";
import Constants from "expo-constants";
import { Platform } from "react-native";

import { auth, db } from "../lib/firebase";
import type {
  FineRecord,
  NormalizedPaymentStatus,
  PaymentTransaction,
  PaymentTransactionStatus,
} from "../types";
import { mapFine } from "./fineService";

type Listener<T> = (data: T) => void;
type ErrorListener = (error: Error) => void;

export interface CreatePaymentTransactionResponse {
  ok: true;
  reused?: boolean;
  orderId: string;
  snapToken: string;
  redirectUrl: string;
  transactionStatus: NormalizedPaymentStatus;
}

export interface SyncPaymentStatusResponse {
  ok: true;
  orderId: string;
  fineId?: string;
  transactionStatus: NormalizedPaymentStatus;
  fineStatus?: FineRecord["status"];
  paymentType?: string | null;
  rawGatewayStatus?: string | null;
  webhookVerified?: boolean;
  message?: string;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function toDate(value: unknown): Date | null {
  if (value && typeof (value as { toDate?: unknown }).toDate === "function") {
    return (value as { toDate: () => Date }).toDate();
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }
  return null;
}

function normalizeTransactionStatus(
  rawTransactionStatus: unknown,
  rawLegacyStatus: unknown,
): NormalizedPaymentStatus {
  const tx = readString(rawTransactionStatus).toLowerCase();
  if (tx === "success" || tx === "paid") return "success";
  if (tx === "failed" || tx === "expired") return "failed";
  if (tx === "pending") return "pending";

  const legacy = readString(rawLegacyStatus).toLowerCase();
  if (legacy === "paid" || legacy === "success") return "success";
  if (legacy === "failed" || legacy === "expired") return "failed";
  return "pending";
}

export function mapPaymentTransaction(
  id: string,
  data: Record<string, unknown>,
): PaymentTransaction {
  const transactionStatus = normalizeTransactionStatus(
    data.transactionStatus,
    data.status,
  );
  const rawStatus = readString(data.status).toLowerCase();
  const status = (
    ["pending", "paid", "success", "failed", "expired"].includes(rawStatus)
      ? rawStatus
      : transactionStatus === "success"
        ? "paid"
        : transactionStatus
  ) as PaymentTransactionStatus;

  return {
    orderId: readString(data.orderId) || id,
    fineId: readString(data.fineId),
    studentId: readString(data.studentId),
    nama: readString(data.nama) || undefined,
    nim: readString(data.nim) || undefined,
    sessionId: readString(data.sessionId),
    classId: readString(data.classId) || undefined,
    mataKuliah: readString(data.mataKuliah) || undefined,
    nomorPraktikum:
      typeof data.nomorPraktikum === "number" ? data.nomorPraktikum : undefined,
    namaPraktikum: readString(data.namaPraktikum) || undefined,
    ruang: readString(data.ruang) || undefined,
    nominal: readNumber(data.nominal),
    snapToken: readString(data.snapToken) || null,
    redirectUrl: readString(data.redirectUrl) || null,
    paymentType: readString(data.paymentType) || null,
    transactionStatus,
    status,
    rawGatewayStatus: readString(data.rawGatewayStatus) || null,
    webhookVerified: Boolean(data.webhookVerified),
    expiresAt: toDate(data.expiresAt),
    reminder12hSent: Boolean(data.reminder12hSent),
    paidAt: toDate(data.paidAt),
    createdAt: toDate(data.createdAt),
    updatedAt: toDate(data.updatedAt),
  };
}

/**
 * Resolve URL publik backend pembayaran Midtrans (BUKAN secret key).
 * Urutan prioritas:
 * 1. `EXPO_PUBLIC_PAYMENT_API_URL` di `.env.local` (misal URL ngrok / server deploy)
 * 2. IP host Metro bundler saat development (`http://<ip-laptop>:4000`)
 * 3. `http://10.0.2.2:4000` (Android Emulator) atau `http://localhost:4000`
 */
export function getPaymentBackendUrl(): string {
  const envUrl = (process.env.EXPO_PUBLIC_PAYMENT_API_URL ?? "").trim();
  if (envUrl) {
    return envUrl.replace(/\/+$/, "");
  }

  const hostUri =
    Constants.expoConfig?.hostUri ??
    (Constants as { manifest2?: { extra?: { expoClient?: { hostUri?: string } } } })
      .manifest2?.extra?.expoClient?.hostUri ??
    "";

  if (hostUri) {
    const host = hostUri.split(":")[0];
    if (host && host !== "127.0.0.1" && host !== "localhost") {
      return `http://${host}:4000`;
    }
  }

  if (Platform.OS === "android") {
    return "http://10.0.2.2:4000";
  }

  return "http://localhost:4000";
}

async function getFirebaseIdToken(): Promise<string> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error("Sesi login tidak valid. Silakan masuk kembali.");
  }
  return currentUser.getIdToken();
}

/**
 * Pantau daftar tagihan denda milik praktikan secara real-time dari `fines` (SRS 023).
 */
export function subscribeStudentFines(
  studentId: string,
  onData: Listener<FineRecord[]>,
  onError?: ErrorListener,
): () => void {
  if (!studentId) {
    onData([]);
    return () => undefined;
  }

  const q = query(collection(db, "fines"), where("studentId", "==", studentId));

  return onSnapshot(
    q,
    (snapshot) => {
      const records = snapshot.docs.map((docSnap) =>
        mapFine(docSnap.id, docSnap.data() as Record<string, unknown>),
      );

      records.sort((a, b) => {
        const timeA = a.createdAt?.getTime() ?? a.waktuHadir?.getTime() ?? 0;
        const timeB = b.createdAt?.getTime() ?? b.waktuHadir?.getTime() ?? 0;
        return timeB - timeA;
      });

      onData(records);
    },
    (error) => onError?.(error),
  );
}

/**
 * Pantau riwayat transaksi pembayaran praktikan secara real-time dari `paymentTransactions` (SRS 024).
 */
export function subscribeStudentPaymentTransactions(
  studentId: string,
  onData: Listener<PaymentTransaction[]>,
  onError?: ErrorListener,
): () => void {
  if (!studentId) {
    onData([]);
    return () => undefined;
  }

  const q = query(
    collection(db, "paymentTransactions"),
    where("studentId", "==", studentId),
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const records = snapshot.docs.map((docSnap) =>
        mapPaymentTransaction(
          docSnap.id,
          docSnap.data() as Record<string, unknown>,
        ),
      );

      records.sort((a, b) => {
        const timeA = a.createdAt?.getTime() ?? a.paidAt?.getTime() ?? 0;
        const timeB = b.createdAt?.getTime() ?? b.paidAt?.getTime() ?? 0;
        return timeB - timeA;
      });

      onData(records);
    },
    (error) => onError?.(error),
  );
}

/**
 * Meminta backend membuat transaksi Midtrans Snap Sandbox untuk 1 tagihan denda (SRS 023).
 * Tidak ada secret key Midtrans di sisi aplikasi React Native.
 */
export async function createFinePaymentTransaction(
  fineId: string,
  options?: { forceNew?: boolean },
): Promise<CreatePaymentTransactionResponse> {
  const backendUrl = getPaymentBackendUrl();
  const idToken = await getFirebaseIdToken();

  let response: Response;
  try {
    response = await fetch(`${backendUrl}/api/payments/create-transaction`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        fineId,
        forceNew: Boolean(options?.forceNew),
      }),
    });
  } catch (err) {
    console.warn(`[paymentService] Gagal terhubung ke ${backendUrl}:`, err);
    throw new Error(
      "Layanan pembayaran sedang tidak dapat dijangkau. Periksa koneksi internet atau coba beberapa saat lagi.",
    );
  }

  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;

  if (!response.ok || !data.ok || typeof data.redirectUrl !== "string") {
    const serverMsg =
      typeof data.message === "string" && data.message
        ? data.message
        : `Gagal membuat transaksi pembayaran (HTTP ${response.status}).`;
    throw new Error(serverMsg);
  }

  return {
    ok: true,
    reused: Boolean(data.reused),
    orderId: String(data.orderId),
    snapToken: String(data.snapToken ?? ""),
    redirectUrl: data.redirectUrl,
    transactionStatus: normalizeTransactionStatus(
      data.transactionStatus,
      "pending",
    ),
  };
}

/**
 * Meminta backend memverifikasi status pembayaran terbaru langsung ke Midtrans Sandbox API
 * dan memperbarui Firestore secara otoritatif (SRS 023).
 */
export async function syncPaymentTransactionStatus(
  orderId: string,
): Promise<SyncPaymentStatusResponse> {
  const backendUrl = getPaymentBackendUrl();
  const idToken = await getFirebaseIdToken();

  let response: Response;
  try {
    response = await fetch(
      `${backendUrl}/api/payments/status/${encodeURIComponent(orderId)}`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${idToken}`,
        },
      },
    );
  } catch (err) {
    console.warn(`[paymentService] Gagal verifikasi status ke ${backendUrl}:`, err);
    throw new Error(
      "Status pembayaran belum dapat diperiksa saat ini. Periksa koneksi internet atau coba beberapa saat lagi.",
    );
  }

  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;

  if (!response.ok || !data.ok) {
    const serverMsg =
      typeof data.message === "string" && data.message
        ? data.message
        : `Verifikasi status gagal (HTTP ${response.status}).`;
    throw new Error(serverMsg);
  }

  return {
    ok: true,
    orderId: String(data.orderId ?? orderId),
    fineId: typeof data.fineId === "string" ? data.fineId : undefined,
    transactionStatus: normalizeTransactionStatus(
      data.transactionStatus,
      data.status,
    ),
    fineStatus:
      typeof data.fineStatus === "string"
        ? (data.fineStatus as FineRecord["status"])
        : undefined,
    paymentType:
      typeof data.paymentType === "string" ? data.paymentType : null,
    rawGatewayStatus:
      typeof data.rawGatewayStatus === "string" ? data.rawGatewayStatus : null,
    webhookVerified: Boolean(data.webhookVerified),
    message: typeof data.message === "string" ? data.message : undefined,
  };
}

export function formatPaymentMethodLabel(paymentType?: string | null): string {
  if (!paymentType) return "Pembayaran Online";
  const normalized = paymentType.toLowerCase();
  const map: Record<string, string> = {
    bank_transfer: "Transfer Bank (VA)",
    echannel: "Mandiri Bill",
    qris: "QRIS",
    gopay: "GoPay",
    shopeepay: "ShopeePay",
    credit_card: "Kartu Kredit / Debit",
    cstore: "Gerai Retail",
    bca_klikpay: "BCA KlikPay",
    akulaku: "Akulaku",
  };
  return map[normalized] ?? paymentType.replace(/_/g, " ").toUpperCase();
}
