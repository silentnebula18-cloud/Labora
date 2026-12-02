import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import AppIcon, { type AppIconName } from "../../components/AppIcon";
import BottomNavBar from "../../components/BottomNavBar";
import { COLORS, getDisplayName, RADIUS } from "../../constants/theme";
import { useAuth } from "../../context/AuthContext";
import { useSessionAttendanceSummaries } from "../../hooks/useSessionAttendanceSummaries";
import {
  getPeriodRange,
  subscribeAslabDashboard,
  type AslabDashboardData,
  type ClassActivityStatus,
  type DashboardClassSummary,
  type DashboardPeriod,
  type DashboardSession,
  type PeriodRange,
} from "../../services/aslabDashboardService";
import { describeFirestoreError } from "../../services/classService";
import { formatPaymentMethodLabel } from "../../services/paymentService";
import type {
  FineRecord,
  FineStatus,
  PaymentTransaction,
  PaymentTransactionStatus,
} from "../../types";
import {
  formatJam,
  formatRupiah,
  formatTanggal,
  formatTanggalWaktu,
} from "../../utils/format";

const DASHBOARD_PREVIEW_LIMIT = 5;

const CLASS_STATUS_PRIORITY: Record<ClassActivityStatus, number> = {
  ongoing: 0,
  scheduled: 1,
  none: 2,
};

function ShowMoreToggle({
  expanded,
  remaining,
  onToggle,
}: {
  expanded: boolean;
  remaining: number;
  onToggle: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [styles.showMoreBtn, pressed && styles.pressed]}
      onPress={onToggle}
      accessibilityRole="button"
    >
      <Text style={styles.showMoreText}>
        {expanded
          ? "Tampilkan lebih sedikit"
          : `Lihat selengkapnya (${remaining} lainnya)`}
      </Text>
      <AppIcon
        name="chevron-right"
        size={14}
        color={COLORS.primary}
      />
    </Pressable>
  );
}

const PERIOD_OPTIONS: { key: DashboardPeriod; label: string }[] = [
  { key: "day", label: "Hari" },
  { key: "week", label: "Minggu" },
  { key: "month", label: "Bulan" },
];

interface Tone {
  bg: string;
  border: string;
  text: string;
}

const TONES: Record<"success" | "warning" | "danger" | "neutral", Tone> = {
  success: {
    bg: COLORS.successBg,
    border: COLORS.successBorder,
    text: COLORS.successText,
  },
  warning: {
    bg: COLORS.warningBg,
    border: COLORS.warningBorder,
    text: COLORS.warningText,
  },
  danger: {
    bg: COLORS.dangerBg,
    border: COLORS.dangerBorder,
    text: COLORS.dangerText,
  },
  neutral: {
    bg: COLORS.neutralBadgeBg,
    border: COLORS.neutralBadgeBorder,
    text: COLORS.neutralBadgeText,
  },
};

function formatRange(range: PeriodRange): string {
  const end = new Date(range.end.getTime() - 1);
  return `${formatTanggal(range.start)} - ${formatTanggal(end)}`;
}

function classStatusMeta(status: ClassActivityStatus): {
  label: string;
  tone: Tone;
} {
  if (status === "ongoing") {
    return { label: "Berlangsung", tone: TONES.success };
  }
  if (status === "scheduled") {
    return { label: "Terjadwal", tone: TONES.warning };
  }
  return { label: "Tidak ada kegiatan", tone: TONES.neutral };
}

function fineStatusMeta(status: FineStatus): {
  label: string;
  tone: Tone;
} {
  if (status === "paid") return { label: "Lunas", tone: TONES.success };
  if (status === "pending") return { label: "Menunggu", tone: TONES.warning };
  if (status === "failed") return { label: "Gagal", tone: TONES.danger };
  return { label: "Belum Dibayar", tone: TONES.neutral };
}

function paymentStatusMeta(status: PaymentTransactionStatus): {
  label: string;
  tone: Tone;
} {
  if (status === "paid" || status === "success") {
    return { label: "Lunas", tone: TONES.success };
  }
  if (status === "pending") return { label: "Menunggu", tone: TONES.warning };
  if (status === "expired") return { label: "Kedaluwarsa", tone: TONES.neutral };
  return { label: "Gagal", tone: TONES.danger };
}

function StatCard({
  icon,
  label,
  value,
}: {
  icon: AppIconName;
  label: string;
  value: number;
}) {
  return (
    <View style={styles.statCard}>
      <View style={styles.statIconCircle}>
        <AppIcon name={icon} size={18} color={COLORS.primary} />
      </View>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function SectionHeader({
  title,
  subtitle,
  actionLabel,
  onAction,
}: {
  title: string;
  subtitle?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <View style={styles.sectionHeaderRow}>
      <View style={styles.sectionTitleWrap}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {subtitle ? (
          <Text style={styles.sectionSubtitle}>{subtitle}</Text>
        ) : null}
      </View>
      {actionLabel && onAction ? (
        <Pressable
          style={({ pressed }) => [
            styles.sectionAction,
            pressed && styles.pressed,
          ]}
          onPress={onAction}
        >
          <Text style={styles.sectionActionText}>{actionLabel}</Text>
          <AppIcon name="chevron-right" size={14} color={COLORS.primary} />
        </Pressable>
      ) : null}
    </View>
  );
}

function EmptyCard({
  icon = "info",
  title,
  message,
}: {
  icon?: AppIconName;
  title: string;
  message: string;
}) {
  return (
    <View style={styles.emptyCard}>
      <View style={styles.emptyIconCircle}>
        <AppIcon name={icon} size={18} color={COLORS.textSecondary} />
      </View>
      <View style={styles.emptyTextWrap}>
        <Text style={styles.emptyTitle}>{title}</Text>
        <Text style={styles.emptyMessage}>{message}</Text>
      </View>
    </View>
  );
}

function SessionCard({
  session,
  label,
  tone,
}: {
  session: DashboardSession;
  label: string;
  tone: Tone;
}) {
  return (
    <View style={styles.sessionCard}>
      <View style={styles.sessionTopRow}>
        <View style={styles.sessionTitleWrap}>
          <Text style={styles.sessionCourse} numberOfLines={1}>
            {session.mataKuliah || "Mata Kuliah"}
          </Text>
          <Text style={styles.sessionMeta} numberOfLines={1}>
            Kelas {session.kodeKelas || "—"} · Pertemuan{" "}
            {String(session.nomorPraktikum).padStart(2, "0")}
          </Text>
        </View>
        <View
          style={[
            styles.pill,
            { backgroundColor: tone.bg, borderColor: tone.border },
          ]}
        >
          <Text style={[styles.pillText, { color: tone.text }]}>{label}</Text>
        </View>
      </View>

      <View style={styles.sessionDetailRow}>
        <View style={styles.sessionDetailItem}>
          <AppIcon name="calendar" size={14} color={COLORS.textSecondary} />
          <Text style={styles.sessionDetailText} numberOfLines={1}>
            {formatTanggal(session.tanggal)}
          </Text>
        </View>
        <View style={styles.sessionDetailItem}>
          <AppIcon name="clock" size={14} color={COLORS.textSecondary} />
          <Text style={styles.sessionDetailText} numberOfLines={1}>
            {formatJam(session.jamMulai)}-{formatJam(session.jamSelesai)} WIB
          </Text>
        </View>
      </View>

      <View style={styles.sessionLocationRow}>
        <AppIcon name="location" size={14} color={COLORS.primary} />
        <Text style={styles.sessionLocationText} numberOfLines={1}>
          {session.ruang || "Ruang belum diatur"}
        </Text>
      </View>
    </View>
  );
}

function ClassSummaryCard({
  item,
  labName,
}: {
  item: DashboardClassSummary;
  labName?: string;
}) {
  const status = classStatusMeta(item.activityStatus);
  const activeSession = item.currentSession ?? item.nextSession;
  const roomParts: string[] = [];
  if (item.ruang) roomParts.push(item.ruang);
  if (labName && labName !== item.ruang) roomParts.push(labName);
  const location = roomParts.join(" · ") || "Belum diatur";

  return (
    <View style={styles.classCard}>
      <View style={styles.classTopRow}>
        <View style={styles.classTitleWrap}>
          <Text style={styles.classCourse} numberOfLines={1}>
            {item.mataKuliah || "Mata Kuliah"}
          </Text>
          <Text style={styles.classMeta} numberOfLines={1}>
            Kelas {item.kodeKelas || "—"} · {item.memberCount} praktikan ·{" "}
            {item.assistantCount} asisten
          </Text>
        </View>
        <View
          style={[
            styles.pill,
            {
              backgroundColor: status.tone.bg,
              borderColor: status.tone.border,
            },
          ]}
        >
          <Text style={[styles.pillText, { color: status.tone.text }]}>
            {status.label}
          </Text>
        </View>
      </View>

      <View style={styles.cardDivider} />

      <View style={styles.classInfoRow}>
        <AppIcon name="location" size={14} color={COLORS.textSecondary} />
        <Text style={styles.classInfoText} numberOfLines={1}>
          {location}
        </Text>
      </View>

      {activeSession ? (
        <>
          <View style={styles.classInfoRow}>
            <AppIcon name="calendar" size={14} color={COLORS.textSecondary} />
            <Text style={styles.classInfoText} numberOfLines={1}>
              {formatTanggal(activeSession.tanggal)}
            </Text>
          </View>
          <View style={[styles.classInfoRow, styles.classInfoRowLast]}>
            <AppIcon name="clock" size={14} color={COLORS.textSecondary} />
            <Text style={styles.classInfoText} numberOfLines={1}>
              {formatJam(activeSession.jamMulai)}–
              {formatJam(activeSession.jamSelesai)} WIB
            </Text>
          </View>
        </>
      ) : (
        <Text style={styles.classEmptyText}>
          Tidak ada kegiatan praktikum pada periode ini.
        </Text>
      )}
    </View>
  );
}

function AttendanceStat({
  label,
  value,
  tone,
}: {
  label: string;
  value?: number;
  tone: Tone;
}) {
  return (
    <View style={styles.attendanceStat}>
      <Text style={[styles.attendanceValue, { color: tone.text }]}>
        {typeof value === "number" ? value : "—"}
      </Text>
      <Text style={styles.attendanceLabel}>{label}</Text>
    </View>
  );
}

function HistoryCard({
  session,
  summary,
}: {
  session: DashboardSession;
  summary?: { hadir: number; izin: number; total: number };
}) {
  return (
    <View style={styles.historyCard}>
      <View style={styles.historyTopRow}>
        <View style={styles.historyTitleWrap}>
          <Text style={styles.historyCourse} numberOfLines={1}>
            {session.mataKuliah || "Mata Kuliah"}
          </Text>
          <Text style={styles.historyMeta} numberOfLines={1}>
            Kelas {session.kodeKelas || "—"} · Pertemuan{" "}
            {String(session.nomorPraktikum).padStart(2, "0")}
          </Text>
        </View>
        <View style={[styles.pill, styles.historyPill]}>
          <Text style={[styles.pillText, { color: COLORS.neutralBadgeText }]}>
            Selesai
          </Text>
        </View>
      </View>

      <View style={styles.historyInfoRow}>
        <View style={styles.sessionDetailItem}>
          <AppIcon name="calendar" size={14} color={COLORS.textSecondary} />
          <Text style={styles.sessionDetailText} numberOfLines={1}>
            {formatTanggal(session.tanggal)}
          </Text>
        </View>
        <View style={styles.sessionDetailItem}>
          <AppIcon name="clock" size={14} color={COLORS.textSecondary} />
          <Text style={styles.sessionDetailText} numberOfLines={1}>
            {formatJam(session.jamMulai)}-{formatJam(session.jamSelesai)} WIB
          </Text>
        </View>
      </View>

      <View style={styles.attendanceRow}>
        <AttendanceStat label="Hadir" value={summary?.hadir} tone={TONES.success} />
        <AttendanceStat label="Izin" value={summary?.izin} tone={TONES.warning} />
        <AttendanceStat label="Tercatat" value={summary?.total} tone={TONES.neutral} />
      </View>
    </View>
  );
}

function FinanceStat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: Tone;
}) {
  return (
    <View style={styles.financeStat}>
      <Text style={styles.financeStatLabel}>{label}</Text>
      <Text style={[styles.financeStatValue, { color: tone.text }]}>
        {formatRupiah(value)}
      </Text>
    </View>
  );
}

function TransactionRow({ transaction }: { transaction: PaymentTransaction }) {
  const status = paymentStatusMeta(
    transaction.transactionStatus === "success" ? "paid" : transaction.status,
  );
  const date = transaction.paidAt ?? transaction.createdAt;
  const titleText = transaction.nama || transaction.orderId || "Transaksi";
  const courseDetail = [
    transaction.mataKuliah,
    transaction.paymentType
      ? formatPaymentMethodLabel(transaction.paymentType)
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={styles.transactionRow}>
      <View style={styles.transactionIconCircle}>
        <AppIcon name="receipt" size={16} color={COLORS.primary} />
      </View>
      <View style={styles.transactionBody}>
        <Text style={styles.transactionTitle} numberOfLines={1}>
          {titleText}
        </Text>
        {courseDetail ? (
          <Text style={styles.transactionMeta} numberOfLines={1}>
            {courseDetail}
          </Text>
        ) : null}
        <Text style={styles.transactionMeta} numberOfLines={1}>
          {date ? formatTanggalWaktu(date) : "Tanggal tidak tersedia"}
        </Text>
      </View>
      <View style={styles.transactionRight}>
        <Text style={styles.transactionAmount}>
          {formatRupiah(transaction.nominal)}
        </Text>
        <View
          style={[
            styles.pill,
            { backgroundColor: status.tone.bg, borderColor: status.tone.border },
          ]}
        >
          <Text style={[styles.pillText, { color: status.tone.text }]}>
            {status.label}
          </Text>
        </View>
      </View>
    </View>
  );
}

function FineRow({ fine }: { fine: FineRecord }) {
  const status = fineStatusMeta(fine.status);

  return (
    <View style={styles.fineRow}>
      <View style={styles.fineBody}>
        <Text style={styles.fineName} numberOfLines={1}>
          {fine.nama || "Praktikan"}
        </Text>
        <Text style={styles.fineMeta} numberOfLines={1}>
          {fine.mataKuliah || "Mata Kuliah"} · {fine.kodeKelas || "—"} ·
          Pertemuan {fine.nomorPraktikum}
        </Text>
        <Text style={styles.fineMeta} numberOfLines={1}>
          {fine.nim ? `NIM ${fine.nim}` : "NIM —"}
        </Text>
      </View>
      <View style={styles.fineRight}>
        <Text style={styles.fineAmount}>{formatRupiah(fine.nominal)}</Text>
        <View
          style={[
            styles.pill,
            { backgroundColor: status.tone.bg, borderColor: status.tone.border },
          ]}
        >
          <Text style={[styles.pillText, { color: status.tone.text }]}>
            {status.label}
          </Text>
        </View>
      </View>
    </View>
  );
}

export default function AslabHomeScreen() {
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const [period, setPeriod] = useState<DashboardPeriod>("week");
  const [data, setData] = useState<AslabDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [showAllHistory, setShowAllHistory] = useState(false);
  const [showAllClasses, setShowAllClasses] = useState(false);
  const [showAllTransactions, setShowAllTransactions] = useState(false);
  const [showAllFines, setShowAllFines] = useState(false);

  useEffect(() => {
    const unsubscribe = subscribeAslabDashboard(
      period,
      (next) => {
        setData(next);
        setLoading(false);
      },
      (err) => {
        setError(describeFirestoreError(err));
        setLoading(false);
      },
    );

    return unsubscribe;
  }, [period, reloadToken]);

  function handlePeriodChange(next: DashboardPeriod) {
    if (next === period) return;
    setPeriod(next);
    setLoading(true);
    setError(null);
    setData(null);
    setShowAllHistory(false);
    setShowAllClasses(false);
    setShowAllTransactions(false);
    setShowAllFines(false);
  }

  function handleRetry() {
    setLoading(true);
    setError(null);
    setData(null);
    setReloadToken((value) => value + 1);
  }

  const historyIds = useMemo(
    () => data?.historySessions.map((session) => session.id) ?? [],
    [data?.historySessions],
  );
  const attendanceSummaries = useSessionAttendanceSummaries(historyIds);

  const sortedClasses = useMemo(() => {
    const list = data?.classes ?? [];
    return [...list].sort((a, b) => {
      const rankDiff =
        CLASS_STATUS_PRIORITY[a.activityStatus] -
        CLASS_STATUS_PRIORITY[b.activityStatus];
      if (rankDiff !== 0) return rankDiff;
      const course = a.mataKuliah.localeCompare(b.mataKuliah, "id", {
        sensitivity: "base",
      });
      if (course !== 0) return course;
      return a.kodeKelas.localeCompare(b.kodeKelas);
    });
  }, [data?.classes]);

  const labNameById = useMemo(() => {
    const map: Record<string, string> = {};
    data?.laboratories.forEach((lab) => {
      map[lab.id] = lab.nama;
    });
    return map;
  }, [data?.laboratories]);

  const warnings = useMemo(
    () => Array.from(new Set(data?.warnings ?? [])),
    [data?.warnings],
  );

  const range = data?.range ?? getPeriodRange(period);
  const rangeText = formatRange(range);

  const visibleHistory = showAllHistory
    ? (data?.historySessions ?? [])
    : (data?.historySessions.slice(0, DASHBOARD_PREVIEW_LIMIT) ?? []);
  const visibleClasses = showAllClasses
    ? sortedClasses
    : sortedClasses.slice(0, DASHBOARD_PREVIEW_LIMIT);
  const visibleTransactions = showAllTransactions
    ? (data?.finance.transactions ?? [])
    : (data?.finance.transactions.slice(0, DASHBOARD_PREVIEW_LIMIT) ?? []);
  const visibleFines = showAllFines
    ? (data?.finance.fines ?? [])
    : (data?.finance.fines.slice(0, DASHBOARD_PREVIEW_LIMIT) ?? []);

  return (
    <SafeAreaView style={styles.safe} edges={["left", "right", "bottom"]}>
      <StatusBar style="dark" />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          { paddingTop: Math.max(insets.top + 14, 24) },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Header Bersih: Hi, <Nama> + subjudul singkat 1 baris */}
        <View style={styles.headerRow}>
          <View style={styles.headerTextWrap}>
            <Text
              style={styles.headerTitle}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              Hi, {getDisplayName(user?.nama, 3)}
            </Text>
            <Text
              style={styles.headerSubtitle}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              Selamat datang di Dashboard Aslab.
            </Text>
          </View>
        </View>

        <View style={styles.periodCard}>
          <View style={styles.periodTopRow}>
            <View style={styles.periodTextWrap}>
              <Text style={styles.periodTitle}>{range.label}</Text>
              <Text style={styles.periodRange}>{rangeText}</Text>
            </View>
            {loading ? (
              <ActivityIndicator size="small" color={COLORS.primary} />
            ) : null}
          </View>

          <View style={styles.segmentTrack}>
            {PERIOD_OPTIONS.map((option) => {
              const active = period === option.key;
              return (
                <Pressable
                  key={option.key}
                  style={({ pressed }) => [
                    styles.segment,
                    active && styles.segmentActive,
                    pressed && styles.pressed,
                  ]}
                  onPress={() => handlePeriodChange(option.key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text
                    style={[
                      styles.segmentText,
                      active && styles.segmentTextActive,
                    ]}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {error && data ? (
          <View style={styles.errorBox}>
            <AppIcon name="alert" size={16} color={COLORS.dangerText} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        {!data && loading ? (
          <View style={styles.stateCard}>
            <ActivityIndicator size="large" color={COLORS.primary} />
            <Text style={styles.stateTitle}>Memuat dashboard</Text>
            <Text style={styles.stateMessage}>
              Mengambil data kelas, laboratorium, jadwal, dan keuangan.
            </Text>
          </View>
        ) : null}

        {!data && !loading && error ? (
          <View style={styles.stateCard}>
            <View style={styles.stateIconCircle}>
              <AppIcon name="alert" size={24} color={COLORS.dangerText} />
            </View>
            <Text style={styles.stateTitle}>Dashboard gagal dimuat</Text>
            <Text style={styles.stateMessage}>{error}</Text>
            <Pressable
              style={({ pressed }) => [
                styles.retryButton,
                pressed && styles.pressed,
              ]}
              onPress={handleRetry}
            >
              <Text style={styles.retryButtonText}>Coba lagi</Text>
            </Pressable>
          </View>
        ) : null}

        {data ? (
          <>
            {warnings.length > 0 ? (
              <View style={styles.warningBox}>
                <AppIcon name="info" size={16} color={COLORS.warningText} />
                <View style={styles.warningTextWrap}>
                  {warnings.map((warning) => (
                    <Text key={warning} style={styles.warningText}>
                      {warning}
                    </Text>
                  ))}
                </View>
              </View>
            ) : null}

            <View style={styles.statsRow}>
              <StatCard
                icon="flask"
                label="Laboratorium"
                value={data.totalLaboratories}
              />
              <StatCard icon="book" label="Kelas" value={data.totalClasses} />
            </View>
            <View style={styles.statsRow}>
              <StatCard
                icon="users"
                label="Praktikan"
                value={data.totalStudents}
              />
              <StatCard
                icon="user-round-check"
                label="Asisten"
                value={data.totalAssistants}
              />
            </View>

            {/* 1. Jadwal Berlangsung (tampilkan semua) */}
            <SectionHeader
              title="Jadwal Berlangsung"
              subtitle={`${data.ongoingSessions.length} sesi aktif`}
            />
            {data.ongoingSessions.length === 0 ? (
              <EmptyCard
                icon="clock"
                title="Tidak ada sesi berlangsung"
                message="Sesi yang sedang aktif akan tampil di sini."
              />
            ) : (
              data.ongoingSessions.map((session) => (
                <SessionCard
                  key={session.id}
                  session={session}
                  label="Berlangsung"
                  tone={TONES.success}
                />
              ))
            )}

            {/* 2. Jadwal Akan Datang (tampilkan semua) */}
            <SectionHeader
              title="Jadwal Akan Datang"
              subtitle={`${data.upcomingSessions.length} sesi terjadwal`}
            />
            {data.upcomingSessions.length === 0 ? (
              <EmptyCard
                icon="calendar"
                title="Belum ada jadwal berikutnya"
                message="Jadwal baru pada periode ini akan muncul otomatis."
              />
            ) : (
              data.upcomingSessions.map((session) => (
                <SessionCard
                  key={session.id}
                  session={session}
                  label="Terjadwal"
                  tone={TONES.warning}
                />
              ))
            )}

            {/* 3. Riwayat Kegiatan (maks. 5 + Lihat selengkapnya) */}
            <SectionHeader
              title="Riwayat Kegiatan"
              subtitle={`${data.historySessions.length} sesi selesai`}
            />
            {data.historySessions.length === 0 ? (
              <EmptyCard
                icon="clipboard"
                title="Belum ada riwayat kegiatan"
                message="Sesi yang telah selesai akan tampil di sini."
              />
            ) : (
              <>
                {visibleHistory.map((session) => (
                  <HistoryCard
                    key={session.id}
                    session={session}
                    summary={attendanceSummaries[session.id]}
                  />
                ))}
                {data.historySessions.length > DASHBOARD_PREVIEW_LIMIT ? (
                  <ShowMoreToggle
                    expanded={showAllHistory}
                    remaining={
                      data.historySessions.length - DASHBOARD_PREVIEW_LIMIT
                    }
                    onToggle={() => setShowAllHistory((prev) => !prev)}
                  />
                ) : null}
              </>
            )}

            {/* 4. Kelas & Laboratorium (prioritas aktif/terjadwal, maks. 5 + Lihat selengkapnya) */}
            <SectionHeader
              title="Kelas & Laboratorium"
              subtitle={`${data.totalClasses} kelas · ${data.totalLaboratories} lab`}
              actionLabel="Kelola"
              onAction={() => router.push("/aslab/laboratorium" as any)}
            />
            {sortedClasses.length === 0 ? (
              <EmptyCard
                icon="book"
                title="Belum ada kelas"
                message="Tambahkan kelas dan laboratorium melalui menu Kelola."
              />
            ) : (
              <>
                {visibleClasses.map((item) => (
                  <ClassSummaryCard
                    key={item.id}
                    item={item}
                    labName={item.labId ? labNameById[item.labId] : undefined}
                  />
                ))}
                {sortedClasses.length > DASHBOARD_PREVIEW_LIMIT ? (
                  <ShowMoreToggle
                    expanded={showAllClasses}
                    remaining={sortedClasses.length - DASHBOARD_PREVIEW_LIMIT}
                    onToggle={() => setShowAllClasses((prev) => !prev)}
                  />
                ) : null}
              </>
            )}

            {/* 5. Riwayat Keuangan & Denda (maks. 5 + Lihat selengkapnya) */}
            <SectionHeader
              title="Riwayat Keuangan"
              subtitle={data.range.label}
            />
            <View style={styles.financeGrid}>
              <FinanceStat
                label="Total Denda"
                value={data.finance.totalFines}
                tone={TONES.neutral}
              />
              <FinanceStat
                label="Sudah Dibayar"
                value={data.finance.totalPaid}
                tone={TONES.success}
              />
              <FinanceStat
                label="Belum Dibayar"
                value={data.finance.totalUnpaid}
                tone={TONES.danger}
              />
            </View>
            <Text style={styles.financeCountText}>
              {data.finance.paidCount} denda lunas · {data.finance.unpaidCount}{" "}
              denda belum lunas · {data.finance.transactionCount} transaksi
            </Text>

            <Text style={styles.subsectionTitle}>Transaksi Pembayaran</Text>
            {data.finance.transactions.length === 0 ? (
              <EmptyCard
                icon="file-text"
                title="Belum ada transaksi"
                message="Transaksi pembayaran denda pada periode ini akan tampil di sini."
              />
            ) : (
              <>
                {visibleTransactions.map((transaction) => (
                  <TransactionRow
                    key={transaction.orderId}
                    transaction={transaction}
                  />
                ))}
                {data.finance.transactions.length > DASHBOARD_PREVIEW_LIMIT ? (
                  <ShowMoreToggle
                    expanded={showAllTransactions}
                    remaining={
                      data.finance.transactions.length - DASHBOARD_PREVIEW_LIMIT
                    }
                    onToggle={() => setShowAllTransactions((prev) => !prev)}
                  />
                ) : null}
              </>
            )}

            {data.finance.fines.length > 0 ? (
              <>
                <Text style={styles.subsectionTitle}>Denda Terbaru</Text>
                {visibleFines.map((fine) => (
                  <FineRow key={fine.fineId} fine={fine} />
                ))}
                {data.finance.fines.length > DASHBOARD_PREVIEW_LIMIT ? (
                  <ShowMoreToggle
                    expanded={showAllFines}
                    remaining={
                      data.finance.fines.length - DASHBOARD_PREVIEW_LIMIT
                    }
                    onToggle={() => setShowAllFines((prev) => !prev)}
                  />
                ) : null}
              </>
            ) : null}

            <Text style={styles.footerText}>
              Diperbarui {formatJam(data.generatedAt)} WIB · {data.range.label}
            </Text>
          </>
        ) : null}
      </ScrollView>

      <BottomNavBar role="aslab" activeTab="beranda" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.surfaceSubtle,
  },
  scroll: {
    flex: 1,
    backgroundColor: COLORS.surfaceSubtle,
  },
  content: {
    paddingHorizontal: 16,
    paddingBottom: 28,
  },
  pressed: {
    opacity: 0.86,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 16,
  },
  headerTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 22,
    color: COLORS.textPrimary,
    letterSpacing: -0.2,
  },
  headerSubtitle: {
    fontSize: 12.5,
    lineHeight: 18,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  periodCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 14,
  },
  periodTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    marginBottom: 10,
  },
  periodTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  periodTitle: {
    fontSize: 14,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  periodRange: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  segmentTrack: {
    flexDirection: "row",
    backgroundColor: COLORS.segmentedTrack,
    borderRadius: RADIUS.md,
    padding: 3,
    gap: 3,
  },
  segment: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 8,
    borderRadius: RADIUS.sm,
  },
  segmentActive: {
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  segmentText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  segmentTextActive: {
    color: COLORS.primary,
    fontWeight: "800",
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.dangerBg,
    borderWidth: 1,
    borderColor: COLORS.dangerBorder,
    borderRadius: RADIUS.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: COLORS.dangerDark,
    fontWeight: "600",
  },
  warningBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    backgroundColor: COLORS.warningBg,
    borderWidth: 1,
    borderColor: COLORS.warningBorder,
    borderRadius: RADIUS.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
  },
  warningTextWrap: {
    flex: 1,
    gap: 2,
  },
  warningText: {
    fontSize: 11.5,
    lineHeight: 16,
    color: COLORS.warningText,
    fontWeight: "600",
  },
  stateCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 4,
  },
  stateIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: COLORS.dangerBg,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  stateTitle: {
    fontSize: 15,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  stateMessage: {
    fontSize: 12.5,
    lineHeight: 18,
    color: COLORS.textSecondary,
    textAlign: "center",
  },
  retryButton: {
    marginTop: 8,
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.md,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  retryButtonText: {
    color: COLORS.textOnPrimary,
    fontSize: 13,
    fontWeight: "800",
  },
  statsRow: {
    flexDirection: "row",
    gap: 12,
    marginBottom: 12,
  },
  statCard: {
    flex: 1,
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 15,
  },
  statIconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.primarySoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  statValue: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  statLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginTop: 22,
    marginBottom: 10,
  },
  sectionTitleWrap: {
    flex: 1,
    minWidth: 0,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: COLORS.textPrimary,
    letterSpacing: -0.1,
  },
  sectionSubtitle: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  sectionAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingVertical: 4,
    paddingLeft: 8,
  },
  sectionActionText: {
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.primary,
  },
  emptyCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 12,
  },
  emptyIconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.neutralBadgeBg,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  emptyTitle: {
    fontSize: 13.5,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  emptyMessage: {
    fontSize: 12,
    lineHeight: 17,
    color: COLORS.textSecondary,
  },
  sessionCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 12,
  },
  sessionTopRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  sessionTitleWrap: {
    flex: 1,
    minWidth: 0,
  },
  sessionCourse: {
    fontSize: 14.5,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  sessionMeta: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 3,
  },
  pill: {
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    alignSelf: "flex-start",
  },
  pillText: {
    fontSize: 11,
    fontWeight: "700",
  },
  sessionDetailRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 14,
    marginTop: 12,
  },
  sessionDetailItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  sessionDetailText: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: "600",
  },
  sessionLocationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 10,
    backgroundColor: COLORS.primarySurface,
    borderRadius: RADIUS.sm,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  sessionLocationText: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.primary,
  },
  classCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 12,
  },
  classTopRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  classTitleWrap: {
    flex: 1,
    minWidth: 0,
  },
  classCourse: {
    fontSize: 14.5,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  classMeta: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 3,
  },
  cardDivider: {
    height: 1,
    backgroundColor: COLORS.divider,
    marginVertical: 12,
  },
  classInfoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 7,
  },
  classInfoRowLast: {
    marginBottom: 0,
  },
  classInfoText: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: "600",
  },
  classEmptyText: {
    fontSize: 12,
    lineHeight: 17,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  historyCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 12,
  },
  historyTopRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  historyTitleWrap: {
    flex: 1,
    minWidth: 0,
  },
  historyCourse: {
    fontSize: 14.5,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  historyMeta: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 3,
  },
  historyPill: {
    backgroundColor: COLORS.neutralBadgeBg,
    borderColor: COLORS.neutralBadgeBorder,
  },
  historyInfoRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 14,
    marginTop: 11,
  },
  attendanceRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 12,
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: RADIUS.md,
    padding: 10,
  },
  attendanceStat: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 4,
  },
  attendanceValue: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: "800",
  },
  attendanceLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  financeGrid: {
    flexDirection: "row",
    gap: 10,
  },
  financeStat: {
    flex: 1,
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 13,
  },
  financeStatLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.textSecondary,
    marginBottom: 5,
  },
  financeStatValue: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "800",
  },
  financeCountText: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 10,
    marginBottom: 4,
  },
  subsectionTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textPrimary,
    marginTop: 16,
    marginBottom: 10,
  },
  transactionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    marginBottom: 10,
  },
  transactionIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: COLORS.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  transactionBody: {
    flex: 1,
    minWidth: 0,
  },
  transactionTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  transactionMeta: {
    fontSize: 11,
    color: COLORS.textSecondary,
    marginTop: 3,
  },
  transactionRight: {
    alignItems: "flex-end",
    gap: 5,
  },
  transactionAmount: {
    fontSize: 13,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  fineRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    marginBottom: 10,
  },
  fineBody: {
    flex: 1,
    minWidth: 0,
  },
  fineName: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  fineMeta: {
    fontSize: 11,
    color: COLORS.textSecondary,
    marginTop: 3,
  },
  fineRight: {
    alignItems: "flex-end",
    gap: 5,
  },
  fineAmount: {
    fontSize: 13,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  showMoreBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    marginTop: 2,
    marginBottom: 8,
  },
  showMoreText: {
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.primary,
  },
  footerText: {
    fontSize: 11,
    color: COLORS.textMuted,
    textAlign: "center",
    marginTop: 20,
  },
});
