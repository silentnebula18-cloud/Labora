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
import { SafeAreaView } from "react-native-safe-area-context";

import AppIcon from "../../../components/AppIcon";
import BottomSheetModal from "../../../components/BottomSheetModal";
import SelectDropdown, {
  type DropdownOption,
} from "../../../components/SelectDropdown";
import { COLORS, RADIUS } from "../../../constants/theme";
import { useAuth } from "../../../context/AuthContext";
import {
  describeFirestoreError,
  getUserProfiles,
  subscribeAllClasses,
  subscribeClassMembers,
  transferAssistantBetweenClasses,
  transferStudentBetweenClasses,
  type UserLookup,
} from "../../../services/classService";
import { subscribeLaboratories } from "../../../services/laboratoryService";
import type {
  ClassMember,
  ClassRecord,
  Laboratory,
} from "../../../types";

type TransferMode = "students" | "assistants";

const MODE_TABS: { key: TransferMode; label: string }[] = [
  { key: "students", label: "Praktikan" },
  { key: "assistants", label: "Asprak" },
];

export default function TransferScreen() {
  const { user } = useAuth();

  const [mode, setMode] = useState<TransferMode>("students");
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [laboratories, setLaboratories] = useState<Laboratory[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [members, setMembers] = useState<ClassMember[]>([]);
  const [assistants, setAssistants] = useState<UserLookup[]>([]);
  const [peopleLoading, setPeopleLoading] = useState(false);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [confirmVisible, setConfirmVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    return subscribeAllClasses(setClasses, (err) => {
      setError(describeFirestoreError(err));
    });
  }, []);

  useEffect(() => {
    return subscribeLaboratories(setLaboratories, (err) => {
      setError(describeFirestoreError(err));
    });
  }, []);

  const labMap = useMemo(
    () => new Map(laboratories.map((lab) => [lab.id, lab])),
    [laboratories],
  );

  const classOptions = useMemo<DropdownOption[]>(
    () =>
      classes.map((item) => {
        const lab = item.labId ? labMap.get(item.labId) : undefined;
        return {
          value: item.id,
          label: `${item.mataKuliah} • ${item.kodeKelas}`,
          subtitle: item.ruang || lab?.nama || "Ruang belum diatur",
          badge: item.kodeKelas,
        };
      }),
    [classes, labMap],
  );

  const sourceClass = classes.find((item) => item.id === sourceId) ?? null;
  const targetClass = classes.find((item) => item.id === targetId) ?? null;

  useEffect(() => {
    if (mode !== "students" || !sourceId) return;

    let active = true;
    const unsubscribe = subscribeClassMembers(
      sourceId,
      (items) => {
        if (!active) return;
        setMembers(items);
        setPeopleLoading(false);
      },
      (err) => {
        if (!active) return;
        setError(describeFirestoreError(err));
        setPeopleLoading(false);
      },
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [sourceId, mode]);

  useEffect(() => {
    if (mode !== "assistants" || !sourceId) return;

    const uids =
      classes.find((item) => item.id === sourceId)?.assistants ?? [];

    let cancelled = false;

    getUserProfiles(uids)
      .then((profiles) => {
        if (!cancelled) setAssistants(profiles);
      })
      .catch((err) => {
        if (!cancelled) setError(describeFirestoreError(err));
      })
      .finally(() => {
        if (!cancelled) setPeopleLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [sourceId, mode, classes]);

  const targetMemberIds = new Set(targetClass?.memberIds ?? []);
  const targetAssistantIds = new Set(targetClass?.assistants ?? []);

  const selectedMember =
    mode === "students"
      ? (members.find((item) => item.uid === selectedUid) ?? null)
      : null;
  const selectedAssistant =
    mode === "assistants"
      ? (assistants.find((item) => item.uid === selectedUid) ?? null)
      : null;

  const selectedName =
    selectedMember?.nama ?? selectedAssistant?.nama ?? "Anggota";

  function handleModeChange(nextMode: TransferMode) {
    setMode(nextMode);
    setSelectedUid(null);
    setError(null);
    setSuccess(null);
    setMembers([]);
    setAssistants([]);

    const nextClass = classes.find((item) => item.id === sourceId);
    const hasAssistants = (nextClass?.assistants.length ?? 0) > 0;
    setPeopleLoading(
      !!sourceId && (nextMode === "students" || hasAssistants),
    );
  }

  function handleSourceChange(value: string) {
    setSourceId(value);
    if (value === targetId) setTargetId("");
    setSelectedUid(null);
    setError(null);
    setSuccess(null);
    setMembers([]);
    setAssistants([]);

    const nextClass = classes.find((item) => item.id === value);
    const hasAssistants = (nextClass?.assistants.length ?? 0) > 0;
    setPeopleLoading(!!value && (mode === "students" || hasAssistants));
  }

  function handleTargetChange(value: string) {
    setTargetId(value);
    setSelectedUid(null);
    setError(null);
    setSuccess(null);
  }

  async function performTransfer() {
    if (!user) return;

    if (!sourceId || !targetId) {
      setError("Pilih kelas asal dan kelas tujuan.");
      return;
    }
    if (sourceId === targetId) {
      setError("Kelas asal dan kelas tujuan harus berbeda.");
      return;
    }
    if (!selectedUid) {
      setError("Pilih anggota yang akan dipindahkan.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      if (mode === "students" && selectedMember) {
        await transferStudentBetweenClasses({
          sourceClassId: sourceId,
          targetClassId: targetId,
          uid: selectedMember.uid,
          member: {
            nama: selectedMember.nama,
            nim: selectedMember.nim,
            email: selectedMember.email,
          },
        });
      } else if (mode === "assistants" && selectedAssistant) {
        await transferAssistantBetweenClasses({
          sourceClassId: sourceId,
          targetClassId: targetId,
          uid: selectedAssistant.uid,
        });
      } else {
        setError("Anggota yang dipilih tidak valid.");
        return;
      }

      setSuccess(
        `${selectedName} berhasil dipindahkan ke ${targetClass?.mataKuliah ?? "kelas tujuan"} • ${targetClass?.kodeKelas ?? ""}.`,
      );
      setSelectedUid(null);
    } catch (err) {
      setError(describeFirestoreError(err));
    } finally {
      setSubmitting(false);
    }
  }

  function handleTransferPress() {
    if (!sourceId || !targetId) {
      setError("Pilih kelas asal dan kelas tujuan.");
      return;
    }
    if (!selectedUid) {
      setError("Pilih anggota yang akan dipindahkan.");
      return;
    }
    setConfirmVisible(true);
  }

  const showEmptyPeople =
    !!sourceId &&
    !peopleLoading &&
    (mode === "students" ? members.length === 0 : assistants.length === 0);

  return (
    <SafeAreaView
      style={styles.safe}
      edges={["top", "left", "right", "bottom"]}
    >
      <StatusBar style="dark" />

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.headerBlock}>
          <Pressable
            style={styles.backRow}
            onPress={() => router.back()}
            hitSlop={10}
          >
            <AppIcon
              name="chevron-left"
              size={20}
              color={COLORS.textPrimary}
            />
            <Text style={styles.title}>Transfer Anggota</Text>
          </Pressable>
          <Text
            style={styles.subtitle}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            Pindahkan praktikan atau asprak antar-kelas.
          </Text>
        </View>

        <View style={styles.segmentRow}>
          {MODE_TABS.map((tab) => {
            const active = mode === tab.key;
            return (
              <Pressable
                key={tab.key}
                style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                onPress={() => handleModeChange(tab.key)}
              >
                <Text
                  style={[
                    styles.segmentText,
                    active && styles.segmentTextActive,
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Kelas asal</Text>
          <SelectDropdown
            value={sourceId}
            options={classOptions}
            onChange={handleSourceChange}
            placeholder="Pilih kelas asal"
            emptyText="Belum ada kelas."
          />
          {sourceClass && (
            <Text style={styles.classHint}>
              {sourceClass.memberIds?.length ?? 0} praktikan •{" "}
              {sourceClass.assistants.length} asprak
            </Text>
          )}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Kelas tujuan</Text>
          <SelectDropdown
            value={targetId}
            options={classOptions.filter((item) => item.value !== sourceId)}
            onChange={handleTargetChange}
            placeholder="Pilih kelas tujuan"
            emptyText="Belum ada kelas tujuan."
          />
          {targetClass && (
            <Text style={styles.classHint}>
              {targetClass.memberIds?.length ?? 0} praktikan •{" "}
              {targetClass.assistants.length} asprak
            </Text>
          )}
        </View>

        {error && (
          <View style={styles.errorBox}>
            <AppIcon name="alert" size={16} color={COLORS.dangerText} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {success && (
          <View style={styles.successBox}>
            <AppIcon name="check" size={16} color={COLORS.successText} />
            <Text style={styles.successText}>{success}</Text>
          </View>
        )}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            {mode === "students" ? "Pilih praktikan" : "Pilih asprak"}
          </Text>

          {!sourceId && (
            <Text style={styles.hintText}>
              Pilih kelas asal untuk menampilkan daftar anggota.
            </Text>
          )}

          {!!sourceId && peopleLoading && (
            <View style={styles.loadingBox}>
              <ActivityIndicator color={COLORS.primary} />
              <Text style={styles.loadingText}>Memuat anggota…</Text>
            </View>
          )}

          {showEmptyPeople && (
            <View style={styles.emptyBox}>
              <AppIcon name="users" size={22} color={COLORS.primary} />
              <Text style={styles.emptyText}>
                {mode === "students"
                  ? "Belum ada praktikan di kelas asal."
                  : "Belum ada asprak di kelas asal."}
              </Text>
            </View>
          )}

          {!peopleLoading &&
            mode === "students" &&
            members.map((member) => {
              const disabled =
                targetMemberIds.has(member.uid) ||
                targetAssistantIds.has(member.uid);
              const selected = selectedUid === member.uid;

              return (
                <Pressable
                  key={member.uid}
                  style={[
                    styles.personRow,
                    selected && styles.personRowSelected,
                    disabled && styles.personRowDisabled,
                  ]}
                  onPress={() => setSelectedUid(member.uid)}
                  disabled={disabled}
                >
                  <View
                    style={[
                      styles.radio,
                      selected && styles.radioSelected,
                    ]}
                  >
                    {selected && (
                      <AppIcon
                        name="check"
                        size={12}
                        color={COLORS.textOnPrimary}
                      />
                    )}
                  </View>
                  <View style={styles.personTextWrap}>
                    <Text style={styles.personName} numberOfLines={1}>
                      {member.nama || "Tanpa nama"}
                    </Text>
                    <Text style={styles.personMeta} numberOfLines={1}>
                      {member.nim} • {member.email}
                    </Text>
                  </View>
                  {disabled && (
                    <Text style={styles.personDisabledText}>
                      Sudah di tujuan
                    </Text>
                  )}
                </Pressable>
              );
            })}

          {!peopleLoading &&
            mode === "assistants" &&
            assistants.map((assistant) => {
              const disabled =
                targetAssistantIds.has(assistant.uid) ||
                targetMemberIds.has(assistant.uid);
              const selected = selectedUid === assistant.uid;
              const roleLabel = assistant.roles.includes("aslab")
                ? "Aslab"
                : "Asprak";

              return (
                <Pressable
                  key={assistant.uid}
                  style={[
                    styles.personRow,
                    selected && styles.personRowSelected,
                    disabled && styles.personRowDisabled,
                  ]}
                  onPress={() => setSelectedUid(assistant.uid)}
                  disabled={disabled}
                >
                  <View
                    style={[
                      styles.radio,
                      selected && styles.radioSelected,
                    ]}
                  >
                    {selected && (
                      <AppIcon
                        name="check"
                        size={12}
                        color={COLORS.textOnPrimary}
                      />
                    )}
                  </View>
                  <View style={styles.personTextWrap}>
                    <Text style={styles.personName} numberOfLines={1}>
                      {assistant.nama || "Tanpa nama"}
                    </Text>
                    <Text style={styles.personMeta} numberOfLines={1}>
                      {assistant.nim} • {roleLabel}
                    </Text>
                  </View>
                  {disabled && (
                    <Text style={styles.personDisabledText}>
                      Sudah di tujuan
                    </Text>
                  )}
                </Pressable>
              );
            })}
        </View>

        <Pressable
          style={({ pressed }) => [
            styles.transferBtn,
            (!selectedUid || submitting) && styles.transferBtnDisabled,
            pressed && styles.pressed,
          ]}
          onPress={handleTransferPress}
          disabled={!selectedUid || submitting}
        >
          {submitting ? (
            <ActivityIndicator size="small" color={COLORS.textOnPrimary} />
          ) : (
            <>
              <AppIcon name="switch" size={16} color={COLORS.textOnPrimary} />
              <Text style={styles.transferBtnText}>
                Pindahkan {selectedName}
              </Text>
            </>
          )}
        </Pressable>
      </ScrollView>

      <BottomSheetModal
        visible={confirmVisible}
        onClose={() => {
          if (!submitting) setConfirmVisible(false);
        }}
      >
        <View style={styles.confirmSheet}>
          <Text style={styles.confirmTitle}>Pindahkan Anggota?</Text>
          <Text style={styles.confirmDesc}>
            {selectedName} akan dipindahkan dari{" "}
            {sourceClass
              ? `${sourceClass.mataKuliah} • ${sourceClass.kodeKelas}`
              : "kelas asal"}{" "}
            ke{" "}
            {targetClass
              ? `${targetClass.mataKuliah} • ${targetClass.kodeKelas}`
              : "kelas tujuan"}
            . Jadwal praktikum kelas tidak ikut dipindahkan.
          </Text>
          <View style={styles.confirmRow}>
            <Pressable
              style={[styles.confirmBtn, styles.confirmCancelBtn]}
              onPress={() => setConfirmVisible(false)}
              disabled={submitting}
            >
              <Text style={styles.confirmCancelText}>Batal</Text>
            </Pressable>
            <Pressable
              style={[styles.confirmBtn, styles.confirmSubmitBtn]}
              onPress={() => {
                setConfirmVisible(false);
                void performTransfer();
              }}
              disabled={submitting}
            >
              <Text style={styles.confirmSubmitText}>Pindahkan</Text>
            </Pressable>
          </View>
        </View>
      </BottomSheetModal>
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
    marginLeft: 28,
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
  section: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 14,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.textPrimary,
    marginBottom: 10,
  },
  classHint: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
    marginTop: 7,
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
    fontSize: 12,
    color: COLORS.dangerDark,
    flex: 1,
  },
  successBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: COLORS.successBg,
    borderWidth: 1,
    borderColor: COLORS.successBorder,
    borderRadius: RADIUS.md,
    padding: 12,
    marginBottom: 12,
    gap: 8,
  },
  successText: {
    fontSize: 12,
    color: COLORS.successText,
    flex: 1,
    lineHeight: 17,
  },
  hintText: {
    fontSize: 12,
    color: COLORS.textSecondary,
    lineHeight: 17,
  },
  loadingBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 18,
  },
  loadingText: {
    fontSize: 12,
    color: COLORS.textSecondary,
  },
  emptyBox: {
    alignItems: "center",
    gap: 6,
    paddingVertical: 16,
  },
  emptyText: {
    fontSize: 12,
    color: COLORS.textSecondary,
    textAlign: "center",
  },
  personRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.background,
    paddingHorizontal: 12,
    paddingVertical: 12,
    marginBottom: 10,
  },
  personRowSelected: {
    borderColor: COLORS.primary,
    backgroundColor: COLORS.primarySurface,
  },
  personRowDisabled: {
    opacity: 0.5,
  },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: COLORS.borderStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  radioSelected: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  personTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  personName: {
    fontSize: 13,
    fontWeight: "600",
    color: COLORS.textPrimary,
  },
  personMeta: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
  },
  personDisabledText: {
    fontSize: 10.5,
    fontWeight: "600",
    color: COLORS.textMuted,
  },
  transferBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.md,
    paddingVertical: 14,
  },
  transferBtnDisabled: {
    opacity: 0.45,
  },
  transferBtnText: {
    fontSize: 13.5,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
  pressed: {
    opacity: 0.85,
  },
  confirmSheet: {
    paddingHorizontal: 20,
    paddingBottom: 6,
  },
  confirmTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  confirmDesc: {
    fontSize: 13,
    lineHeight: 19,
    color: COLORS.textSecondary,
    marginTop: 6,
    marginBottom: 18,
  },
  confirmRow: {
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
  confirmSubmitBtn: {
    backgroundColor: COLORS.primary,
  },
  confirmSubmitText: {
    fontSize: 13.5,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
});
