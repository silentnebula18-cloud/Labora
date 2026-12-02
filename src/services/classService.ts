import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from "@react-native-firebase/firestore";

import { db } from "../lib/firebase";
import {
  isRole,
  type ClassMember,
  type ClassRecord,
  type Role,
} from "../types";

export interface ClassInput {
  mataKuliah: string;
  kodeKelas: string;
}

export interface UserLookup {
  uid: string;
  nama: string;
  nim: string;
  email: string;
  roles: Role[];
}

/** Batas nilai konfigurasi kelas sesuai `firestore.rules`. */
export const CLASS_LIMITS = {
  gracePeriodMax: 120,
  fineAmountMax: 10_000_000,
  kodeKelasMax: 10,
  mataKuliahMax: 100,
} as const;

export interface ClassSettingsInput {
  mataKuliah?: string;
  kodeKelas?: string;
  labId?: string | null;
  ruang?: string | null;
  gracePeriodMinutes?: number;
  fineAmount?: number;
}

export interface ClassCreateInput extends ClassInput {
  assistants?: string[];
  labId?: string | null;
  ruang?: string | null;
  gracePeriodMinutes?: number;
  fineAmount?: number;
}

export interface TransferStudentInput {
  sourceClassId: string;
  targetClassId: string;
  uid: string;
  member: {
    nama: string;
    nim: string;
    email: string;
  };
}

export interface TransferAssistantInput {
  sourceClassId: string;
  targetClassId: string;
  uid: string;
}

type Listener<T> = (items: T) => void;
type ErrorListener = (error: unknown) => void;

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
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
  return null;
}

function mapClass(id: string, data: Record<string, unknown>): ClassRecord {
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
    gracePeriodMinutes:
      typeof data.gracePeriodMinutes === "number" &&
      Number.isFinite(data.gracePeriodMinutes)
        ? data.gracePeriodMinutes
        : undefined,
    fineAmount:
      typeof data.fineAmount === "number" && Number.isFinite(data.fineAmount)
        ? data.fineAmount
        : undefined,
  };
}

function mapMember(id: string, data: Record<string, unknown>): ClassMember {
  return {
    uid: readString(data.uid) || id,
    nama: readString(data.nama),
    nim: readString(data.nim),
    email: readString(data.email),
    joinedAt: toDate(data.joinedAt),
  };
}

function sortClasses(items: ClassRecord[]): ClassRecord[] {
  return items.sort((a, b) => {
    const timeA = a.createdAt?.getTime() ?? 0;
    const timeB = b.createdAt?.getTime() ?? 0;
    if (timeA !== timeB) return timeB - timeA;
    return a.mataKuliah.localeCompare(b.mataKuliah);
  });
}

export function describeFirestoreError(error: unknown): string {
  const code =
    typeof (error as { code?: unknown })?.code === "string"
      ? (error as { code: string }).code
      : "";

  if (code.includes("permission-denied")) {
    return "Akses ditolak";
  }
  if (
    code.includes("unavailable") ||
    code.includes("network-request-failed") ||
    code.includes("failed-precondition")
  ) {
    return "Koneksi internet bermasalah. Periksa jaringan Anda dan coba lagi.";
  }
  if (code.includes("not-found")) {
    return "Data tidak ditemukan";
  }
  if (code.includes("already-exists")) {
    return "Data sudah ada";
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return "Gagal memproses data";
}

// ─── Kelas ────────────────────────────────────────────────────────────────────

/** Kelas yang diasistensi pengguna (filter server-side). */
export function subscribeAssistantClasses(
  uid: string,
  onData: Listener<ClassRecord[]>,
  onError?: ErrorListener,
) {
  const classesQuery = query(
    collection(db, "classes"),
    where("assistants", "array-contains", uid),
  );

  return onSnapshot(
    classesQuery,
    (snapshot) => {
      onData(sortClasses(snapshot.docs.map((d) => mapClass(d.id, d.data()))));
    },
    (error) => onError?.(error),
  );
}

/** Kelas yang diikuti praktikan (filter server-side menggunakan memberIds). */
export function subscribeStudentClasses(
  uid: string,
  onData: Listener<ClassRecord[]>,
  onError?: ErrorListener,
) {
  const classesQuery = query(
    collection(db, "classes"),
    where("memberIds", "array-contains", uid),
  );

  return onSnapshot(
    classesQuery,
    (snapshot) => {
      onData(sortClasses(snapshot.docs.map((d) => mapClass(d.id, d.data()))));
    },
    (error) => onError?.(error),
  );
}

/** Pantau seluruh kelas praktikum (khusus Aslab — SRS 021). */
export function subscribeAllClasses(
  onData: Listener<ClassRecord[]>,
  onError?: ErrorListener,
) {
  return onSnapshot(
    collection(db, "classes"),
    (snapshot) => {
      onData(sortClasses(snapshot.docs.map((d) => mapClass(d.id, d.data()))));
    },
    (error) => onError?.(error),
  );
}

export function subscribeClass(
  classId: string,
  onData: (item: ClassRecord | null) => void,
  onError?: ErrorListener,
) {
  return onSnapshot(
    doc(db, "classes", classId),
    (snapshot) => {
      onData(
        snapshot.exists()
          ? mapClass(snapshot.id, snapshot.data() as Record<string, unknown>)
          : null,
      );
    },
    (error) => onError?.(error),
  );
}

export async function createClass(
  uid: string,
  input: ClassInput,
): Promise<string> {
  const reference = await addDoc(collection(db, "classes"), {
    mataKuliah: input.mataKuliah.trim(),
    kodeKelas: input.kodeKelas.trim().toUpperCase(),
    assistants: [uid],
    createdBy: uid,
    memberIds: [],
    gracePeriodMinutes: 15,
    fineAmount: 10000,
    createdAt: serverTimestamp(),
  });

  return reference.id;
}

function normalizeClassIdentity(input: ClassInput): ClassInput {
  const mataKuliah = input.mataKuliah.trim();
  const kodeKelas = input.kodeKelas.trim().toUpperCase();

  if (!mataKuliah) throw new Error("Mata kuliah wajib diisi");
  if (mataKuliah.length > CLASS_LIMITS.mataKuliahMax) {
    throw new Error(
      `Mata kuliah maksimal ${CLASS_LIMITS.mataKuliahMax} karakter`,
    );
  }
  if (!kodeKelas) throw new Error("Kode kelas wajib diisi");
  if (kodeKelas.length > CLASS_LIMITS.kodeKelasMax) {
    throw new Error(`Kode kelas maksimal ${CLASS_LIMITS.kodeKelasMax} karakter`);
  }

  return { mataKuliah, kodeKelas };
}

function normalizeGracePeriod(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > CLASS_LIMITS.gracePeriodMax) {
    throw new Error(
      `Grace period harus 0–${CLASS_LIMITS.gracePeriodMax} menit`,
    );
  }
  return Math.floor(value);
}

function normalizeFineAmount(value: number): number {
  if (
    !Number.isFinite(value) ||
    value <= 0 ||
    value > CLASS_LIMITS.fineAmountMax
  ) {
    throw new Error(
      `Nominal denda harus antara 1–${CLASS_LIMITS.fineAmountMax}`,
    );
  }
  return Math.floor(value);
}

/** Buat kelas dengan konfigurasi lab/denda (dipakai Aslab — SRS 021). */
export async function createClassWithSettings(
  uid: string,
  input: ClassCreateInput,
): Promise<string> {
  const identity = normalizeClassIdentity(input);
  const assistants = Array.from(
    new Set((input.assistants ?? []).filter((item) => !!item)),
  );

  const reference = await addDoc(collection(db, "classes"), {
    mataKuliah: identity.mataKuliah,
    kodeKelas: identity.kodeKelas,
    assistants,
    createdBy: uid,
    memberIds: [],
    labId: input.labId ?? null,
    ruang: input.ruang?.trim() || null,
    gracePeriodMinutes: normalizeGracePeriod(
      input.gracePeriodMinutes ?? 15,
    ),
    fineAmount: normalizeFineAmount(input.fineAmount ?? 10000),
    createdAt: serverTimestamp(),
  });

  return reference.id;
}

/** Perbarui informasi kelas (asisten). */
export async function updateClassInfo(
  classId: string,
  input: ClassInput,
): Promise<void> {
  const identity = normalizeClassIdentity(input);
  await updateDoc(doc(db, "classes", classId), {
    mataKuliah: identity.mataKuliah,
    kodeKelas: identity.kodeKelas,
  });
}

/**
 * Perbarui konfigurasi kelas oleh Aslab: ruang/lab, grace period, dan nominal
 * denda (SRS 021). Hanya field yang dikirim yang ikut diperbarui.
 */
export async function updateClassSettings(
  classId: string,
  input: ClassSettingsInput,
): Promise<void> {
  const payload: Record<string, unknown> = {};

  if (input.mataKuliah !== undefined || input.kodeKelas !== undefined) {
    let mataKuliah = input.mataKuliah;
    let kodeKelas = input.kodeKelas;

    if (mataKuliah === undefined || kodeKelas === undefined) {
      const snapshot = await getDoc(doc(db, "classes", classId));
      if (!snapshot.exists()) throw new Error("Kelas tidak ditemukan");
      const data = snapshot.data() as Record<string, unknown>;
      mataKuliah = mataKuliah ?? readString(data.mataKuliah);
      kodeKelas = kodeKelas ?? readString(data.kodeKelas);
    }

    const identity = normalizeClassIdentity({ mataKuliah, kodeKelas });
    payload.mataKuliah = identity.mataKuliah;
    payload.kodeKelas = identity.kodeKelas;
  }

  if (input.labId !== undefined) {
    payload.labId = input.labId?.trim() || null;
  }
  if (input.ruang !== undefined) {
    payload.ruang = input.ruang?.trim() || null;
  }
  if (input.gracePeriodMinutes !== undefined) {
    payload.gracePeriodMinutes = normalizeGracePeriod(
      input.gracePeriodMinutes,
    );
  }
  if (input.fineAmount !== undefined) {
    payload.fineAmount = normalizeFineAmount(input.fineAmount);
  }

  if (Object.keys(payload).length === 0) {
    throw new Error("Tidak ada perubahan konfigurasi kelas");
  }

  await updateDoc(doc(db, "classes", classId), payload);
}

/** Hapus kelas beserta seluruh dokumen anggota di subcollection jika tidak memiliki relasi jadwal/riwayat. */
export async function deleteClass(classId: string): Promise<void> {
  // 1. Periksa relasi pada schedules, sessions, dan fines sebelum menghapus
  const [schedulesSnap, sessionsSnap, finesSnap] = await Promise.all([
    getDocs(
      query(
        collection(db, "schedules"),
        where("classId", "==", classId),
        limit(1),
      ),
    ),
    getDocs(
      query(
        collection(db, "sessions"),
        where("classId", "==", classId),
        limit(1),
      ),
    ),
    getDocs(
      query(
        collection(db, "fines"),
        where("classId", "==", classId),
        limit(1),
      ),
    ),
  ]);

  if (!schedulesSnap.empty) {
    throw new Error(
      "Kelas tidak dapat dihapus karena masih memiliki jadwal praktikum. Hapus jadwal terlebih dahulu.",
    );
  }
  if (!sessionsSnap.empty) {
    throw new Error(
      "Kelas tidak dapat dihapus karena memiliki riwayat sesi praktikum.",
    );
  }
  if (!finesSnap.empty) {
    throw new Error(
      "Kelas tidak dapat dihapus karena memiliki riwayat tagihan denda praktikum.",
    );
  }

  // 2. Jika aman, hapus subcollection members lalu dokumen kelas
  const classRef = doc(db, "classes", classId);
  const membersSnapshot = await getDocs(
    collection(db, "classes", classId, "members"),
  );
  const memberDocs = membersSnapshot.docs;

  if (memberDocs.length === 0) {
    const batch = writeBatch(db);
    batch.delete(classRef);
    await batch.commit();
    return;
  }

  const maxMembersPerBatch = 450;
  for (let i = 0; i < memberDocs.length; i += maxMembersPerBatch) {
    const batch = writeBatch(db);
    const chunk = memberDocs.slice(i, i + maxMembersPerBatch);
    chunk.forEach((memberDoc) => batch.delete(memberDoc.ref));
    if (i + chunk.length >= memberDocs.length) {
      batch.delete(classRef);
    }
    await batch.commit();
  }
}

// ─── Peserta ──────────────────────────────────────────────────────────────────

export function subscribeClassMembers(
  classId: string,
  onData: Listener<ClassMember[]>,
  onError?: ErrorListener,
) {
  return onSnapshot(
    collection(db, "classes", classId, "members"),
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => mapMember(d.id, d.data()))
        .sort((a, b) => a.nama.localeCompare(b.nama));
      onData(items);
    },
    (error) => onError?.(error),
  );
}

export async function findUserByNim(
  nim: string,
): Promise<UserLookup | null> {
  const normalized = nim.trim();
  const usersQuery = query(
    collection(db, "users"),
    where("nim", "==", normalized),
    limit(1),
  );
  const snapshot = await getDocs(usersQuery);

  if (snapshot.empty) return null;

  const userDoc = snapshot.docs[0];
  const data = userDoc.data() as Record<string, unknown>;
  const roles = Array.isArray(data.roles)
    ? data.roles.filter(isRole)
    : [];

  return {
    uid: userDoc.id,
    nama: readString(data.nama),
    nim: readString(data.nim),
    email: readString(data.email),
    roles,
  };
}

export async function getUserProfiles(
  uids: string[],
): Promise<UserLookup[]> {
  const unique = Array.from(new Set(uids.filter((uid) => !!uid)));
  if (unique.length === 0) return [];

  const snapshots = await Promise.all(
    unique.map((uid) => getDoc(doc(db, "users", uid))),
  );

  return snapshots.flatMap((snapshot) => {
    if (!snapshot.exists()) return [];
    const data = snapshot.data() as Record<string, unknown>;
    const roles = Array.isArray(data.roles) ? data.roles.filter(isRole) : [];
    return [
      {
        uid: snapshot.id,
        nama: readString(data.nama),
        nim: readString(data.nim),
        email: readString(data.email),
        roles,
      },
    ];
  });
}

export async function addClassMember(
  classId: string,
  user: UserLookup,
  assistantUids: string[] = [],
): Promise<void> {
  if (assistantUids.includes(user.uid)) {
    throw new Error("Tidak dapat mendaftarkan asisten kelas");
  }

  const batch = writeBatch(db);
  batch.set(doc(db, "classes", classId, "members", user.uid), {
    uid: user.uid,
    nama: user.nama,
    nim: user.nim,
    email: user.email,
    joinedAt: serverTimestamp(),
  });
  batch.update(doc(db, "classes", classId), {
    memberIds: arrayUnion(user.uid),
  });
  await batch.commit();
}

export async function removeClassMember(
  classId: string,
  uid: string,
): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, "classes", classId, "members", uid));
  batch.update(doc(db, "classes", classId), {
    memberIds: arrayRemove(uid),
  });
  await batch.commit();
}

/**
 * Tambahkan satu asisten praktikum (Single Insert) ke kelas serta sinkronkan
 * daftar `assistants` pada seluruh jadwal kelas tersebut (SRS 021).
 */
export async function addClassAssistant(
  classId: string,
  user: UserLookup,
  memberUids: string[] = [],
): Promise<void> {
  if (memberUids.includes(user.uid)) {
    throw new Error("Pengguna terdaftar sebagai praktikan di kelas ini");
  }
  if (!user.roles.includes("asisten") && !user.roles.includes("aslab")) {
    throw new Error("Akun bukan asisten/aslab");
  }

  const schedulesSnapshot = await getDocs(
    query(collection(db, "schedules"), where("classId", "==", classId)),
  );

  const batch = writeBatch(db);
  batch.update(doc(db, "classes", classId), {
    assistants: arrayUnion(user.uid),
  });
  schedulesSnapshot.docs.forEach((scheduleDoc) => {
    batch.update(scheduleDoc.ref, {
      assistants: arrayUnion(user.uid),
      updatedAt: serverTimestamp(),
    });
  });
  await batch.commit();
}

/**
 * Hapus satu asisten praktikum dari kelas serta sinkronkan `assistants` pada
 * seluruh jadwal kelas tersebut (SRS 021).
 */
export async function removeClassAssistant(
  classId: string,
  uid: string,
): Promise<void> {
  const schedulesSnapshot = await getDocs(
    query(collection(db, "schedules"), where("classId", "==", classId)),
  );

  const batch = writeBatch(db);
  batch.update(doc(db, "classes", classId), {
    assistants: arrayRemove(uid),
  });
  schedulesSnapshot.docs.forEach((scheduleDoc) => {
    batch.update(scheduleDoc.ref, {
      assistants: arrayRemove(uid),
      updatedAt: serverTimestamp(),
    });
  });
  await batch.commit();
}

// ─── Perpindahan Anggota Antar-Kelas (SRS 021) ────────────────────────────────

interface ClassMembershipSnapshot {
  memberIds: string[];
  assistants: string[];
}

async function readClassMembership(
  classId: string,
): Promise<ClassMembershipSnapshot> {
  const snapshot = await getDoc(doc(db, "classes", classId));
  if (!snapshot.exists()) {
    throw new Error("Kelas tidak ditemukan");
  }
  const data = snapshot.data() as Record<string, unknown>;
  return {
    memberIds: readStringList(data.memberIds),
    assistants: readStringList(data.assistants),
  };
}

/**
 * Pindahkan praktikan dari kelas asal ke kelas tujuan secara atomik.
 *
 * Mengubah `memberIds` dan subcollection `members/{uid}` pada kedua kelas,
 * tanpa menyentuh collection `schedules` (SRS 021). Praktikan otomatis
 * mengikuti jadwal kelas barunya.
 */
export async function transferStudentBetweenClasses(
  input: TransferStudentInput,
): Promise<void> {
  const { sourceClassId, targetClassId, uid, member } = input;

  if (!uid) throw new Error("Praktikan tidak valid");
  if (sourceClassId === targetClassId) {
    throw new Error("Kelas asal dan kelas tujuan harus berbeda");
  }

  const [source, target] = await Promise.all([
    readClassMembership(sourceClassId),
    readClassMembership(targetClassId),
  ]);

  if (!source.memberIds.includes(uid)) {
    throw new Error("Praktikan tidak terdaftar di kelas asal");
  }
  if (source.assistants.includes(uid)) {
    throw new Error("Praktikan terdaftar sebagai asisten di kelas asal");
  }
  if (target.memberIds.includes(uid)) {
    throw new Error("Praktikan sudah terdaftar di kelas tujuan");
  }
  if (target.assistants.includes(uid)) {
    throw new Error("Praktikan terdaftar sebagai asisten di kelas tujuan");
  }

  const batch = writeBatch(db);

  batch.delete(doc(db, "classes", sourceClassId, "members", uid));
  batch.update(doc(db, "classes", sourceClassId), {
    memberIds: arrayRemove(uid),
  });

  batch.set(doc(db, "classes", targetClassId, "members", uid), {
    uid,
    nama: member.nama,
    nim: member.nim,
    email: member.email,
    joinedAt: serverTimestamp(),
  });
  batch.update(doc(db, "classes", targetClassId), {
    memberIds: arrayUnion(uid),
  });

  await batch.commit();
}

/**
 * Pindahkan asprak/aslab dari kelas asal ke kelas tujuan secara atomik.
 *
 * Memperbarui array `assistants` pada kedua kelas sekaligus menyinkronkan
 * `assistants` pada `schedules` milik masing-masing kelas (sesuai izin
 * `firestore.rules`), tanpa memindahkan dokumen jadwal itu sendiri.
 */
export async function transferAssistantBetweenClasses(
  input: TransferAssistantInput,
): Promise<void> {
  const { sourceClassId, targetClassId, uid } = input;

  if (!uid) throw new Error("Asisten tidak valid");
  if (sourceClassId === targetClassId) {
    throw new Error("Kelas asal dan kelas tujuan harus berbeda");
  }

  const [source, target] = await Promise.all([
    readClassMembership(sourceClassId),
    readClassMembership(targetClassId),
  ]);

  if (!source.assistants.includes(uid)) {
    throw new Error("Asisten tidak terdaftar di kelas asal");
  }
  if (source.memberIds.includes(uid)) {
    throw new Error("Asisten juga terdaftar sebagai praktikan di kelas asal");
  }
  if (target.assistants.includes(uid)) {
    throw new Error("Asisten sudah terdaftar di kelas tujuan");
  }
  if (target.memberIds.includes(uid)) {
    throw new Error("Asisten terdaftar sebagai praktikan di kelas tujuan");
  }

  const [sourceSchedules, targetSchedules] = await Promise.all([
    getDocs(
      query(
        collection(db, "schedules"),
        where("classId", "==", sourceClassId),
      ),
    ),
    getDocs(
      query(
        collection(db, "schedules"),
        where("classId", "==", targetClassId),
      ),
    ),
  ]);

  // Hitung total operasi writeBatch sebelum commit (batas atomik Firestore: 500 operasi)
  // 2 update dokumen kelas (asal & tujuan) + seluruh update dokumen schedules asal dan tujuan
  const totalOperations = 2 + sourceSchedules.size + targetSchedules.size;
  if (totalOperations > 500) {
    throw new Error(
      `Perpindahan asisten dibatalkan: total operasi pembaruan jadwal (${totalOperations}) melebihi batas atomik Firestore (maksimal 500 operasi).`,
    );
  }

  const batch = writeBatch(db);

  batch.update(doc(db, "classes", sourceClassId), {
    assistants: arrayRemove(uid),
  });
  batch.update(doc(db, "classes", targetClassId), {
    assistants: arrayUnion(uid),
  });

  sourceSchedules.docs.forEach((scheduleDoc) => {
    batch.update(scheduleDoc.ref, {
      assistants: arrayRemove(uid),
      updatedAt: serverTimestamp(),
    });
  });
  targetSchedules.docs.forEach((scheduleDoc) => {
    batch.update(scheduleDoc.ref, {
      assistants: arrayUnion(uid),
      updatedAt: serverTimestamp(),
    });
  });

  await batch.commit();
}
