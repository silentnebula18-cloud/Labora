import { router, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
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
import { WebView, type WebViewNavigation } from "react-native-webview";

import AppIcon from "../../../components/AppIcon";
import { COLORS, RADIUS } from "../../../constants/theme";
import { useAuth } from "../../../context/AuthContext";
import { useSession } from "../../../context/SessionContext";
import { describeFirestoreError } from "../../../services/classService";
import {
  createFinePaymentTransaction,
  subscribeStudentFines,
  subscribeStudentPaymentTransactions,
  syncPaymentTransactionStatus,
} from "../../../services/paymentService";
import { ensureLateFineForAttendance } from "../../../services/sessionService";
import type {
  FineRecord,
  FineStatus,
  PaymentTransaction,
} from "../../../types";
import { formatRupiah, formatTanggalWaktu } from "../../../utils/format";

// ─── Konstanta & Konfigurasi 4 Status (Bahasa Indonesia) ──────────────────────

const PAYMENT_EXPIRY_MS = 24 * 60 * 60 * 1000;

type TagihanFilter = "all" | "unpaid" | "pending" | "failed";

const STATUS_UI_CONFIG: Record<
  FineStatus,
  {
    label: string;
    shortDesc: string;
    bg: string;
    border: string;
    text: string;
  }
> = {
  unpaid: {
    label: "Belum Dibayar",
    shortDesc: "Transaksi pembayaran belum dimulai.",
    bg: COLORS.neutralBadgeBg,
    border: COLORS.neutralBadgeBorder,
    text: COLORS.neutralBadgeText,
  },
  pending: {
    label: "Menunggu",
    shortDesc:
      "Transaksi sedang diproses. Segera selesaikan pembayaran sebelum batas waktu berakhir.",
    bg: COLORS.warningBg,
    border: COLORS.warningBorder,
    text: COLORS.warningText,
  },
  failed: {
    label: "Gagal",
    shortDesc:
      "Pembayaran gagal atau kedaluwarsa. Pembayaran dapat dicoba kembali.",
    bg: COLORS.dangerBg,
    border: COLORS.dangerBorder,
    text: COLORS.dangerDark,
  },
  paid: {
    label: "Lunas",
    shortDesc: "Pembayaran telah berhasil diverifikasi.",
    bg: COLORS.successBg,
    border: COLORS.successBorder,
    text: COLORS.successText,
  },
};

function formatRemainingDuration(
  expiresAt: Date | null | undefined,
  nowEpoch: number,
): { label: string; expired: boolean } | null {
  if (!expiresAt) return null;
  const diffMs = expiresAt.getTime() - nowEpoch;
  if (diffMs <= 0) {
    return { label: "Batas waktu berakhir", expired: true };
  }
  const totalMinutes = Math.ceil(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) {
    return {
      label: `Sisa waktu: ${hours} jam ${minutes} menit`,
      expired: false,
    };
  }
  if (hours > 0) {
    return { label: `Sisa waktu: ${hours} jam`, expired: false };
  }
  return { label: `Sisa waktu: ${minutes} menit`, expired: false };
}

interface ActiveCheckout {
  fine: FineRecord;
  orderId: string;
  redirectUrl: string;
}

interface FeedbackState {
  type: "success" | "warning" | "error";
  title: string;
  message: string;
}

export default function PraktikanDendaScreen() {
  const { user } = useAuth();
  const { myAttendances } = useSession();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ tab?: string }>();

  const [activeTab, setActiveTab] = useState<"tagihan" | "riwayat">(
    params.tab === "riwayat" ? "riwayat" : "tagihan",
  );
  const [prevParamTab, setPrevParamTab] = useState(params.tab);
  if (params.tab !== prevParamTab) {
    setPrevParamTab(params.tab);
    if (params.tab === "riwayat" || params.tab === "tagihan") {
      setActiveTab(params.tab);
    }
  }

  const [tagihanFilter, setTagihanFilter] = useState<TagihanFilter>("all");
  const [nowEpoch, setNowEpoch] = useState(() => Date.now());

  const [fines, setFines] = useState<FineRecord[]>([]);
  const [finesLoading, setFinesLoading] = useState(true);
  const [finesError, setFinesError] = useState<string | null>(null);

  const [transactions, setTransactions] = useState<PaymentTransaction[]>([]);

  const [payingFineId, setPayingFineId] = useState<string | null>(null);
  const [syncingOrderId, setSyncingOrderId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const [checkout, setCheckout] = useState<ActiveCheckout | null>(null);
  const [webViewLoading, setWebViewLoading] = useState(true);
  const closingCheckoutRef = useRef(false);
  const syncedLateSessionsRef = useRef<Set<string>>(new Set());

  // Pulihkan otomatis tagihan denda untuk presensi berstatus terlambat yang
  // sebelumnya belum sempat menerbitkan dokumen di koleksi `fines`.
  useEffect(() => {
    if (!user?.id || myAttendances.length === 0) return;

    const missingFineItems = myAttendances.filter(
      (att) =>
        att.latenessStatus === "late" &&
        !att.fineId &&
        att.session &&
        !syncedLateSessionsRef.current.has(att.sessionId),
    );
    if (missingFineItems.length === 0) return;

    missingFineItems.forEach((att) => {
      syncedLateSessionsRef.current.add(att.sessionId);
      void ensureLateFineForAttendance(att.session, att, {
        nama: user.nama,
        nim: user.nim,
      }).catch((err) => {
        console.warn("[PraktikanDendaScreen] ensureLateFine error:", err);
        setFinesError(
          `Sebagian tagihan denda terlambat belum tersimpan: ${describeFirestoreError(err)}`,
        );
      });
    });
  }, [myAttendances, user?.id, user?.nama, user?.nim]);

  // Perbarui sisa waktu (jam & menit) setiap 30 detik
  useEffect(() => {
    const timer = setInterval(() => {
      setNowEpoch(Date.now());
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  // 1. Pantau seluruh tagihan denda milik praktikan secara real-time (`fines`)
  useEffect(() => {
    if (!user?.id) return;
    const unsubscribe = subscribeStudentFines(
      user.id,
      (items) => {
        setFines(items);
        setFinesError(null);
        setFinesLoading(false);
      },
      (err) => {
        setFinesError(describeFirestoreError(err));
        setFinesLoading(false);
      },
    );
    return unsubscribe;
  }, [user?.id]);

  // 2. Pantau transaksi pembayaran untuk waktu transaksi & batas waktu (`paymentTransactions`)
  useEffect(() => {
    if (!user?.id) return;
    const unsubscribe = subscribeStudentPaymentTransactions(
      user.id,
      (items) => {
        setTransactions(items);
      },
      () => undefined,
    );
    return unsubscribe;
  }, [user?.id]);

  // Pemetaan transaksi terbaru berdasarkan orderId maupun fineId
  const txByOrderId = useMemo(() => {
    const map = new Map<string, PaymentTransaction>();
    transactions.forEach((tx) => map.set(tx.orderId, tx));
    return map;
  }, [transactions]);

  const latestTxByFineId = useMemo(() => {
    const map = new Map<string, PaymentTransaction>();
    transactions.forEach((tx) => {
      if (tx.fineId && !map.has(tx.fineId)) {
        map.set(tx.fineId, tx);
      }
    });
    return map;
  }, [transactions]);

  // Tab Tagihan: hanya status unpaid, pending, failed
  const activeFines = useMemo(
    () => fines.filter((f) => f.status !== "paid"),
    [fines],
  );

  // Tab Riwayat Pembayaran: hanya status paid (Lunas)
  const paidFines = useMemo(
    () =>
      fines
        .filter((f) => f.status === "paid")
        .sort((a, b) => {
          const tA = a.paidAt?.getTime() ?? a.updatedAt?.getTime() ?? 0;
          const tB = b.paidAt?.getTime() ?? b.updatedAt?.getTime() ?? 0;
          return tB - tA;
        }),
    [fines],
  );

  const filterCounts = useMemo(() => {
    let unpaid = 0;
    let pending = 0;
    let failed = 0;
    activeFines.forEach((f) => {
      if (f.status === "unpaid") unpaid += 1;
      else if (f.status === "pending") pending += 1;
      else if (f.status === "failed") failed += 1;
    });
    return {
      all: activeFines.length,
      unpaid,
      pending,
      failed,
    };
  }, [activeFines]);

  const filteredActiveFines = useMemo(() => {
    if (tagihanFilter === "all") return activeFines;
    return activeFines.filter((f) => f.status === tagihanFilter);
  }, [activeFines, tagihanFilter]);

  const summary = useMemo(() => {
    const unpaidTotal = activeFines.reduce((sum, f) => sum + f.nominal, 0);
    const paidTotal = paidFines.reduce((sum, f) => sum + f.nominal, 0);
    return {
      unpaidTotal,
      paidTotal,
      activeCount: activeFines.length,
      paidCount: paidFines.length,
    };
  }, [activeFines, paidFines]);

  const resolveLinkedTransaction = useCallback(
    (fine: FineRecord): PaymentTransaction | null => {
      if (fine.latestOrderId) {
        const direct = txByOrderId.get(fine.latestOrderId);
        if (direct) return direct;
      }
      return latestTxByFineId.get(fine.fineId) ?? null;
    },
    [txByOrderId, latestTxByFineId],
  );

  const resolvePendingExpiry = useCallback(
    (fine: FineRecord, tx: PaymentTransaction | null): Date | null => {
      if (fine.status !== "pending") return null;
      if (fine.pendingExpiresAt) return fine.pendingExpiresAt;
      if (tx?.expiresAt) return tx.expiresAt;
      const baseTime = tx?.createdAt ?? fine.updatedAt;
      if (baseTime) {
        return new Date(baseTime.getTime() + PAYMENT_EXPIRY_MS);
      }
      return null;
    },
    [],
  );

  const handleVerifyOrderStatus = useCallback(
    async (orderId: string) => {
      if (!orderId || syncingOrderId === orderId) return;
      setSyncingOrderId(orderId);

      try {
        const res = await syncPaymentTransactionStatus(orderId);
        if (
          res.transactionStatus === "success" ||
          res.transactionStatus === "failed"
        ) {
          // Notifikasi hasil pembayaran sudah ditampilkan melalui InAppNotificationToast (+ FCM)
          setFeedback(null);
        } else {
          setFeedback({
            type: "warning",
            title: "Menunggu Pembayaran",
            message:
              "Transaksi sedang dalam proses. Segera selesaikan pembayaran sebelum batas waktu 24 jam berakhir.",
          });
        }
      } catch (err) {
        setFeedback({
          type: "error",
          title: "Gagal Memeriksa Status",
          message:
            err instanceof Error
              ? err.message
              : "Status pembayaran belum dapat diperiksa saat ini. Coba beberapa saat lagi.",
        });
      } finally {
        setSyncingOrderId(null);
      }
    },
    [syncingOrderId],
  );

  const handleCloseCheckout = useCallback(async () => {
    if (closingCheckoutRef.current) return;
    closingCheckoutRef.current = true;

    const current = checkout;
    setCheckout(null);
    setWebViewLoading(true);

    if (current) {
      await handleVerifyOrderStatus(current.orderId);
    }

    closingCheckoutRef.current = false;
  }, [checkout, handleVerifyOrderStatus]);

  async function handlePayFine(fine: FineRecord, forceNew = false) {
    if (!user || payingFineId) return;
    setPayingFineId(fine.fineId);
    setFeedback(null);

    try {
      const tx = await createFinePaymentTransaction(fine.fineId, { forceNew });

      if (Platform.OS === "web") {
        await WebBrowser.openBrowserAsync(tx.redirectUrl);
        await handleVerifyOrderStatus(tx.orderId);
      } else {
        setWebViewLoading(true);
        setCheckout({
          fine,
          orderId: tx.orderId,
          redirectUrl: tx.redirectUrl,
        });
      }
    } catch (err) {
      setFeedback({
        type: "error",
        title: "Gagal Memulai Pembayaran",
        message:
          err instanceof Error
            ? err.message
            : "Layanan pembayaran sedang tidak dapat dijangkau. Coba beberapa saat lagi.",
      });
    } finally {
      setPayingFineId(null);
    }
  }

  function handleWebViewNavigation(navState: WebViewNavigation) {
    const url = navState.url || "";
    if (url.includes("/payment-return")) {
      void handleCloseCheckout();
    }
  }

  /**
   * Kartu seragam untuk Tab Tagihan maupun Tab Riwayat Pembayaran:
   * - Informasi sesi praktikum (mata kuliah, pertemuan, nama praktikum, laboratorium)
   * - Tanggal tagihan dibuat
   * - Nominal denda (Rupiah)
   * - Waktu transaksi pembayaran
   * - Status pembayaran (Belum Dibayar / Menunggu / Gagal / Lunas)
   */
  function renderFineCard(fine: FineRecord) {
    const statusCfg = STATUS_UI_CONFIG[fine.status] ?? STATUS_UI_CONFIG.unpaid;
    const linkedTx = resolveLinkedTransaction(fine);
    const isPaying = payingFineId === fine.fineId;
    const isSyncing =
      Boolean(fine.latestOrderId) && syncingOrderId === fine.latestOrderId;

    const tanggalTagihan = fine.createdAt ?? fine.waktuHadir;
    const waktuTransaksi =
      fine.status === "paid"
        ? (fine.paidAt ?? linkedTx?.paidAt ?? linkedTx?.createdAt ?? null)
        : fine.status === "unpaid"
          ? null
          : (linkedTx?.createdAt ?? fine.updatedAt ?? null);

    const pendingExpiry = resolvePendingExpiry(fine, linkedTx);
    const remaining = formatRemainingDuration(pendingExpiry, nowEpoch);

    return (
      <View key={fine.fineId} style={styles.card}>
        {/* Baris Atas: Badge Status + Nominal */}
        <View style={styles.cardTopRow}>
          <View
            style={[
              styles.statusBadge,
              {
                backgroundColor: statusCfg.bg,
                borderColor: statusCfg.border,
              },
            ]}
          >
            <Text style={[styles.statusBadgeText, { color: statusCfg.text }]}>
              {statusCfg.label}
            </Text>
          </View>
          <Text style={styles.nominalText}>{formatRupiah(fine.nominal)}</Text>
        </View>

        {/* Informasi Sesi Praktikum */}
        <Text style={styles.courseTitle} numberOfLines={2}>
          {fine.mataKuliah || "Praktikum"}
        </Text>
        <Text style={styles.sessionMeta}>
          Pertemuan {String(fine.nomorPraktikum || 1).padStart(2, "0")} ·{" "}
          {fine.namaPraktikum || "Sesi Praktikum"}
        </Text>

        {/* Label Sisa Waktu (Jam & Menit) Khusus Status Menunggu (Pending) */}
        {fine.status === "pending" && remaining && (
          <View
            style={[
              styles.countdownPill,
              remaining.expired && styles.countdownPillExpired,
            ]}
          >
            <AppIcon
              name="clock"
              size={13}
              color={
                remaining.expired ? COLORS.dangerDark : COLORS.warningText
              }
            />
            <Text
              style={[
                styles.countdownText,
                remaining.expired && styles.countdownTextExpired,
              ]}
            >
              {remaining.label}
            </Text>
          </View>
        )}

        {/* Kotak 5 Informasi Seragam Antar Tab */}
        <View style={styles.metaGrid}>
          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>Laboratorium</Text>
            <Text style={styles.metaValue}>
              {fine.ruang || "—"}
              {fine.kodeKelas ? ` · Kelas ${fine.kodeKelas}` : ""}
            </Text>
          </View>
          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>Tanggal Tagihan Dibuat</Text>
            <Text style={styles.metaValue}>
              {formatTanggalWaktu(tanggalTagihan)}
            </Text>
          </View>
          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>Nominal Denda</Text>
            <Text style={styles.metaValue}>{formatRupiah(fine.nominal)}</Text>
          </View>
          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>Waktu Transaksi</Text>
            <Text style={styles.metaValue}>
              {waktuTransaksi
                ? formatTanggalWaktu(waktuTransaksi)
                : "Belum ada transaksi"}
            </Text>
          </View>
          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>Status Pembayaran</Text>
            <Text style={[styles.metaValue, { color: statusCfg.text }]}>
              {statusCfg.label}
            </Text>
          </View>
        </View>

        {/* Aksi per Status */}
        {fine.status === "unpaid" && (
          <Pressable
            style={({ pressed }) => [
              styles.primaryBtn,
              pressed && styles.primaryBtnPressed,
              isPaying && styles.btnDisabled,
            ]}
            onPress={() => void handlePayFine(fine, false)}
            disabled={isPaying}
          >
            {isPaying ? (
              <ActivityIndicator size="small" color={COLORS.textOnPrimary} />
            ) : (
              <>
                <AppIcon
                  name="credit-card"
                  size={16}
                  color={COLORS.textOnPrimary}
                />
                <Text style={styles.primaryBtnText}>
                  Bayar Denda ({formatRupiah(fine.nominal)})
                </Text>
              </>
            )}
          </Pressable>
        )}

        {fine.status === "pending" && (
          <View style={styles.actionRow}>
            <Pressable
              style={({ pressed }) => [
                styles.primaryBtn,
                { flex: 1 },
                pressed && styles.primaryBtnPressed,
                isPaying && styles.btnDisabled,
              ]}
              onPress={() => void handlePayFine(fine, false)}
              disabled={isPaying || isSyncing}
            >
              {isPaying ? (
                <ActivityIndicator size="small" color={COLORS.textOnPrimary} />
              ) : (
                <Text style={styles.primaryBtnText}>Lanjutkan Bayar</Text>
              )}
            </Pressable>

            {fine.latestOrderId && (
              <Pressable
                style={({ pressed }) => [
                  styles.secondaryBtn,
                  pressed && styles.pressed,
                  isSyncing && styles.btnDisabled,
                ]}
                onPress={() => void handleVerifyOrderStatus(fine.latestOrderId!)}
                disabled={isSyncing || isPaying}
              >
                {isSyncing ? (
                  <ActivityIndicator size="small" color={COLORS.primary} />
                ) : (
                  <>
                    <AppIcon name="refresh" size={14} color={COLORS.primary} />
                    <Text style={styles.secondaryBtnText}>Cek Status</Text>
                  </>
                )}
              </Pressable>
            )}
          </View>
        )}

        {fine.status === "failed" && (
          <Pressable
            style={({ pressed }) => [
              styles.primaryBtn,
              pressed && styles.primaryBtnPressed,
              isPaying && styles.btnDisabled,
            ]}
            onPress={() => void handlePayFine(fine, true)}
            disabled={isPaying}
          >
            {isPaying ? (
              <ActivityIndicator size="small" color={COLORS.textOnPrimary} />
            ) : (
              <>
                <AppIcon
                  name="refresh"
                  size={15}
                  color={COLORS.textOnPrimary}
                />
                <Text style={styles.primaryBtnText}>
                  Bayar Ulang ({formatRupiah(fine.nominal)})
                </Text>
              </>
            )}
          </Pressable>
        )}

        {fine.status === "paid" && (
          <View style={styles.paidNoteBox}>
            <AppIcon name="check" size={14} color={COLORS.successText} />
            <Text style={styles.paidNoteText}>
              Pembayaran terverifikasi lunas. Status kehadiran tetap tercatat
              sebagai hadir terlambat.
            </Text>
          </View>
        )}
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top", "left", "right", "bottom"]}>
      <StatusBar style="dark" />

      {/* Header */}
      <View style={styles.header}>
        <Pressable
          style={styles.backRow}
          onPress={() => router.back()}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Kembali"
        >
          <AppIcon name="chevron-left" size={20} color={COLORS.textPrimary} />
          <Text
            style={styles.headerTitle}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            Denda & Pembayaran
          </Text>
        </Pressable>
        <Text
          style={styles.headerSubtitle}
          numberOfLines={1}
          ellipsizeMode="tail"
        >
          Pantau tagihan dan riwayat pembayaran denda.
        </Text>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Kartu Ringkasan Tagihan */}
        <View style={styles.summaryCard}>
          <View style={styles.summaryTopRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.summaryOverline}>TOTAL TAGIHAN AKTIF</Text>
              <Text style={styles.summaryAmount}>
                {formatRupiah(summary.unpaidTotal)}
              </Text>
            </View>
            <View style={styles.summaryIconBox}>
              <AppIcon name="wallet" size={22} color={COLORS.primary} />
            </View>
          </View>

          <View style={styles.summaryDivider} />

          <View style={styles.summaryStatsRow}>
            <View style={styles.summaryStatItem}>
              <Text style={styles.summaryStatValue}>{summary.activeCount}</Text>
              <Text style={styles.summaryStatLabel}>Tagihan aktif</Text>
            </View>
            <View style={styles.summaryStatDivider} />
            <View style={styles.summaryStatItem}>
              <Text style={[styles.summaryStatValue, { color: COLORS.primary }]}>
                {summary.paidCount}
              </Text>
              <Text style={styles.summaryStatLabel}>Lunas</Text>
            </View>
            <View style={styles.summaryStatDivider} />
            <View style={styles.summaryStatItem}>
              <Text style={styles.summaryStatValue}>
                {formatRupiah(summary.paidTotal)}
              </Text>
              <Text style={styles.summaryStatLabel}>Total dibayar</Text>
            </View>
          </View>
        </View>

        {/* Feedback Banner */}
        {feedback && (
          <View
            style={[
              styles.feedbackBanner,
              feedback.type === "success"
                ? styles.feedbackSuccess
                : feedback.type === "warning"
                  ? styles.feedbackWarning
                  : styles.feedbackError,
            ]}
          >
            <AppIcon
              name={feedback.type === "success" ? "check" : "alert"}
              size={18}
              color={
                feedback.type === "success"
                  ? COLORS.successText
                  : feedback.type === "warning"
                    ? COLORS.warningText
                    : COLORS.dangerText
              }
            />
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.feedbackTitle,
                  {
                    color:
                      feedback.type === "success"
                        ? COLORS.successText
                        : feedback.type === "warning"
                          ? COLORS.warningText
                          : COLORS.dangerDark,
                  },
                ]}
              >
                {feedback.title}
              </Text>
              <Text style={styles.feedbackMsg}>{feedback.message}</Text>
            </View>
            <Pressable
              onPress={() => setFeedback(null)}
              hitSlop={8}
              accessibilityLabel="Tutup pesan"
            >
              <AppIcon name="close" size={16} color={COLORS.textSecondary} />
            </Pressable>
          </View>
        )}

        {/* Segmented Control: Tagihan | Riwayat Pembayaran */}
        <View style={styles.segmentedTrack}>
          <Pressable
            style={[
              styles.segmentBtn,
              activeTab === "tagihan" && styles.segmentBtnActive,
            ]}
            onPress={() => setActiveTab("tagihan")}
          >
            <Text
              style={[
                styles.segmentBtnText,
                activeTab === "tagihan" && styles.segmentBtnTextActive,
              ]}
            >
              Tagihan ({activeFines.length})
            </Text>
          </Pressable>

          <Pressable
            style={[
              styles.segmentBtn,
              activeTab === "riwayat" && styles.segmentBtnActive,
            ]}
            onPress={() => setActiveTab("riwayat")}
          >
            <Text
              style={[
                styles.segmentBtnText,
                activeTab === "riwayat" && styles.segmentBtnTextActive,
              ]}
            >
              Riwayat Pembayaran ({paidFines.length})
            </Text>
          </Pressable>
        </View>

        {/* TAB 1: TAGIHAN (unpaid, pending, failed) */}
        {activeTab === "tagihan" ? (
          <>
            {/* Filter Pills: Semua | Belum Dibayar | Menunggu | Gagal */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterRow}
            >
              {(
                [
                  { key: "all", label: "Semua", count: filterCounts.all },
                  {
                    key: "unpaid",
                    label: "Belum Dibayar",
                    count: filterCounts.unpaid,
                  },
                  {
                    key: "pending",
                    label: "Menunggu",
                    count: filterCounts.pending,
                  },
                  { key: "failed", label: "Gagal", count: filterCounts.failed },
                ] as const
              ).map((item) => {
                const active = tagihanFilter === item.key;
                return (
                  <Pressable
                    key={item.key}
                    style={[
                      styles.filterChip,
                      active && styles.filterChipActive,
                    ]}
                    onPress={() => setTagihanFilter(item.key)}
                  >
                    <Text
                      style={[
                        styles.filterChipText,
                        active && styles.filterChipTextActive,
                      ]}
                    >
                      {item.label} ({item.count})
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {/* Keterangan Singkat Status Filter */}
            <View style={styles.filterLegendCard}>
              {tagihanFilter === "all" ? (
                <View style={styles.legendList}>
                  <Text style={styles.legendItem}>
                    <Text style={styles.legendBold}>Belum Dibayar: </Text>
                    {STATUS_UI_CONFIG.unpaid.shortDesc}
                  </Text>
                  <Text style={styles.legendItem}>
                    <Text style={styles.legendBold}>Menunggu: </Text>
                    {STATUS_UI_CONFIG.pending.shortDesc}
                  </Text>
                  <Text style={styles.legendItem}>
                    <Text style={styles.legendBold}>Gagal: </Text>
                    {STATUS_UI_CONFIG.failed.shortDesc}
                  </Text>
                </View>
              ) : (
                <View style={styles.legendSingleRow}>
                  <AppIcon name="info" size={14} color={COLORS.primary} />
                  <Text style={styles.legendItem}>
                    <Text style={styles.legendBold}>
                      {STATUS_UI_CONFIG[tagihanFilter].label}:{" "}
                    </Text>
                    {STATUS_UI_CONFIG[tagihanFilter].shortDesc}
                  </Text>
                </View>
              )}
            </View>

            {finesLoading ? (
              <View style={styles.centerCard}>
                <ActivityIndicator color={COLORS.primary} />
                <Text style={styles.centerText}>Memuat tagihan denda…</Text>
              </View>
            ) : finesError ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{finesError}</Text>
              </View>
            ) : filteredActiveFines.length === 0 ? (
              <View style={styles.emptyCard}>
                <View style={styles.emptyIconCircle}>
                  <AppIcon
                    name="shield-check"
                    size={24}
                    color={COLORS.primary}
                  />
                </View>
                <Text style={styles.emptyTitle}>
                  {tagihanFilter === "all"
                    ? "Tidak Ada Tagihan Aktif"
                    : `Tidak Ada Tagihan "${STATUS_UI_CONFIG[tagihanFilter].label}"`}
                </Text>
                <Text style={styles.emptySub}>
                  {tagihanFilter === "all"
                    ? "Kamu tidak memiliki tagihan denda yang perlu dibayar saat ini."
                    : "Tagihan dengan status ini akan muncul secara otomatis di sini."}
                </Text>
              </View>
            ) : (
              <View style={styles.listGap}>
                {filteredActiveFines.map((fine) => renderFineCard(fine))}
              </View>
            )}
          </>
        ) : /* TAB 2: RIWAYAT PEMBAYARAN (Khusus Lunas / Paid) */
        finesLoading ? (
          <View style={styles.centerCard}>
            <ActivityIndicator color={COLORS.primary} />
            <Text style={styles.centerText}>Memuat riwayat pembayaran…</Text>
          </View>
        ) : finesError ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{finesError}</Text>
          </View>
        ) : paidFines.length === 0 ? (
          <View style={styles.emptyCard}>
            <View style={styles.emptyIconCircle}>
              <AppIcon name="receipt" size={24} color={COLORS.primary} />
            </View>
            <Text style={styles.emptyTitle}>Belum Ada Riwayat Pembayaran</Text>
            <Text style={styles.emptySub}>
              Tagihan denda yang telah berhasil dibayar dan terverifikasi lunas
              akan tersimpan permanen di sini.
            </Text>
          </View>
        ) : (
          <View style={styles.listGap}>
            {paidFines.map((fine) => renderFineCard(fine))}
          </View>
        )}

        <View style={{ height: 28 }} />
      </ScrollView>

      {/* Modal Pembayaran WebView */}
      <Modal
        visible={checkout !== null}
        animationType="slide"
        onRequestClose={() => void handleCloseCheckout()}
      >
        <View
          style={[
            styles.webModalSafe,
            {
              paddingTop: Math.max(insets.top, 12),
              paddingBottom: insets.bottom,
            },
          ]}
        >
          <View style={styles.webTopBar}>
            <View style={{ flex: 1 }}>
              <Text style={styles.webTopTitle} numberOfLines={1}>
                Pembayaran Denda
              </Text>
              {checkout && (
                <Text style={styles.webTopSub} numberOfLines={1}>
                  {checkout.fine.mataKuliah || "Praktikum"} ·{" "}
                  {formatRupiah(checkout.fine.nominal)}
                </Text>
              )}
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.webCloseBtn,
                pressed && styles.pressed,
              ]}
              onPress={() => void handleCloseCheckout()}
            >
              <Text style={styles.webCloseBtnText}>Tutup</Text>
            </Pressable>
          </View>

          <View style={styles.webViewWrap}>
            {checkout && (
              <WebView
                source={{ uri: checkout.redirectUrl }}
                onLoadStart={() => setWebViewLoading(true)}
                onLoadEnd={() => setWebViewLoading(false)}
                onNavigationStateChange={handleWebViewNavigation}
                javaScriptEnabled
                domStorageEnabled
                startInLoadingState
              />
            )}
            {webViewLoading && (
              <View style={styles.webLoadingOverlay}>
                <ActivityIndicator size="large" color={COLORS.primary} />
                <Text style={styles.webLoadingText}>
                  Memuat halaman pembayaran…
                </Text>
              </View>
            )}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  header: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
    backgroundColor: COLORS.background,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  backRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  headerTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 18,
    fontWeight: "700",
    lineHeight: 22,
    color: COLORS.textPrimary,
    letterSpacing: -0.3,
  },
  headerSubtitle: {
    fontSize: 12.5,
    fontWeight: "500",
    color: COLORS.textSecondary,
    marginTop: 3,
    marginLeft: 28,
  },

  scroll: {
    flex: 1,
    backgroundColor: COLORS.surfaceSubtle,
  },
  scrollContent: {
    padding: 16,
  },

  // Summary Card
  summaryCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 14,
  },
  summaryTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  summaryOverline: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.primary,
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  summaryAmount: {
    fontSize: 24,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  summaryIconBox: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.lg,
    backgroundColor: COLORS.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  summaryDivider: {
    height: 1,
    backgroundColor: COLORS.divider,
    marginVertical: 14,
  },
  summaryStatsRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  summaryStatItem: {
    flex: 1,
    alignItems: "center",
  },
  summaryStatDivider: {
    width: 1,
    height: 28,
    backgroundColor: COLORS.border,
  },
  summaryStatValue: {
    fontSize: 14.5,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  summaryStatLabel: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
    marginTop: 2,
  },

  // Feedback Banner
  feedbackBanner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    padding: 12,
    marginBottom: 14,
  },
  feedbackSuccess: {
    backgroundColor: COLORS.successBg,
    borderColor: COLORS.successBorder,
  },
  feedbackWarning: {
    backgroundColor: COLORS.warningBg,
    borderColor: COLORS.warningBorder,
  },
  feedbackError: {
    backgroundColor: COLORS.dangerBg,
    borderColor: COLORS.dangerBorder,
  },
  feedbackTitle: {
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 2,
  },
  feedbackMsg: {
    fontSize: 12,
    color: COLORS.textPrimary,
    lineHeight: 17,
  },

  // Segmented Control
  segmentedTrack: {
    flexDirection: "row",
    backgroundColor: COLORS.segmentedTrack,
    borderRadius: RADIUS.lg,
    padding: 4,
    marginBottom: 12,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: RADIUS.md,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentBtnActive: {
    backgroundColor: COLORS.background,
    shadowColor: "#000",
    shadowOpacity: 0.05,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  segmentBtnText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  segmentBtnTextActive: {
    color: COLORS.primary,
    fontWeight: "700",
  },

  // Filter Pills (Tab Tagihan)
  filterRow: {
    flexDirection: "row",
    gap: 8,
    paddingBottom: 10,
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: RADIUS.pill,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  filterChipActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  filterChipTextActive: {
    color: COLORS.textOnPrimary,
    fontWeight: "700",
  },

  // Filter Legend / Keterangan Singkat Status
  filterLegendCard: {
    backgroundColor: COLORS.primarySurface,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    borderRadius: RADIUS.md,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 12,
  },
  legendList: {
    gap: 4,
  },
  legendSingleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 7,
  },
  legendItem: {
    flex: 1,
    fontSize: 11.5,
    color: COLORS.textPrimary,
    lineHeight: 16,
  },
  legendBold: {
    fontWeight: "700",
    color: COLORS.primary,
  },

  listGap: {
    gap: 12,
  },
  card: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 15,
  },
  cardTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 10,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
  },
  statusBadgeText: {
    fontSize: 11.5,
    fontWeight: "700",
  },
  nominalText: {
    fontSize: 16,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  courseTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  sessionMeta: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
    marginTop: 2,
    marginBottom: 10,
  },

  // Label Sisa Waktu (Jam & Menit) pada Pending
  countdownPill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    backgroundColor: COLORS.warningBg,
    borderWidth: 1,
    borderColor: COLORS.warningBorder,
    borderRadius: RADIUS.md,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginBottom: 10,
  },
  countdownPillExpired: {
    backgroundColor: COLORS.dangerBg,
    borderColor: COLORS.dangerBorder,
  },
  countdownText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.warningText,
  },
  countdownTextExpired: {
    color: COLORS.dangerDark,
  },

  metaGrid: {
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 11,
    gap: 7,
    marginBottom: 12,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  metaLabel: {
    fontSize: 11.5,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  metaValue: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.textPrimary,
    textAlign: "right",
  },

  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.md,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
  primaryBtnPressed: {
    backgroundColor: COLORS.primaryPressed,
  },
  primaryBtnText: {
    color: COLORS.textOnPrimary,
    fontSize: 13.5,
    fontWeight: "700",
  },
  secondaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    borderRadius: RADIUS.md,
    paddingVertical: 11,
    paddingHorizontal: 12,
  },
  secondaryBtnText: {
    color: COLORS.primary,
    fontSize: 12.5,
    fontWeight: "700",
  },
  btnDisabled: {
    opacity: 0.65,
  },
  pressed: {
    opacity: 0.8,
  },

  paidNoteBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.successBg,
    borderWidth: 1,
    borderColor: COLORS.successBorder,
    borderRadius: RADIUS.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  paidNoteText: {
    flex: 1,
    fontSize: 11.5,
    color: COLORS.successText,
    lineHeight: 16,
    fontWeight: "500",
  },

  centerCard: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 40,
    gap: 10,
  },
  centerText: {
    fontSize: 13,
    color: COLORS.textSecondary,
  },
  errorBox: {
    backgroundColor: COLORS.dangerBg,
    borderWidth: 1,
    borderColor: COLORS.dangerBorder,
    borderRadius: RADIUS.lg,
    padding: 14,
  },
  errorText: {
    fontSize: 13,
    color: COLORS.dangerDark,
  },
  emptyCard: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 36,
    paddingHorizontal: 24,
    alignItems: "center",
  },
  emptyIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: COLORS.primarySoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  emptyTitle: {
    fontSize: 15.5,
    fontWeight: "700",
    color: COLORS.textPrimary,
    marginBottom: 6,
    textAlign: "center",
  },
  emptySub: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
    textAlign: "center",
    lineHeight: 18,
  },

  // Midtrans WebView Modal
  webModalSafe: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  webTopBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    backgroundColor: COLORS.background,
  },
  webTopTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  webTopSub: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
    marginTop: 1,
  },
  webCloseBtn: {
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    borderRadius: RADIUS.md,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  webCloseBtnText: {
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.primary,
  },
  webViewWrap: {
    flex: 1,
    position: "relative",
  },
  webLoadingOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(255,255,255,0.92)",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  webLoadingText: {
    fontSize: 13,
    color: COLORS.textSecondary,
  },
});
