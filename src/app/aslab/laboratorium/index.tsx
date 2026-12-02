import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import AppIcon from "../../../components/AppIcon";
import BottomNavBar from "../../../components/BottomNavBar";
import BottomSheetModal from "../../../components/BottomSheetModal";
import ClassMembersModal from "../../../components/ClassMembersModal";
import ClassSettingsModal, {
  type ClassSettingsDraft,
} from "../../../components/ClassSettingsModal";
import LaboratoryFormModal from "../../../components/LaboratoryFormModal";
import { COLORS, RADIUS } from "../../../constants/theme";
import { useAuth } from "../../../context/AuthContext";
import {
  createClassWithSettings,
  deleteClass,
  describeFirestoreError,
  subscribeAllClasses,
  updateClassSettings,
} from "../../../services/classService";
import {
  createLaboratory,
  deleteLaboratory,
  subscribeLaboratories,
  toggleLaboratoryActive,
  updateLaboratory,
  type LaboratoryInput,
} from "../../../services/laboratoryService";
import type { ClassRecord, Laboratory } from "../../../types";
import { formatRupiah } from "../../../utils/format";

type TabKey = "labs" | "classes";
type DeleteTarget =
  | { type: "lab"; lab: Laboratory }
  | { type: "class"; item: ClassRecord }
  | null;

export default function AslabLaboratoriumScreen() {
  const { user } = useAuth();
  const insets = useSafeAreaInsets();

  const [tab, setTab] = useState<TabKey>("labs");
  const [search, setSearch] = useState("");

  const [laboratories, setLaboratories] = useState<Laboratory[]>([]);
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [labsLoading, setLabsLoading] = useState(true);
  const [classesLoading, setClassesLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [labFormVisible, setLabFormVisible] = useState(false);
  const [labFormMode, setLabFormMode] = useState<"create" | "edit">("create");
  const [selectedLab, setSelectedLab] = useState<Laboratory | null>(null);
  const [labSubmitting, setLabSubmitting] = useState(false);
  const [labFormError, setLabFormError] = useState<string | null>(null);

  const [classFormVisible, setClassFormVisible] = useState(false);
  const [classFormMode, setClassFormMode] = useState<"create" | "edit">(
    "create",
  );
  const [selectedClass, setSelectedClass] = useState<ClassRecord | null>(null);
  const [classSubmitting, setClassSubmitting] = useState(false);
  const [classFormError, setClassFormError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null);
  const [deleting, setDeleting] = useState(false);
  const [membersClassId, setMembersClassId] = useState<string | null>(null);

  const activeMembersClass = useMemo(
    () =>
      membersClassId
        ? (classes.find((item) => item.id === membersClassId) ?? null)
        : null,
    [classes, membersClassId],
  );

  useEffect(() => {
    const unsubscribe = subscribeLaboratories(
      (items) => {
        setLaboratories(items);
        setLoadError(null);
        setLabsLoading(false);
      },
      (err) => {
        setLoadError(describeFirestoreError(err));
        setLabsLoading(false);
      },
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeAllClasses(
      (items) => {
        setClasses(items);
        setLoadError(null);
        setClassesLoading(false);
      },
      (err) => {
        setLoadError(describeFirestoreError(err));
        setClassesLoading(false);
      },
    );
    return unsubscribe;
  }, []);

  const labMap = useMemo(
    () => new Map(laboratories.map((lab) => [lab.id, lab])),
    [laboratories],
  );

  const query = search.trim().toLowerCase();

  const filteredLabs = useMemo(() => {
    if (!query) return laboratories;
    return laboratories.filter(
      (lab) =>
        lab.nama.toLowerCase().includes(query) ||
        lab.alamat.toLowerCase().includes(query) ||
        lab.deskripsi.toLowerCase().includes(query),
    );
  }, [laboratories, query]);

  const filteredClasses = useMemo(() => {
    if (!query) return classes;
    return classes.filter((item) => {
      const lab = item.labId ? labMap.get(item.labId) : undefined;
      return (
        item.mataKuliah.toLowerCase().includes(query) ||
        item.kodeKelas.toLowerCase().includes(query) ||
        (item.ruang ?? "").toLowerCase().includes(query) ||
        (lab?.nama ?? "").toLowerCase().includes(query)
      );
    });
  }, [classes, labMap, query]);

  const classInitial: ClassSettingsDraft | null = selectedClass
    ? {
        mataKuliah: selectedClass.mataKuliah,
        kodeKelas: selectedClass.kodeKelas,
        labId: selectedClass.labId ?? "",
        ruang: selectedClass.ruang ?? "",
        gracePeriodMinutes: String(selectedClass.gracePeriodMinutes ?? 15),
        fineAmount: String(selectedClass.fineAmount ?? 10000),
      }
    : null;

  async function handleLabSubmit(values: LaboratoryInput) {
    if (!user) return;
    setLabSubmitting(true);
    setLabFormError(null);

    try {
      if (labFormMode === "create") {
        await createLaboratory(user.id, values);
      } else if (selectedLab) {
        await updateLaboratory(user.id, selectedLab.id, values);
      }
      setLabFormVisible(false);
      setSelectedLab(null);
    } catch (err) {
      setLabFormError(describeFirestoreError(err));
    } finally {
      setLabSubmitting(false);
    }
  }

  async function handleClassSubmit(values: ClassSettingsDraft) {
    if (!user) return;
    setClassSubmitting(true);
    setClassFormError(null);

    const payload = {
      mataKuliah: values.mataKuliah,
      kodeKelas: values.kodeKelas,
      labId: values.labId || null,
      ruang: values.ruang || null,
      gracePeriodMinutes: Number(values.gracePeriodMinutes),
      fineAmount: Number(values.fineAmount),
    };

    try {
      if (classFormMode === "create") {
        await createClassWithSettings(user.id, payload);
      } else if (selectedClass) {
        await updateClassSettings(selectedClass.id, payload);
      }
      setClassFormVisible(false);
      setSelectedClass(null);
    } catch (err) {
      setClassFormError(describeFirestoreError(err));
    } finally {
      setClassSubmitting(false);
    }
  }

  async function handleToggleLab(lab: Laboratory) {
    if (!user) return;
    try {
      await toggleLaboratoryActive(user.id, lab.id, !lab.aktif);
    } catch (err) {
      setLoadError(describeFirestoreError(err));
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);

    try {
      if (deleteTarget.type === "lab") {
        await deleteLaboratory(deleteTarget.lab.id);
      } else {
        await deleteClass(deleteTarget.item.id);
      }
      setDeleteTarget(null);
    } catch (err) {
      setLoadError(describeFirestoreError(err));
    } finally {
      setDeleting(false);
    }
  }

  const isLoading = tab === "labs" ? labsLoading : classesLoading;
  const isEmpty =
    tab === "labs" ? filteredLabs.length === 0 : filteredClasses.length === 0;

  return (
    <SafeAreaView
      style={styles.safe}
      edges={["left", "right", "bottom"]}
    >
      <StatusBar style="dark" />

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.content,
          { paddingTop: Math.max(insets.top + 14, 24) },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.headerBlock}>
          <Text style={styles.title} numberOfLines={1}>
            Laboratorium & Kelas
          </Text>
          <Text
            style={styles.subtitle}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            Kelola lab, kelas, dan aturan denda.
          </Text>
        </View>

        <View style={styles.navRow}>
          <Pressable
            style={({ pressed }) => [
              styles.navBtn,
              pressed && styles.pressed,
            ]}
            onPress={() =>
              router.push("/aslab/laboratorium/bulk-insert" as any)
            }
          >
            <AppIcon name="clipboard" size={16} color={COLORS.textOnPrimary} />
            <Text style={styles.navBtnText}>Bulk Insert</Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.navBtnSecondary,
              pressed && styles.pressed,
            ]}
            onPress={() => router.push("/aslab/laboratorium/transfer" as any)}
          >
            <AppIcon name="switch" size={16} color={COLORS.primary} />
            <Text style={styles.navBtnSecondaryText}>Transfer</Text>
          </Pressable>
        </View>

        <View style={styles.segmentRow}>
          <Pressable
            style={[
              styles.segmentBtn,
              tab === "labs" && styles.segmentBtnActive,
            ]}
            onPress={() => {
              setTab("labs");
              setSearch("");
            }}
          >
            <Text
              style={[
                styles.segmentText,
                tab === "labs" && styles.segmentTextActive,
              ]}
            >
              Laboratorium
            </Text>
          </Pressable>
          <Pressable
            style={[
              styles.segmentBtn,
              tab === "classes" && styles.segmentBtnActive,
            ]}
            onPress={() => {
              setTab("classes");
              setSearch("");
            }}
          >
            <Text
              style={[
                styles.segmentText,
                tab === "classes" && styles.segmentTextActive,
              ]}
            >
              Kelas
            </Text>
          </Pressable>
        </View>

        <View style={styles.actionRow}>
          <Pressable
            style={({ pressed }) => [
              styles.addButton,
              pressed && styles.pressed,
            ]}
            onPress={() => {
              if (tab === "labs") {
                setSelectedLab(null);
                setLabFormMode("create");
                setLabFormError(null);
                setLabFormVisible(true);
              } else {
                setSelectedClass(null);
                setClassFormMode("create");
                setClassFormError(null);
                setClassFormVisible(true);
              }
            }}
          >
            <AppIcon name="plus" size={16} color={COLORS.textOnPrimary} />
            <Text style={styles.addButtonText}>
              {tab === "labs" ? "Tambah laboratorium" : "Tambah kelas"}
            </Text>
          </Pressable>
        </View>

        <View style={styles.searchBox}>
          <AppIcon name="search" size={18} color={COLORS.textSecondary} />
          <TextInput
            style={styles.searchInput}
            value={search}
            onChangeText={setSearch}
            placeholder={
              tab === "labs"
                ? "Cari laboratorium"
                : "Cari mata kuliah, kode, atau ruang"
            }
            placeholderTextColor={COLORS.textMuted}
            selectionColor={COLORS.primary}
          />
          {search.length > 0 && (
            <Pressable onPress={() => setSearch("")}>
              <Text style={styles.resetText}>Reset</Text>
            </Pressable>
          )}
        </View>

        {loadError && (
          <View style={styles.errorBox}>
            <AppIcon name="alert" size={16} color={COLORS.dangerText} />
            <Text style={styles.errorText}>{loadError}</Text>
          </View>
        )}

        {isLoading && (
          <View style={styles.loadingBox}>
            <ActivityIndicator color={COLORS.primary} />
            <Text style={styles.loadingText}>Memuat data…</Text>
          </View>
        )}

        {!isLoading && isEmpty && (
          <View style={styles.emptyBox}>
            <View style={styles.emptyIconBox}>
              <AppIcon
                name={tab === "labs" ? "location" : "class"}
                size={24}
                color={COLORS.primary}
              />
            </View>
            <Text style={styles.emptyTitle}>
              {query
                ? "Data tidak ditemukan"
                : tab === "labs"
                  ? "Belum ada laboratorium"
                  : "Belum ada kelas"}
            </Text>
            <Text style={styles.emptySubtitle}>
              {query
                ? "Coba kata kunci pencarian lain."
                : tab === "labs"
                  ? "Tambahkan laboratorium untuk mengatur lokasi presensi."
                  : "Tambahkan kelas praktikum atau gunakan Bulk Insert."}
            </Text>
          </View>
        )}

        {!isLoading &&
          tab === "labs" &&
          filteredLabs.map((lab) => (
            <View key={lab.id} style={styles.card}>
              <View style={styles.cardHeader}>
                <Text style={styles.cardTitle} numberOfLines={1}>
                  {lab.nama}
                </Text>
                <View
                  style={[
                    styles.statusBadge,
                    lab.aktif
                      ? styles.statusActive
                      : styles.statusInactive,
                  ]}
                >
                  <Text
                    style={[
                      styles.statusText,
                      {
                        color: lab.aktif
                          ? COLORS.successText
                          : COLORS.neutralBadgeText,
                      },
                    ]}
                  >
                    {lab.aktif ? "Aktif" : "Nonaktif"}
                  </Text>
                </View>
              </View>

              <View style={styles.metaRow}>
                <AppIcon
                  name="location"
                  size={14}
                  color={COLORS.textSecondary}
                />
                <Text style={styles.metaText} numberOfLines={1}>
                  {lab.alamat}
                </Text>
              </View>

              <View style={styles.statsRow}>
                <View style={styles.statItem}>
                  <Text style={styles.statLabel}>Radius</Text>
                  <Text style={styles.statValue}>{lab.radius} m</Text>
                </View>
                <View style={styles.statDivider} />
                <View style={styles.statItem}>
                  <Text style={styles.statLabel}>Koordinat</Text>
                  <Text style={styles.statValue} numberOfLines={1}>
                    {lab.latitude.toFixed(5)}, {lab.longitude.toFixed(5)}
                  </Text>
                </View>
              </View>

              <View style={styles.cardActions}>
                <Pressable
                  style={({ pressed }) => [
                    styles.actionBtn,
                    pressed && styles.pressed,
                  ]}
                  onPress={() => {
                    setSelectedLab(lab);
                    setLabFormMode("edit");
                    setLabFormError(null);
                    setLabFormVisible(true);
                  }}
                >
                  <Text style={styles.actionText}>Ubah</Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [
                    styles.actionBtn,
                    pressed && styles.pressed,
                  ]}
                  onPress={() => handleToggleLab(lab)}
                >
                  <Text
                    style={[
                      styles.actionText,
                      {
                        color: lab.aktif
                          ? COLORS.warningText
                          : COLORS.primary,
                      },
                    ]}
                  >
                    {lab.aktif ? "Nonaktifkan" : "Aktifkan"}
                  </Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [
                    styles.actionBtn,
                    styles.actionBtnDanger,
                    pressed && styles.pressed,
                  ]}
                  onPress={() => setDeleteTarget({ type: "lab", lab })}
                >
                  <Text style={styles.actionDangerText}>Hapus</Text>
                </Pressable>
              </View>
            </View>
          ))}

        {!isLoading &&
          tab === "classes" &&
          filteredClasses.map((item) => {
            const lab = item.labId ? labMap.get(item.labId) : undefined;
            const memberCount = item.memberIds?.length ?? 0;
            const assistantCount = item.assistants.length;

            return (
              <View key={item.id} style={styles.card}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle} numberOfLines={1}>
                    {item.mataKuliah} • {item.kodeKelas}
                  </Text>
                  <View style={styles.codeBadge}>
                    <Text style={styles.codeBadgeText}>{item.kodeKelas}</Text>
                  </View>
                </View>

                <View style={styles.metaRow}>
                  <AppIcon
                    name="location"
                    size={14}
                    color={COLORS.textSecondary}
                  />
                  <Text style={styles.metaText} numberOfLines={1}>
                    {item.ruang || lab?.nama || "Ruang belum diatur"}
                  </Text>
                </View>

                <View style={styles.statsRow}>
                  <View style={styles.statItem}>
                    <Text style={styles.statLabel}>Praktikan</Text>
                    <Text style={styles.statValue}>{memberCount}</Text>
                  </View>
                  <View style={styles.statDivider} />
                  <View style={styles.statItem}>
                    <Text style={styles.statLabel}>Asprak</Text>
                    <Text style={styles.statValue}>{assistantCount}</Text>
                  </View>
                  <View style={styles.statDivider} />
                  <View style={styles.statItem}>
                    <Text style={styles.statLabel}>Grace</Text>
                    <Text style={styles.statValue}>
                      {item.gracePeriodMinutes ?? 15} mnt
                    </Text>
                  </View>
                  <View style={styles.statDivider} />
                  <View style={styles.statItem}>
                    <Text style={styles.statLabel}>Denda</Text>
                    <Text style={styles.statValue} numberOfLines={1}>
                      {formatRupiah(item.fineAmount ?? 10000)}
                    </Text>
                  </View>
                </View>

                <View style={styles.cardActions}>
                  <Pressable
                    style={({ pressed }) => [
                      styles.actionBtnPrimary,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => setMembersClassId(item.id)}
                  >
                    <AppIcon name="users" size={13} color={COLORS.primary} />
                    <Text style={styles.actionText}>Anggota</Text>
                  </Pressable>
                  <Pressable
                    style={({ pressed }) => [
                      styles.actionBtn,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => {
                      setSelectedClass(item);
                      setClassFormMode("edit");
                      setClassFormError(null);
                      setClassFormVisible(true);
                    }}
                  >
                    <Text style={styles.actionText}>Ubah</Text>
                  </Pressable>
                  <Pressable
                    style={({ pressed }) => [
                      styles.actionBtn,
                      styles.actionBtnDanger,
                      pressed && styles.pressed,
                    ]}
                    onPress={() =>
                      setDeleteTarget({ type: "class", item })
                    }
                  >
                    <Text style={styles.actionDangerText}>Hapus</Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
      </ScrollView>

      <LaboratoryFormModal
        visible={labFormVisible}
        mode={labFormMode}
        initialValues={
          selectedLab
            ? {
                nama: selectedLab.nama,
                deskripsi: selectedLab.deskripsi,
                alamat: selectedLab.alamat,
                latitude: selectedLab.latitude,
                longitude: selectedLab.longitude,
                radius: selectedLab.radius,
                aktif: selectedLab.aktif,
              }
            : null
        }
        submitting={labSubmitting}
        error={labFormError}
        onSubmit={handleLabSubmit}
        onClose={() => {
          setLabFormVisible(false);
          setSelectedLab(null);
        }}
      />

      <ClassSettingsModal
        visible={classFormVisible}
        mode={classFormMode}
        initialValues={classInitial}
        laboratories={laboratories}
        submitting={classSubmitting}
        error={classFormError}
        onSubmit={handleClassSubmit}
        onClose={() => {
          setClassFormVisible(false);
          setSelectedClass(null);
        }}
      />

      <ClassMembersModal
        visible={!!activeMembersClass}
        classItem={activeMembersClass}
        onClose={() => setMembersClassId(null)}
      />

      <BottomSheetModal
        visible={!!deleteTarget}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
      >
        <View style={styles.confirmCard}>
          <Text style={styles.confirmTitle}>
            {deleteTarget?.type === "lab"
              ? "Hapus Laboratorium?"
              : "Hapus Kelas?"}
          </Text>
          <Text style={styles.confirmDesc}>
            {deleteTarget?.type === "lab"
              ? `${deleteTarget.lab.nama} akan dihapus dari Firestore.`
              : deleteTarget?.type === "class"
                ? `${deleteTarget.item.mataKuliah} • ${deleteTarget.item.kodeKelas} beserta data anggotanya akan dihapus.`
                : ""}
          </Text>

          <View style={styles.confirmActionRow}>
            <Pressable
              style={[styles.confirmBtn, styles.confirmCancelBtn]}
              onPress={() => setDeleteTarget(null)}
              disabled={deleting}
            >
              <Text style={styles.confirmCancelText}>Batal</Text>
            </Pressable>
            <Pressable
              style={[styles.confirmBtn, styles.confirmDeleteBtn]}
              onPress={handleConfirmDelete}
              disabled={deleting}
            >
              {deleting ? (
                <ActivityIndicator
                  size="small"
                  color={COLORS.textOnPrimary}
                />
              ) : (
                <Text style={styles.confirmDeleteText}>Hapus</Text>
              )}
            </Pressable>
          </View>
        </View>
      </BottomSheetModal>
      <BottomNavBar role="aslab" activeTab="kelas" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.surfaceSubtle,
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 28,
  },
  headerBlock: {
    marginBottom: 16,
  },
  backRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  title: {
    fontSize: 20,
    fontWeight: "700",
    lineHeight: 26,
    color: COLORS.textPrimary,
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 12.5,
    lineHeight: 18,
    color: COLORS.textSecondary,
    marginTop: 3,
  },
  navRow: {
    flexDirection: "row",
    gap: 12,
    marginBottom: 14,
  },
  navBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.md,
    paddingVertical: 11,
  },
  navBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
  navBtnSecondary: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.md,
    paddingVertical: 11,
  },
  navBtnSecondaryText: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.primary,
  },
  segmentRow: {
    flexDirection: "row",
    backgroundColor: COLORS.segmentedTrack,
    borderRadius: RADIUS.md,
    padding: 4,
    gap: 4,
    marginBottom: 14,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: RADIUS.sm,
    alignItems: "center",
  },
  segmentBtnActive: {
    backgroundColor: COLORS.card,
  },
  segmentText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  segmentTextActive: {
    color: COLORS.primary,
    fontWeight: "700",
  },
  actionRow: {
    marginBottom: 12,
  },
  addButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.md,
    paddingVertical: 12,
  },
  addButtonText: {
    fontSize: 13.5,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: 14,
    minHeight: 44,
    marginBottom: 16,
    gap: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    color: COLORS.textPrimary,
    paddingVertical: 9,
  },
  resetText: {
    fontSize: 12,
    color: COLORS.primary,
    fontWeight: "700",
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: COLORS.dangerBg,
    borderWidth: 1,
    borderColor: COLORS.dangerBorder,
    borderRadius: RADIUS.md,
    padding: 12,
    marginBottom: 12,
    gap: 8,
  },
  errorText: {
    fontSize: 12.5,
    color: COLORS.dangerDark,
    flex: 1,
  },
  loadingBox: {
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 30,
  },
  loadingText: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
  },
  emptyBox: {
    alignItems: "center",
    backgroundColor: COLORS.surfaceSubtle,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.lg,
    padding: 24,
  },
  emptyIconBox: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: COLORS.primarySoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  emptyTitle: {
    fontSize: 14.5,
    fontWeight: "700",
    color: COLORS.textPrimary,
    marginBottom: 4,
  },
  emptySubtitle: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
    textAlign: "center",
    lineHeight: 18,
  },
  card: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 12,
    gap: 8,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  cardTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 14.5,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  metaText: {
    flex: 1,
    minWidth: 0,
    fontSize: 12.5,
    color: COLORS.textSecondary,
  },
  statusBadge: {
    borderRadius: RADIUS.pill,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  statusActive: {
    backgroundColor: COLORS.successBg,
  },
  statusInactive: {
    backgroundColor: COLORS.neutralBadgeBg,
  },
  statusText: {
    fontSize: 11,
    fontWeight: "600",
  },
  codeBadge: {
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  codeBadgeText: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.primary,
  },
  statsRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    marginTop: 6,
  },
  statItem: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  statDivider: {
    width: 1,
    alignSelf: "stretch",
    backgroundColor: COLORS.border,
    marginHorizontal: 10,
  },
  statLabel: {
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  statValue: {
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  cardActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    marginTop: 8,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
    gap: 8,
  },
  actionBtnPrimary: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  actionBtn: {
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.surfaceSubtle,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  actionText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: COLORS.primary,
  },
  actionBtnDanger: {
    backgroundColor: COLORS.dangerBg,
    borderColor: COLORS.dangerBorder,
  },
  actionDangerText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: COLORS.dangerText,
  },
  pressed: {
    opacity: 0.85,
  },
  confirmCard: {
    paddingHorizontal: 20,
    paddingBottom: 6,
  },
  confirmTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  confirmDesc: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
    lineHeight: 18,
    marginTop: 5,
    marginBottom: 16,
  },
  confirmActionRow: {
    flexDirection: "row",
    gap: 10,
  },
  confirmBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: RADIUS.md,
    alignItems: "center",
    justifyContent: "center",
  },
  confirmCancelBtn: {
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.background,
  },
  confirmCancelText: {
    fontSize: 13.5,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  confirmDeleteBtn: {
    backgroundColor: COLORS.dangerText,
  },
  confirmDeleteText: {
    fontSize: 13.5,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
});
