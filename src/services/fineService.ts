import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  Timestamp,
} from "@react-native-firebase/firestore";

import { db } from "../lib/firebase";
import type { FineRecord, FineStatus } from "../types";
import { notifyFineCreated } from "./notificationService";
import type { SessionWithMeta } from "./sessionService";

export const FINE_DEFAULTS = {
  gracePeriodMinutes: 15,
  fineAmount: 10000,
} as const;

export interface LatenessResult {
  /** Selisih menit antara waktu presensi dan jam mulai sesi (minimal 0). */
  lateMinutes: number;
  /** True bila keterlambatan melewati grace period. */
  isLate: boolean;
  gracePeriodMinutes: number;
}

export function resolveGracePeriodMinutes(value?: number | null): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return FINE_DEFAULTS.gracePeriodMinutes;
}

export function resolveFineAmount(value?: number | null): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return FINE_DEFAULTS.fineAmount;
}

/**
 * Hitung keterlambatan praktikan terhadap waktu mulai sesi dibuka oleh Asprak (`openedAt`) (SRS 020).
 * Denda hanya berlaku bila `lateMinutes` melewati `gracePeriodMinutes`.
 */
export function computeLateness(
  waktuHadir: Date,
  sessionStartTime: Date,
  gracePeriodMinutes: number = FINE_DEFAULTS.gracePeriodMinutes,
): LatenessResult {
  const grace = resolveGracePeriodMinutes(gracePeriodMinutes);
  const diffMs = waktuHadir.getTime() - sessionStartTime.getTime();
  const isLate = diffMs > grace * 60000;
  const lateMinutes =
    diffMs <= 0
      ? 0
      : isLate
        ? Math.max(grace + 1, Math.ceil(diffMs / 60000))
        : Math.floor(diffMs / 60000);
  return {
    lateMinutes,
    isLate,
    gracePeriodMinutes: grace,
  };
}

export function fineDocumentId(sessionId: string, studentId: string): string {
  return `${sessionId}_${studentId}`;
}

export function fineRef(sessionId: string, studentId: string) {
  return doc(db, "fines", fineDocumentId(sessionId, studentId));
}

export function mapFine(id: string, data: Record<string, unknown>): FineRecord {
  const readString = (value: unknown) =>
    typeof value === "string" ? value : "";
  const readNumber = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;
  const toDate = (value: unknown): Date | null => {
    if (value && typeof (value as { toDate?: unknown }).toDate === "function") {
      return (value as { toDate: () => Date }).toDate();
    }
    return null;
  };
  const status = readString(data.status);

  return {
    fineId: readString(data.fineId) || id,
    studentId: readString(data.studentId),
    nama: readString(data.nama),
    nim: readString(data.nim),
    sessionId: readString(data.sessionId),
    classId: readString(data.classId),
    kodeKelas: readString(data.kodeKelas),
    mataKuliah: readString(data.mataKuliah),
    nomorPraktikum: readNumber(data.nomorPraktikum),
    namaPraktikum: readString(data.namaPraktikum),
    ruang: readString(data.ruang),
    labId: readString(data.labId),
    waktuHadir: toDate(data.waktuHadir),
    lateMinutes: readNumber(data.lateMinutes),
    gracePeriodMinutes: readNumber(data.gracePeriodMinutes),
    nominal: readNumber(data.nominal),
    status: (["unpaid", "pending", "paid", "failed"].includes(status)
      ? status
      : "unpaid") as FineStatus,
    latestOrderId: readString(data.latestOrderId) || null,
    pendingExpiresAt: toDate(data.pendingExpiresAt),
    paidAt: toDate(data.paidAt),
    createdAt: toDate(data.createdAt),
    updatedAt: toDate(data.updatedAt),
  };
}

export interface CreateLateFineParams {
  session: SessionWithMeta;
  studentId: string;
  nama: string;
  nim: string;
  waktuHadir: Date;
  lateMinutes: number;
  gracePeriodMinutes: number;
}

/**
 * Buat tagihan denda keterlambatan dengan ID deterministik
 * `fines/{sessionId}_{studentId}` sehingga maksimal satu denda per sesi/praktikan.
 * Denda yang sudah lunas tidak akan ditimpa.
 */
export async function createLateFine(
  params: CreateLateFineParams,
): Promise<string> {
  const {
    session,
    studentId,
    nama,
    nim,
    waktuHadir,
    lateMinutes,
    gracePeriodMinutes,
  } = params;
  const id = fineDocumentId(session.id, studentId);
  const nominal = resolveFineAmount(session.fineAmount);
  const reference = doc(db, "fines", id);

  // Periksa dulu apakah dokumen denda sudah ada agar denda yang sudah lunas
  // atau tercatat tidak pernah ditimpa. Bila `getDoc` gagal (misal rule server
  // belum membuka `get` untuk `resource == null`), lanjutkan ke `setDoc`
  // (operasi `create`); rule `allow update: if isAslab()` tetap mencegah
  // praktikan menimpa dokumen yang sudah ada.
  try {
    const existing = await getDoc(reference);
    if (existing.exists()) {
      return id;
    }
  } catch {
    // Lanjut ke create via `setDoc`.
  }

  const safeWaktuHadir =
    waktuHadir instanceof Date && !Number.isNaN(waktuHadir.getTime())
      ? waktuHadir
      : new Date();
  const safeLateMinutes =
    typeof lateMinutes === "number" && Number.isFinite(lateMinutes)
      ? Math.max(0, Math.floor(lateMinutes))
      : 0;
  const safeGraceMinutes = resolveGracePeriodMinutes(gracePeriodMinutes);

  try {
    await setDoc(reference, {
      fineId: id,
      studentId,
      nama: nama.trim() || "Praktikan",
      nim: nim.trim() || "—",
      sessionId: session.id,
      classId: session.classId,
      kodeKelas: session.kelas.namaKelas || "—",
      mataKuliah: session.practicum.mataKuliah || "Mata Kuliah",
      nomorPraktikum:
        typeof session.practicum.nomorPraktikum === "number" &&
        Number.isFinite(session.practicum.nomorPraktikum)
          ? session.practicum.nomorPraktikum
          : 1,
      namaPraktikum: session.practicum.namaPraktikum || "Praktikum",
      ruang: session.ruang || "—",
      labId: session.labId ?? "",
      waktuHadir: Timestamp.fromDate(safeWaktuHadir),
      lateMinutes: safeLateMinutes,
      gracePeriodMinutes: safeGraceMinutes,
      nominal,
      status: "unpaid",
      latestOrderId: null,
      paidAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    // Jika gagal akibat race condition karena dokumen baru saja dibuat, cek
    // ulang keberadaan dokumen agar panggilan tetap idempoten.
    try {
      const afterCheck = await getDoc(reference);
      if (afterCheck.exists()) {
        return id;
      }
    } catch {
      // Abaikan error pengecekan ulang dan lempar error asli `setDoc`.
    }
    throw error;
  }

  void notifyFineCreated({
    fineId: id,
    studentId,
    sessionId: session.id,
    mataKuliah: session.practicum.mataKuliah,
    nomorPraktikum: session.practicum.nomorPraktikum,
    namaPraktikum: session.practicum.namaPraktikum,
    lateMinutes: safeLateMinutes,
    nominal,
  }).catch((err) => {
    console.warn("[fineService] notifyFineCreated error:", err);
  });

  return id;
}
