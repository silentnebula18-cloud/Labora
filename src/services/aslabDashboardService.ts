import {
  collection,
  onSnapshot,
  type Unsubscribe,
} from "@react-native-firebase/firestore";

import { db } from "../lib/firebase";
import type {
  ClassRecord,
  FineRecord,
  Laboratory,
  PaymentTransaction,
  PaymentTransactionStatus,
  SessionStatus,
} from "../types";
import { mapFine } from "./fineService";
import { mapLaboratory } from "./laboratoryService";

// ─── Tipe Publik ──────────────────────────────────────────────────────────────

export type DashboardPeriod = "day" | "week" | "month";

export interface PeriodRange {
  period: DashboardPeriod;
  /** Awal periode dalam WIB (inklusif). */
  start: Date;
  /** Akhir periode dalam WIB (eksklusif). */
  end: Date;
  label: string;
}

export type ClassActivityStatus = "ongoing" | "scheduled" | "none";

export interface DashboardSession {
  id: string;
  scheduleId: string;
  classId: string;
  mataKuliah: string;
  kodeKelas: string;
  nomorPraktikum: number;
  namaPraktikum: string;
  tanggal: Date;
  jamMulai: Date;
  jamSelesai: Date;
  ruang: string;
  labId?: string;
  status: SessionStatus;
}

export interface DashboardClassSummary {
  id: string;
  mataKuliah: string;
  kodeKelas: string;
  ruang?: string;
  labId?: string;
  memberCount: number;
  assistantCount: number;
  activityStatus: ClassActivityStatus;
  ongoingCount: number;
  upcomingCount: number;
  currentSession: DashboardSession | null;
  nextSession: DashboardSession | null;
}

export interface DashboardFinanceSummary {
  totalFines: number;
  totalPaid: number;
  totalUnpaid: number;
  paidCount: number;
  unpaidCount: number;
  fines: FineRecord[];
  totalTransactions: number;
  totalPaidTransactions: number;
  transactionCount: number;
  paidTransactionCount: number;
  transactions: PaymentTransaction[];
}

export interface AslabDashboardData {
  period: DashboardPeriod;
  range: PeriodRange;
  generatedAt: Date;
  classes: DashboardClassSummary[];
  totalClasses: number;
  totalLaboratories: number;
  totalStudents: number;
  totalAssistants: number;
  laboratories: Laboratory[];
  ongoingSessions: DashboardSession[];
  upcomingSessions: DashboardSession[];
  historySessions: DashboardSession[];
  finance: DashboardFinanceSummary;
  warnings: string[];
}

// ─── Rentang Periode WIB (UTC+7) ──────────────────────────────────────────────

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const PERIOD_LABEL: Record<DashboardPeriod, string> = {
  day: "Hari Ini",
  week: "Minggu Ini",
  month: "Bulan Ini",
};

/**
 * Hitung rentang periode berdasarkan zona waktu WIB (UTC+7), terlepas dari
 * zona waktu perangkat. Minggu dimulai pada hari Senin pukul 00.00 WIB.
 */
export function getPeriodRange(
  period: DashboardPeriod,
  now: Date = new Date(),
): PeriodRange {
  const wib = new Date(now.getTime() + WIB_OFFSET_MS);
  const year = wib.getUTCFullYear();
  const month = wib.getUTCMonth();
  const date = wib.getUTCDate();

  let startWibMs: number;
  let endWibMs: number;

  if (period === "day") {
    startWibMs = Date.UTC(year, month, date);
    endWibMs = startWibMs + DAY_MS;
  } else if (period === "week") {
    const dayOfWeek = wib.getUTCDay(); // 0 = Minggu, 1 = Senin
    const diffToMonday = (dayOfWeek + 6) % 7;
    startWibMs = Date.UTC(year, month, date - diffToMonday);
    endWibMs = startWibMs + 7 * DAY_MS;
  } else {
    startWibMs = Date.UTC(year, month, 1);
    endWibMs = Date.UTC(year, month + 1, 1);
  }

  return {
    period,
    start: new Date(startWibMs - WIB_OFFSET_MS),
    end: new Date(endWibMs - WIB_OFFSET_MS),
    label: PERIOD_LABEL[period],
  };
}

export function getPeriodLabel(period: DashboardPeriod): string {
  return PERIOD_LABEL[period];
}

// ─── Helper Parsing Firestore ─────────────────────────────────────────────────

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function toDate(value: unknown): Date | null {
  if (value && typeof (value as { toDate?: unknown }).toDate === "function") {
    return (value as { toDate: () => Date }).toDate();
  }
  if (value instanceof Date) return value;
  return null;
}

function parseScheduleDate(value: unknown): Date {
  const asDate = toDate(value);
  if (asDate) return asDate;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const parsed = new Date(`${value.trim()}T00:00:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function parseScheduleTime(
  value: unknown,
  baseDate: Date,
  fallbackHours: number,
  fallbackMinutes: number,
): Date {
  const asDate = toDate(value);
  if (asDate) return asDate;
  const result = new Date(baseDate);
  if (typeof value === "string" && /^\d{2}:\d{2}$/.test(value.trim())) {
    const [hours, minutes] = value.trim().split(":").map(Number);
    result.setHours(hours, minutes, 0, 0);
    return result;
  }
  result.setHours(fallbackHours, fallbackMinutes, 0, 0);
  return result;
}

function normalizeSessionStatus(value: unknown): SessionStatus {
  if (value === "open" || value === "closed" || value === "scheduled") {
    return value;
  }
  if (value === "dibuka") return "open";
  if (value === "ditutup") return "closed";
  return "scheduled";
}

function mapClassRecord(
  id: string,
  data: Record<string, unknown>,
): ClassRecord {
  const readOptionalNumber = (value: unknown): number | undefined => {
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  };

  return {
    id,
    mataKuliah: readString(data.mataKuliah),
    kodeKelas: readString(data.kodeKelas),
    assistants: readStringList(data.assistants),
    createdBy: readString(data.createdBy),
    createdAt: toDate(data.createdAt),
    memberIds: readStringList(data.memberIds),
    labId: readString(data.labId) || undefined,
    ruang: readString(data.ruang) || undefined,
    gracePeriodMinutes: readOptionalNumber(data.gracePeriodMinutes),
    fineAmount: readOptionalNumber(data.fineAmount),
  };
}

interface RawSchedule {
  id: string;
  classId: string;
  mataKuliah: string;
  kodeKelas: string;
  nomorPraktikum: number;
  namaPraktikum: string;
  tanggal: Date;
  jamMulai: Date;
  jamSelesai: Date;
  ruang: string;
  labId?: string;
}

function mapRawSchedule(
  id: string,
  data: Record<string, unknown>,
): RawSchedule {
  const tanggal = parseScheduleDate(data.tanggal);
  return {
    id,
    classId: readString(data.classId),
    mataKuliah: readString(data.mataKuliah),
    kodeKelas: readString(data.kodeKelas),
    nomorPraktikum: readNumber(data.nomorPraktikum, 1),
    namaPraktikum: readString(data.namaPraktikum),
    tanggal,
    jamMulai: parseScheduleTime(data.jamMulai, tanggal, 7, 40),
    jamSelesai: parseScheduleTime(data.jamSelesai, tanggal, 9, 40),
    ruang: readString(data.ruang),
    labId: readString(data.labId) || undefined,
  };
}

interface RawSession {
  id: string;
  scheduleId: string;
  classId: string;
  status: SessionStatus;
}

function mapRawSession(
  id: string,
  data: Record<string, unknown>,
): RawSession {
  return {
    id,
    scheduleId: readString(data.scheduleId) || id,
    classId: readString(data.classId),
    status: normalizeSessionStatus(data.status),
  };
}

function mapPaymentTransaction(
  id: string,
  data: Record<string, unknown>,
): PaymentTransaction {
  const rawStatus =
    readString(data.status) || readString(data.transactionStatus);
  let status: PaymentTransactionStatus = "pending";
  if (rawStatus === "paid" || rawStatus === "success") status = "paid";
  else if (rawStatus === "failed") status = "failed";
  else if (rawStatus === "expired") status = "expired";

  return {
    orderId: readString(data.orderId) || id,
    fineId: readString(data.fineId),
    studentId: readString(data.studentId),
    sessionId: readString(data.sessionId),
    nominal: readNumber(data.nominal),
    status,
    paidAt: toDate(data.paidAt),
    createdAt: toDate(data.createdAt),
    updatedAt: toDate(data.updatedAt),
  };
}

// ─── Penyusunan Data Dashboard ────────────────────────────────────────────────

function isWithinRange(date: Date, range: PeriodRange): boolean {
  const time = date.getTime();
  return time >= range.start.getTime() && time < range.end.getTime();
}

function sortByStartAsc(a: DashboardSession, b: DashboardSession): number {
  return a.jamMulai.getTime() - b.jamMulai.getTime();
}

function sortByStartDesc(a: DashboardSession, b: DashboardSession): number {
  return b.jamMulai.getTime() - a.jamMulai.getTime();
}

export function buildAslabDashboard(params: {
  period: DashboardPeriod;
  classes: ClassRecord[];
  laboratories: Laboratory[];
  schedules: RawSchedule[];
  sessions: RawSession[];
  fines: FineRecord[];
  transactions: PaymentTransaction[];
  now?: Date;
  warnings?: string[];
}): AslabDashboardData {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const range = getPeriodRange(params.period, now);

  const sessionBySchedule = new Map<string, RawSession>();
  params.sessions.forEach((session) => {
    sessionBySchedule.set(session.scheduleId || session.id, session);
  });

  const allSessions: DashboardSession[] = params.schedules.map((schedule) => ({
    id: schedule.id,
    scheduleId: schedule.id,
    classId: schedule.classId,
    mataKuliah: schedule.mataKuliah,
    kodeKelas: schedule.kodeKelas,
    nomorPraktikum: schedule.nomorPraktikum,
    namaPraktikum: schedule.namaPraktikum,
    tanggal: schedule.tanggal,
    jamMulai: schedule.jamMulai,
    jamSelesai: schedule.jamSelesai,
    ruang: schedule.ruang,
    labId: schedule.labId,
    status: sessionBySchedule.get(schedule.id)?.status ?? "scheduled",
  }));

  const periodSessions = allSessions.filter((session) =>
    isWithinRange(session.tanggal, range),
  );

  const isOngoing = (session: DashboardSession) =>
    session.status !== "closed" &&
    session.jamMulai.getTime() <= nowMs &&
    session.jamSelesai.getTime() >= nowMs;

  const isUpcoming = (session: DashboardSession) =>
    session.status !== "closed" && session.jamMulai.getTime() > nowMs;

  const isHistory = (session: DashboardSession) =>
    session.status === "closed" || session.jamSelesai.getTime() < nowMs;

  const ongoingSessions = periodSessions
    .filter(isOngoing)
    .sort(sortByStartAsc);
  const upcomingSessions = periodSessions
    .filter(isUpcoming)
    .sort(sortByStartAsc);
  const historySessions = periodSessions
    .filter(isHistory)
    .sort(sortByStartDesc);

  const classSummaries: DashboardClassSummary[] = params.classes
    .map((item) => {
      const classSessions = periodSessions.filter(
        (session) => session.classId === item.id,
      );
      const classOngoing = classSessions
        .filter(isOngoing)
        .sort(sortByStartAsc);
      const classUpcoming = classSessions
        .filter(isUpcoming)
        .sort(sortByStartAsc);
      const currentSession = classOngoing[0] ?? null;
      const nextSession = classUpcoming[0] ?? null;

      return {
        id: item.id,
        mataKuliah: item.mataKuliah,
        kodeKelas: item.kodeKelas,
        ruang: item.ruang,
        labId: item.labId,
        memberCount: item.memberIds?.length ?? 0,
        assistantCount: item.assistants.length,
        activityStatus: currentSession
          ? "ongoing"
          : nextSession
            ? "scheduled"
            : "none",
        ongoingCount: classOngoing.length,
        upcomingCount: classUpcoming.length,
        currentSession,
        nextSession,
      } satisfies DashboardClassSummary;
    })
    .sort((a, b) => {
      const course = a.mataKuliah.localeCompare(b.mataKuliah, "id", {
        sensitivity: "base",
      });
      if (course !== 0) return course;
      return a.kodeKelas.localeCompare(b.kodeKelas);
    });

  const studentIds = new Set<string>();
  const assistantIds = new Set<string>();
  params.classes.forEach((item) => {
    (item.memberIds ?? []).forEach((uid) => studentIds.add(uid));
    item.assistants.forEach((uid) => assistantIds.add(uid));
  });

  const periodFines = params.fines
    .filter((fine) => {
      const date = fine.createdAt ?? fine.paidAt ?? fine.waktuHadir;
      return date ? isWithinRange(date, range) : false;
    })
    .sort((a, b) => {
      const timeA = (a.createdAt ?? a.paidAt ?? a.waktuHadir)?.getTime() ?? 0;
      const timeB = (b.createdAt ?? b.paidAt ?? b.waktuHadir)?.getTime() ?? 0;
      return timeB - timeA;
    });

  const periodTransactions = params.transactions
    .filter((transaction) => {
      const date = transaction.createdAt ?? transaction.paidAt;
      return date ? isWithinRange(date, range) : false;
    })
    .sort((a, b) => {
      const timeA = (a.createdAt ?? a.paidAt)?.getTime() ?? 0;
      const timeB = (b.createdAt ?? b.paidAt)?.getTime() ?? 0;
      return timeB - timeA;
    });

  const totalFines = periodFines.reduce(
    (sum, fine) => sum + (Number.isFinite(fine.nominal) ? fine.nominal : 0),
    0,
  );
  const paidFines = periodFines.filter((fine) => fine.status === "paid");
  const totalPaid = paidFines.reduce((sum, fine) => sum + fine.nominal, 0);

  const totalTransactions = periodTransactions.reduce(
    (sum, transaction) =>
      sum + (Number.isFinite(transaction.nominal) ? transaction.nominal : 0),
    0,
  );
  const paidTransactions = periodTransactions.filter(
    (transaction) => transaction.status === "paid",
  );
  const totalPaidTransactions = paidTransactions.reduce(
    (sum, transaction) => sum + transaction.nominal,
    0,
  );

  return {
    period: params.period,
    range,
    generatedAt: now,
    classes: classSummaries,
    totalClasses: params.classes.length,
    totalLaboratories: params.laboratories.length,
    totalStudents: studentIds.size,
    totalAssistants: assistantIds.size,
    laboratories: params.laboratories,
    ongoingSessions,
    upcomingSessions,
    historySessions,
    finance: {
      totalFines,
      totalPaid,
      totalUnpaid: Math.max(0, totalFines - totalPaid),
      paidCount: paidFines.length,
      unpaidCount: periodFines.length - paidFines.length,
      fines: periodFines,
      totalTransactions,
      totalPaidTransactions,
      transactionCount: periodTransactions.length,
      paidTransactionCount: paidTransactions.length,
      transactions: periodTransactions,
    },
    warnings: params.warnings ?? [],
  };
}

// ─── Listener Real-Time ───────────────────────────────────────────────────────

type DataListener = (data: AslabDashboardData) => void;
type ErrorListener = (error: unknown) => void;

/**
 * Pantau seluruh data dashboard Aslab (kelas, laboratorium, jadwal, sesi,
 * denda, dan transaksi) secara real-time, lalu susun ringkasannya sesuai
 * periode Hari/Minggu/Bulan.
 *
 * `paymentTransactions` bersifat opsional: bila collection belum tersedia
 * atau gagal dibaca, dashboard tetap ditampilkan dengan data kosong.
 */
export function subscribeAslabDashboard(
  period: DashboardPeriod,
  onData: DataListener,
  onError?: ErrorListener,
): Unsubscribe {
  let classes: ClassRecord[] = [];
  let laboratories: Laboratory[] = [];
  let schedules: RawSchedule[] = [];
  let sessions: RawSession[] = [];
  let fines: FineRecord[] = [];
  let transactions: PaymentTransaction[] = [];
  const warnings: string[] = [];

  const emit = () => {
    onData(
      buildAslabDashboard({
        period,
        classes,
        laboratories,
        schedules,
        sessions,
        fines,
        transactions,
        warnings: [...warnings],
      }),
    );
  };

  const unsubscribers: Unsubscribe[] = [];

  unsubscribers.push(
    onSnapshot(
      collection(db, "classes"),
      (snapshot) => {
        classes = snapshot.docs.map((docSnap) =>
          mapClassRecord(
            docSnap.id,
            docSnap.data() as Record<string, unknown>,
          ),
        );
        emit();
      },
      (error) => {
        warnings.push("Sebagian data kelas gagal dimuat");
        onError?.(error);
      },
    ),
  );

  unsubscribers.push(
    onSnapshot(
      collection(db, "laboratories"),
      (snapshot) => {
        laboratories = snapshot.docs.map((docSnap) =>
          mapLaboratory(
            docSnap.id,
            docSnap.data() as Record<string, unknown>,
          ),
        );
        emit();
      },
      (error) => {
        warnings.push("Sebagian data laboratorium gagal dimuat");
        onError?.(error);
      },
    ),
  );

  unsubscribers.push(
    onSnapshot(
      collection(db, "schedules"),
      (snapshot) => {
        schedules = snapshot.docs.map((docSnap) =>
          mapRawSchedule(
            docSnap.id,
            docSnap.data() as Record<string, unknown>,
          ),
        );
        emit();
      },
      (error) => {
        warnings.push("Sebagian data jadwal gagal dimuat");
        onError?.(error);
      },
    ),
  );

  unsubscribers.push(
    onSnapshot(
      collection(db, "sessions"),
      (snapshot) => {
        sessions = snapshot.docs.map((docSnap) =>
          mapRawSession(
            docSnap.id,
            docSnap.data() as Record<string, unknown>,
          ),
        );
        emit();
      },
      (error) => {
        warnings.push("Sebagian data sesi gagal dimuat");
        onError?.(error);
      },
    ),
  );

  unsubscribers.push(
    onSnapshot(
      collection(db, "fines"),
      (snapshot) => {
        fines = snapshot.docs.map((docSnap) =>
          mapFine(docSnap.id, docSnap.data() as Record<string, unknown>),
        );
        emit();
      },
      (error) => {
        warnings.push("Sebagian data denda gagal dimuat");
        onError?.(error);
      },
    ),
  );

  unsubscribers.push(
    onSnapshot(
      collection(db, "paymentTransactions"),
      (snapshot) => {
        transactions = snapshot.docs.map((docSnap) =>
          mapPaymentTransaction(
            docSnap.id,
            docSnap.data() as Record<string, unknown>,
          ),
        );
        emit();
      },
      () => {
        // Collection opsional: dashboard tetap tampil tanpa riwayat transaksi.
        transactions = [];
        warnings.push("Riwayat paymentTransactions belum tersedia");
        emit();
      },
    ),
  );

  return () => {
    unsubscribers.forEach((unsubscribe) => unsubscribe());
  };
}
