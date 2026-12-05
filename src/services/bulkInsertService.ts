import {
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from "@react-native-firebase/firestore";

import { CLASS_CODES, isClassCode } from "../constants/classes";
import { db } from "../lib/firebase";
import type { Laboratory } from "../types";
import {
  CLASS_LIMITS,
  findUserByNim,
  type UserLookup,
} from "./classService";

// ─── Tipe Dasar ───────────────────────────────────────────────────────────────

export type BulkInsertKind = "classes" | "students" | "assistants";
export type BulkTemplateFormat = "csv" | "json";
export type BulkRowStatus = "pending" | "accepted" | "denied";

export interface BulkClassRow {
  id: string;
  mataKuliah: string;
  kodeKelas: string;
  ruang: string;
  labId: string;
  gracePeriodMinutes: string;
  fineAmount: string;
  assistantNims: string;
  status: BulkRowStatus;
  errors: string[];
}

export interface BulkPersonRow {
  id: string;
  nim: string;
  nama: string;
  status: BulkRowStatus;
  errors: string[];
}

export type BulkParsedData =
  | { kind: "classes"; rows: BulkClassRow[]; warnings: string[] }
  | { kind: "students"; rows: BulkPersonRow[]; warnings: string[] }
  | { kind: "assistants"; rows: BulkPersonRow[]; warnings: string[] };

export interface BulkCommitResult {
  created: number;
  skipped: number;
  failed: number;
  errors: { rowId: string; message: string }[];
}

export interface BulkClassCommitOptions {
  laboratories?: Laboratory[];
}

const NIM_PATTERN = /^\d{14}$/;
const MAX_BATCH_ROWS = 200;
const MAX_BATCH_WRITES = 480;

const TEMPLATE_HEADERS: Record<BulkInsertKind, string[]> = {
  classes: [
    "mataKuliah",
    "kodeKelas",
    "laboratorium",
    "labId",
    "gracePeriodMinutes",
    "fineAmount",
    "assistantNims",
  ],
  students: ["nim", "nama"],
  assistants: ["nim", "nama"],
};

const TEMPLATE_SAMPLES: Record<BulkInsertKind, Record<string, string>[]> = {
  classes: [
    {
      mataKuliah: "Dasar Sistem",
      kodeKelas: "C1",
      laboratorium: "Laboratorium Komputer B",
      labId: "",
      gracePeriodMinutes: "15",
      fineAmount: "10000",
      assistantNims: "24060124140001;24060124140002",
    },
    {
      mataKuliah: "Dasar Sistem",
      kodeKelas: "C2",
      laboratorium: "Laboratorium Komputer B",
      labId: "",
      gracePeriodMinutes: "15",
      fineAmount: "10000",
      assistantNims: "",
    },
  ],
  students: [
    { nim: "24060124140001", nama: "Budi Santoso" },
    { nim: "24060124140002", nama: "Siti Aminah" },
  ],
  assistants: [
    { nim: "24060124140003", nama: "Rian Pratama" },
    { nim: "24060124140004", nama: "Dewi Lestari" },
  ],
};

// ─── Template ─────────────────────────────────────────────────────────────────

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function buildCsv(rows: Record<string, string>[], headers: string[]): string {
  const lines = [headers.join(",")];
  rows.forEach((row) => {
    lines.push(headers.map((header) => escapeCsvCell(row[header] ?? "")).join(","));
  });
  return lines.join("\r\n");
}

/** Bangkitkan isi template CSV/JSON untuk salah satu dari 3 jenis bulk insert. */
export function getBulkInsertTemplate(
  kind: BulkInsertKind,
  format: BulkTemplateFormat,
  options?: { sampleLabName?: string },
): string {
  const headers = TEMPLATE_HEADERS[kind];
  const sampleLabName = options?.sampleLabName?.trim();
  const samples: Record<string, string>[] =
    kind === "classes" && sampleLabName
      ? TEMPLATE_SAMPLES.classes.map((row) => ({
          ...row,
          laboratorium: sampleLabName,
        }))
      : TEMPLATE_SAMPLES[kind];

  if (format === "json") {
    const objects = samples.map((sample) => {
      const item: Record<string, string | number> = {};
      headers.forEach((header) => {
        const raw = sample[header] ?? "";
        item[header] =
          (header === "gracePeriodMinutes" || header === "fineAmount") && raw
            ? Number(raw)
            : raw;
      });
      return item;
    });
    return JSON.stringify(objects, null, 2);
  }

  return buildCsv(samples, headers);
}

export function getBulkTemplateFileName(
  kind: BulkInsertKind,
  format: BulkTemplateFormat,
): string {
  return `template-${kind}.${format}`;
}

export function getBulkInsertLabel(kind: BulkInsertKind): string {
  switch (kind) {
    case "classes":
      return "Kelas per Mata Kuliah";
    case "students":
      return "Praktikan ke Kelas";
    case "assistants":
      return "Asprak ke Kelas";
  }
}

// ─── Parser CSV/JSON ──────────────────────────────────────────────────────────

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function toCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

/** Parser CSV sederhana yang mendukung tanda kutip ganda dan baris CRLF. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char === "\r") {
      // abaikan, ditangani oleh \n
    } else {
      cell += char;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((item) => item.some((value) => value.trim().length > 0));
}

function splitNims(value: string): string[] {
  return value
    .split(/[;|]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

// ─── Validasi Baris ───────────────────────────────────────────────────────────

function resolveStatus(
  current: BulkRowStatus,
  hasErrors: boolean,
): BulkRowStatus {
  if (hasErrors) return "pending";
  return current;
}

function matchRegisteredLaboratory(
  ruang: string,
  labId: string,
  laboratories: Laboratory[],
): { lab: Laboratory | null; error: string | null } {
  if (labId) {
    const byId = laboratories.find((item) => item.id === labId);
    if (byId) return { lab: byId, error: null };
    return { lab: null, error: `Lab dengan ID "${labId}" tidak ditemukan` };
  }

  if (ruang) {
    const normalized = ruang.trim().toLowerCase();
    const byName = laboratories.find(
      (item) => item.nama.trim().toLowerCase() === normalized,
    );
    if (byName) return { lab: byName, error: null };
    return {
      lab: null,
      error: `Laboratorium "${ruang}" belum terdaftar di tab Lab`,
    };
  }

  return { lab: null, error: "Laboratorium wajib diisi" };
}

export function revalidateClassRow(
  row: BulkClassRow,
  laboratories?: Laboratory[],
): BulkClassRow {
  const errors: string[] = [];
  const mataKuliah = row.mataKuliah.trim();
  const kodeKelas = row.kodeKelas.trim().toUpperCase();
  let ruang = row.ruang.trim();
  let labId = row.labId.trim();
  const graceRaw = row.gracePeriodMinutes.trim();
  const fineRaw = row.fineAmount.trim();
  const assistantNimList = splitNims(row.assistantNims);

  if (!mataKuliah) {
    errors.push("Mata kuliah wajib diisi");
  } else if (mataKuliah.length > CLASS_LIMITS.mataKuliahMax) {
    errors.push(
      `Mata kuliah maksimal ${CLASS_LIMITS.mataKuliahMax} karakter`,
    );
  }

  if (!kodeKelas) {
    errors.push("Kode kelas wajib diisi");
  } else if (!isClassCode(kodeKelas)) {
    errors.push(`Kode kelas harus salah satu: ${CLASS_CODES.join(", ")}`);
  }

  if (!ruang && !labId) {
    errors.push("Laboratorium wajib diisi");
  } else if (laboratories) {
    const match = matchRegisteredLaboratory(ruang, labId, laboratories);
    if (match.lab) {
      labId = match.lab.id;
      ruang = match.lab.nama.trim();
    } else if (match.error) {
      errors.push(match.error);
    }
  }

  if (graceRaw) {
    const grace = Number(graceRaw);
    if (
      !Number.isFinite(grace) ||
      grace < 0 ||
      grace > CLASS_LIMITS.gracePeriodMax
    ) {
      errors.push(
        `Grace period harus 0–${CLASS_LIMITS.gracePeriodMax} menit`,
      );
    }
  }

  if (fineRaw) {
    const fine = Number(fineRaw);
    if (
      !Number.isFinite(fine) ||
      fine <= 0 ||
      fine > CLASS_LIMITS.fineAmountMax
    ) {
      errors.push(
        `Nominal denda harus antara 1–${CLASS_LIMITS.fineAmountMax}`,
      );
    }
  }

  assistantNimList.forEach((nim) => {
    if (!NIM_PATTERN.test(nim)) {
      errors.push(`NIM asisten "${nim}" harus 14 digit angka`);
    }
  });

  return {
    ...row,
    mataKuliah,
    kodeKelas,
    ruang,
    labId,
    assistantNims: row.assistantNims.trim(),
    errors,
    status: resolveStatus(row.status, errors.length > 0),
  };
}

export function revalidatePersonRow(
  row: BulkPersonRow,
): BulkPersonRow {
  const errors: string[] = [];
  const nim = row.nim.trim();

  if (!nim) {
    errors.push("NIM wajib diisi");
  } else if (!NIM_PATTERN.test(nim)) {
    errors.push("NIM harus terdiri dari 14 digit angka");
  }

  return {
    ...row,
    nim,
    nama: row.nama.trim(),
    errors,
    status: resolveStatus(row.status, errors.length > 0),
  };
}

function markDuplicateNims<T extends { id: string; nim: string }>(
  rows: T[],
  errorsById: Map<string, string[]>,
): void {
  const seen = new Map<string, string>();
  rows.forEach((row) => {
    const nim = row.nim.trim();
    if (!nim) return;
    const firstId = seen.get(nim);
    if (firstId) {
      const messages = errorsById.get(row.id) ?? [];
      messages.push(`NIM duplikat dengan baris ${firstId}`);
      errorsById.set(row.id, messages);
    } else {
      seen.set(nim, row.id);
    }
  });
}

// ─── Entry Point Parsing ──────────────────────────────────────────────────────

export function parseBulkInsertText(
  kind: BulkInsertKind,
  format: BulkTemplateFormat,
  text: string,
  options?: { laboratories?: Laboratory[] },
): BulkParsedData {
  const warnings: string[] = [];
  const trimmed = text.trim();

  if (!trimmed) {
    return { kind, rows: [], warnings: ["Isi file masih kosong"] } as BulkParsedData;
  }

  let records: Record<string, string>[] = [];

  if (format === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error("Format JSON tidak valid");
    }

    const rawList = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { rows?: unknown }).rows)
        ? (parsed as { rows: unknown[] }).rows
        : null;

    if (!rawList) {
      throw new Error("JSON harus berupa array data atau { rows: [...] }");
    }

    records = rawList.map((item) => {
      const record: Record<string, string> = {};
      if (item && typeof item === "object") {
        Object.entries(item as Record<string, unknown>).forEach(
          ([key, value]) => {
            record[normalizeHeader(key)] = toCell(value);
          },
        );
      }
      return record;
    });
  } else {
    const table = parseCsv(trimmed);
    if (table.length === 0) {
      return { kind, rows: [], warnings: ["Tidak ada baris data"] } as BulkParsedData;
    }

    const headerRow = table[0];
    const headers = headerRow.map(normalizeHeader);
    records = table.slice(1).map((cells) => {
      const record: Record<string, string> = {};
      headers.forEach((header, index) => {
        record[header] = toCell(cells[index]);
      });
      return record;
    });
  }

  if (records.length === 0) {
    warnings.push("Tidak ada baris data pada file");
  }

  if (kind === "classes") {
    const rows: BulkClassRow[] = records.map((record, index) => {
      const base: BulkClassRow = {
        id: `row-${index + 1}`,
        mataKuliah: record.matakuliah ?? "",
        kodeKelas: record.kodekelas ?? "",
        ruang: record.laboratorium || record.ruang || "",
        labId: record.labid ?? "",
        gracePeriodMinutes: record.graceperiodminutes ?? "15",
        fineAmount: record.fineamount ?? "10000",
        assistantNims: record.assistantnims ?? "",
        status: "pending",
        errors: [],
      };
      return revalidateClassRow(base, options?.laboratories);
    });
    return { kind, rows, warnings };
  }

  const rows: BulkPersonRow[] = records.map((record, index) => {
    const base: BulkPersonRow = {
      id: `row-${index + 1}`,
      nim: record.nim ?? "",
      nama: record.nama ?? "",
      status: "pending",
      errors: [],
    };
    return revalidatePersonRow(base);
  });

  const errorsById = new Map<string, string[]>();
  rows.forEach((row) => {
    if (row.errors.length > 0) errorsById.set(row.id, [...row.errors]);
  });
  markDuplicateNims(rows, errorsById);
  errorsById.forEach((messages, id) => {
    const row = rows.find((item) => item.id === id);
    if (row) row.errors = messages;
  });

  return { kind: kind === "students" ? "students" : "assistants", rows, warnings };
}

// ─── Resolusi Pengguna ────────────────────────────────────────────────────────

function isAssistantRole(user: UserLookup): boolean {
  return user.roles.includes("asisten") || user.roles.includes("aslab");
}

async function resolveUserByNim(
  nim: string,
  cache: Map<string, UserLookup | null>,
): Promise<UserLookup | null> {
  const key = nim.trim();
  if (cache.has(key)) return cache.get(key) ?? null;
  const user = await findUserByNim(key);
  cache.set(key, user);
  return user;
}

// ─── Commit Bulk Insert Kelas ─────────────────────────────────────────────────

export async function commitBulkClasses(
  uid: string,
  rows: BulkClassRow[],
  options: BulkClassCommitOptions = {},
): Promise<BulkCommitResult> {
  const result: BulkCommitResult = {
    created: 0,
    skipped: 0,
    failed: 0,
    errors: [],
  };
  const accepted = rows.filter((row) => row.status === "accepted");
  result.skipped = rows.length - accepted.length;

  if (accepted.length === 0) return result;

  const cache = new Map<string, UserLookup | null>();
  const laboratories = options.laboratories ?? [];

  const prepared: {
    rowId: string;
    mataKuliah: string;
    kodeKelas: string;
    ruang: string;
    labId: string;
    gracePeriodMinutes: number;
    fineAmount: number;
    assistants: string[];
  }[] = [];

  for (const row of accepted) {
    const validated = revalidateClassRow(row, laboratories);
    if (validated.errors.length > 0) {
      result.failed += 1;
      result.errors.push({
        rowId: row.id,
        message: validated.errors[0],
      });
      continue;
    }

    const labMatch = matchRegisteredLaboratory(
      validated.ruang,
      validated.labId,
      laboratories,
    );
    if (!labMatch.lab) {
      result.failed += 1;
      result.errors.push({
        rowId: row.id,
        message: labMatch.error || "Laboratorium wajib dipilih dari daftar Lab",
      });
      continue;
    }

    const ruang = labMatch.lab.nama.trim();
    const labId = labMatch.lab.id;

    const assistantUids: string[] = [];
    let assistantError: string | null = null;

    for (const nim of splitNims(validated.assistantNims)) {
      const user = await resolveUserByNim(nim, cache);
      if (!user) {
        assistantError = `NIM asisten ${nim} tidak ditemukan`;
        break;
      }
      if (!isAssistantRole(user)) {
        assistantError = `NIM ${nim} bukan asisten/aslab`;
        break;
      }
      if (!assistantUids.includes(user.uid)) {
        assistantUids.push(user.uid);
      }
    }

    if (assistantError) {
      result.failed += 1;
      result.errors.push({ rowId: row.id, message: assistantError });
      continue;
    }

    prepared.push({
      rowId: row.id,
      mataKuliah: validated.mataKuliah,
      kodeKelas: validated.kodeKelas,
      ruang,
      labId,
      gracePeriodMinutes: validated.gracePeriodMinutes
        ? Number(validated.gracePeriodMinutes)
        : 15,
      fineAmount: validated.fineAmount
        ? Number(validated.fineAmount)
        : 10000,
      assistants: assistantUids,
    });
  }

  for (let i = 0; i < prepared.length; i += MAX_BATCH_ROWS) {
    const chunk = prepared.slice(i, i + MAX_BATCH_ROWS);
    const batch = writeBatch(db);

    chunk.forEach((item) => {
      const reference = doc(collection(db, "classes"));
      batch.set(reference, {
        mataKuliah: item.mataKuliah,
        kodeKelas: item.kodeKelas,
        assistants: item.assistants,
        createdBy: uid,
        memberIds: [],
        labId: item.labId,
        ruang: item.ruang,
        gracePeriodMinutes: item.gracePeriodMinutes,
        fineAmount: item.fineAmount,
        createdAt: serverTimestamp(),
      });
    });

    await batch.commit();
    result.created += chunk.length;
  }

  return result;
}

// ─── Commit Bulk Insert Praktikan ─────────────────────────────────────────────

interface ClassMembership {
  memberIds: string[];
  assistants: string[];
}

async function readClassMembership(
  classId: string,
): Promise<ClassMembership> {
  const snapshot = await getDoc(doc(db, "classes", classId));
  if (!snapshot.exists()) {
    throw new Error("Kelas tujuan tidak ditemukan");
  }
  const data = snapshot.data() as Record<string, unknown>;
  const readList = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  return {
    memberIds: readList(data.memberIds),
    assistants: readList(data.assistants),
  };
}

export async function commitBulkStudents(
  classId: string,
  rows: BulkPersonRow[],
): Promise<BulkCommitResult> {
  const result: BulkCommitResult = {
    created: 0,
    skipped: 0,
    failed: 0,
    errors: [],
  };
  const accepted = rows.filter((row) => row.status === "accepted");
  result.skipped = rows.length - accepted.length;
  if (accepted.length === 0) return result;

  const membership = await readClassMembership(classId);
  const existingMembers = new Set(membership.memberIds);
  const existingAssistants = new Set(membership.assistants);
  const cache = new Map<string, UserLookup | null>();

  const prepared: { rowId: string; user: UserLookup }[] = [];
  const seen = new Set<string>();

  for (const row of accepted) {
    const validated = revalidatePersonRow(row);
    if (validated.errors.length > 0) {
      result.failed += 1;
      result.errors.push({ rowId: row.id, message: validated.errors[0] });
      continue;
    }

    const user = await resolveUserByNim(validated.nim, cache);
    if (!user) {
      result.failed += 1;
      result.errors.push({
        rowId: row.id,
        message: `NIM ${validated.nim} tidak ditemukan`,
      });
      continue;
    }
    if (!user.roles.includes("praktikan")) {
      result.failed += 1;
      result.errors.push({
        rowId: row.id,
        message: `NIM ${validated.nim} bukan akun praktikan`,
      });
      continue;
    }
    if (existingAssistants.has(user.uid)) {
      result.failed += 1;
      result.errors.push({
        rowId: row.id,
        message: `NIM ${validated.nim} terdaftar sebagai asisten kelas`,
      });
      continue;
    }
    if (existingMembers.has(user.uid) || seen.has(user.uid)) {
      result.failed += 1;
      result.errors.push({
        rowId: row.id,
        message: `Praktikan ${validated.nim} sudah terdaftar`,
      });
      continue;
    }

    seen.add(user.uid);
    prepared.push({ rowId: row.id, user });
  }

  for (let i = 0; i < prepared.length; i += MAX_BATCH_ROWS) {
    const chunk = prepared.slice(i, i + MAX_BATCH_ROWS);
    const batch = writeBatch(db);
    const uids = chunk.map((item) => item.user.uid);

    chunk.forEach((item) => {
      batch.set(doc(db, "classes", classId, "members", item.user.uid), {
        uid: item.user.uid,
        nama: item.user.nama,
        nim: item.user.nim,
        email: item.user.email,
        joinedAt: serverTimestamp(),
      });
    });

    batch.update(doc(db, "classes", classId), {
      memberIds: arrayUnion(...uids),
    });

    await batch.commit();
    result.created += chunk.length;
  }

  return result;
}

// ─── Commit Bulk Insert Asprak ────────────────────────────────────────────────

export async function commitBulkAssistants(
  classId: string,
  rows: BulkPersonRow[],
): Promise<BulkCommitResult> {
  const result: BulkCommitResult = {
    created: 0,
    skipped: 0,
    failed: 0,
    errors: [],
  };
  const accepted = rows.filter((row) => row.status === "accepted");
  result.skipped = rows.length - accepted.length;
  if (accepted.length === 0) return result;

  const membership = await readClassMembership(classId);
  const existingMembers = new Set(membership.memberIds);
  const existingAssistants = new Set(membership.assistants);
  const cache = new Map<string, UserLookup | null>();

  const prepared: { rowId: string; user: UserLookup }[] = [];
  const seen = new Set<string>();

  for (const row of accepted) {
    const validated = revalidatePersonRow(row);
    if (validated.errors.length > 0) {
      result.failed += 1;
      result.errors.push({ rowId: row.id, message: validated.errors[0] });
      continue;
    }

    const user = await resolveUserByNim(validated.nim, cache);
    if (!user) {
      result.failed += 1;
      result.errors.push({
        rowId: row.id,
        message: `NIM ${validated.nim} tidak ditemukan`,
      });
      continue;
    }
    if (!isAssistantRole(user)) {
      result.failed += 1;
      result.errors.push({
        rowId: row.id,
        message: `NIM ${validated.nim} bukan asisten/aslab`,
      });
      continue;
    }
    if (existingMembers.has(user.uid)) {
      result.failed += 1;
      result.errors.push({
        rowId: row.id,
        message: `NIM ${validated.nim} terdaftar sebagai praktikan kelas`,
      });
      continue;
    }
    if (existingAssistants.has(user.uid) || seen.has(user.uid)) {
      result.failed += 1;
      result.errors.push({
        rowId: row.id,
        message: `Asisten ${validated.nim} sudah terdaftar di kelas`,
      });
      continue;
    }

    seen.add(user.uid);
    prepared.push({ rowId: row.id, user });
  }

  if (prepared.length === 0) return result;

  const schedulesSnapshot = await getDocs(
    query(collection(db, "schedules"), where("classId", "==", classId)),
  );

  // Pastikan satu batch tidak melebihi batas operasi Firestore.
  const chunkSize = Math.max(
    1,
    Math.min(
      MAX_BATCH_ROWS,
      Math.floor(MAX_BATCH_WRITES / (1 + schedulesSnapshot.size)),
    ),
  );

  for (let i = 0; i < prepared.length; i += chunkSize) {
    const chunk = prepared.slice(i, i + chunkSize);
    const uids = chunk.map((item) => item.user.uid);
    const batch = writeBatch(db);

    batch.update(doc(db, "classes", classId), {
      assistants: arrayUnion(...uids),
    });

    schedulesSnapshot.docs.forEach((scheduleDoc) => {
      batch.update(scheduleDoc.ref, {
        assistants: arrayUnion(...uids),
        updatedAt: serverTimestamp(),
      });
    });

    await batch.commit();
    result.created += chunk.length;
  }

  return result;
}
