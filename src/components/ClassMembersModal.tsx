import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { COLORS, RADIUS } from "../constants/theme";
import { useAuth } from "../context/AuthContext";
import {
  addClassAssistant,
  addClassMember,
  describeFirestoreError,
  findUserByNim,
  getUserProfiles,
  removeClassAssistant,
  removeClassMember,
  subscribeClassMembers,
  type UserLookup,
} from "../services/classService";
import type { ClassMember, ClassRecord } from "../types";
import AppIcon from "./AppIcon";
import BottomSheetModal from "./BottomSheetModal";

const NIM_PATTERN = /^\d{14}$/;

interface ClassMembersModalProps {
  visible: boolean;
  classItem: ClassRecord | null;
  onClose: () => void;
}

type MemberTab = "students" | "assistants";

export default function ClassMembersModal({
  visible,
  classItem,
  onClose,
}: ClassMembersModalProps) {
  const { user } = useAuth();
  const [tab, setTab] = useState<MemberTab>("students");
  const [nimInput, setNimInput] = useState("");
  const [members, setMembers] = useState<ClassMember[]>([]);
  const [loadedMembersClassId, setLoadedMembersClassId] = useState<string>("");
  const [assistants, setAssistants] = useState<UserLookup[]>([]);
  const [loadedAssistantsKey, setLoadedAssistantsKey] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [removingUid, setRemovingUid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const classId = classItem?.id ?? "";
  const assistantsKey = (classItem?.assistants ?? []).join(",");
  const assistantUids = assistantsKey
    ? assistantsKey.split(",").filter(Boolean)
    : [];

  useEffect(() => {
    if (!visible || !classId) return;
    const unsubscribe = subscribeClassMembers(
      classId,
      (items) => {
        setMembers(items);
        setLoadedMembersClassId(classId);
      },
      (err) => {
        setError(describeFirestoreError(err));
        setLoadedMembersClassId(classId);
      },
    );
    return unsubscribe;
  }, [visible, classId]);

  useEffect(() => {
    if (!visible || !classId) return;
    const uids = assistantsKey ? assistantsKey.split(",").filter(Boolean) : [];
    if (uids.length === 0) return;

    let cancelled = false;
    getUserProfiles(uids)
      .then((profiles) => {
        if (!cancelled) {
          setAssistants(profiles);
          setLoadedAssistantsKey(`${classId}:${assistantsKey}`);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(describeFirestoreError(err));
          setLoadedAssistantsKey(`${classId}:${assistantsKey}`);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [visible, classId, assistantsKey]);

  const loadingMembers =
    visible && !!classId && loadedMembersClassId !== classId;
  const displayedAssistants = assistantUids.length === 0 ? [] : assistants;
  const loadingAssistants =
    visible &&
    !!classId &&
    assistantUids.length > 0 &&
    loadedAssistantsKey !== `${classId}:${assistantsKey}`;

  function handleTabChange(next: MemberTab) {
    setTab(next);
    setNimInput("");
    setError(null);
    setSuccess(null);
  }

  async function handleAdd() {
    if (!classItem || submitting) return;

    const nim = nimInput.trim();
    if (!nim) {
      setError("NIM wajib diisi.");
      return;
    }
    if (!NIM_PATTERN.test(nim)) {
      setError("NIM harus terdiri dari 14 digit angka.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      const found = await findUserByNim(nim);
      if (!found) {
        setError(`Akun dengan NIM ${nim} tidak ditemukan.`);
        return;
      }

      if (tab === "students") {
        if (found.uid === user?.id) {
          setError("Tidak dapat mendaftarkan akun Aslab sendiri sebagai praktikan.");
          return;
        }
        if (classItem.assistants.includes(found.uid)) {
          setError("Pengguna ini sudah terdaftar sebagai asisten kelas.");
          return;
        }
        if (!found.roles.includes("praktikan")) {
          setError("Akun tersebut tidak memiliki peran praktikan.");
          return;
        }
        if (members.some((item) => item.uid === found.uid)) {
          setError("Praktikan sudah terdaftar di kelas ini.");
          return;
        }

        await addClassMember(classItem.id, found, classItem.assistants);
        setSuccess(`${found.nama} berhasil ditambahkan sebagai praktikan.`);
      } else {
        if (
          !found.roles.includes("asisten") &&
          !found.roles.includes("aslab")
        ) {
          setError("Akun tersebut bukan asisten praktikum maupun Aslab.");
          return;
        }
        if (
          (classItem.memberIds ?? []).includes(found.uid) ||
          members.some((item) => item.uid === found.uid)
        ) {
          setError("Pengguna ini terdaftar sebagai praktikan di kelas ini.");
          return;
        }
        if (classItem.assistants.includes(found.uid)) {
          setError("Asisten sudah terdaftar di kelas ini.");
          return;
        }

        await addClassAssistant(
          classItem.id,
          found,
          classItem.memberIds ?? members.map((m) => m.uid),
        );
        setSuccess(`${found.nama} berhasil ditambahkan sebagai asisten kelas.`);
      }

      setNimInput("");
    } catch (err) {
      setError(describeFirestoreError(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRemove(uid: string, nama: string) {
    if (!classItem || removingUid) return;
    setRemovingUid(uid);
    setError(null);
    setSuccess(null);

    try {
      if (tab === "students") {
        await removeClassMember(classItem.id, uid);
        setSuccess(`${nama} dihapus dari daftar praktikan.`);
      } else {
        await removeClassAssistant(classItem.id, uid);
        setSuccess(`${nama} dihapus dari daftar asisten.`);
      }
    } catch (err) {
      setError(describeFirestoreError(err));
    } finally {
      setRemovingUid(null);
    }
  }

  if (!classItem) return null;

  const isLoading = tab === "students" ? loadingMembers : loadingAssistants;

  return (
    <BottomSheetModal
      visible={visible}
      onClose={() => {
        if (submitting || removingUid) return;
        setNimInput("");
        setError(null);
        setSuccess(null);
        onClose();
      }}
      maxHeight="88%"
      canDragBody={false}
      header={
        <View style={styles.header}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.title} numberOfLines={1}>
              Anggota Kelas
            </Text>
            <Text style={styles.subtitle} numberOfLines={1}>
              {classItem.mataKuliah} · Kelas {classItem.kodeKelas}
            </Text>
          </View>
          <Pressable
            style={styles.closeBtn}
            onPress={onClose}
            disabled={submitting || !!removingUid}
            hitSlop={8}
          >
            <AppIcon name="close" size={18} color={COLORS.textSecondary} />
          </Pressable>
        </View>
      }
    >
      <View style={styles.bodyWrap}>
        <ScrollView
          style={styles.listScroll}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
        >
        <View style={styles.segmentRow}>
          <Pressable
            style={[
              styles.segmentBtn,
              tab === "students" && styles.segmentBtnActive,
            ]}
            onPress={() => handleTabChange("students")}
          >
            <Text
              style={[
                styles.segmentText,
                tab === "students" && styles.segmentTextActive,
              ]}
            >
              Praktikan ({members.length})
            </Text>
          </Pressable>
          <Pressable
            style={[
              styles.segmentBtn,
              tab === "assistants" && styles.segmentBtnActive,
            ]}
            onPress={() => handleTabChange("assistants")}
          >
            <Text
              style={[
                styles.segmentText,
                tab === "assistants" && styles.segmentTextActive,
              ]}
            >
              Asprak ({classItem.assistants.length})
            </Text>
          </Pressable>
        </View>

        <Text style={styles.label}>
          {tab === "students"
            ? "Tambah Praktikan (Single Insert)"
            : "Tambah Asprak (Single Insert)"}
        </Text>
        <View style={styles.inputRow}>
          <TextInput
            style={styles.input}
            value={nimInput}
            onChangeText={(text) => {
              setNimInput(text.replace(/[^0-9]/g, ""));
              setError(null);
            }}
            placeholder="Masukkan 14 digit NIM"
            placeholderTextColor={COLORS.textMuted}
            selectionColor={COLORS.primary}
            keyboardType="numeric"
            maxLength={14}
            editable={!submitting}
          />
          <Pressable
            style={({ pressed }) => [
              styles.addBtn,
              submitting && styles.btnDisabled,
              pressed && !submitting && styles.pressed,
            ]}
            onPress={() => void handleAdd()}
            disabled={submitting}
          >
            {submitting ? (
              <ActivityIndicator size="small" color={COLORS.textOnPrimary} />
            ) : (
              <>
                <AppIcon name="plus" size={15} color={COLORS.textOnPrimary} />
                <Text style={styles.addBtnText}>Tambah</Text>
              </>
            )}
          </Pressable>
        </View>

        {error && (
          <View style={styles.errorBox}>
            <AppIcon name="alert" size={15} color={COLORS.dangerText} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {success && (
          <View style={styles.successBox}>
            <AppIcon name="check" size={15} color={COLORS.successText} />
            <Text style={styles.successText}>{success}</Text>
          </View>
        )}

          {isLoading ? (
            <View style={styles.centerBox}>
              <ActivityIndicator color={COLORS.primary} />
              <Text style={styles.centerText}>Memuat daftar anggota…</Text>
            </View>
          ) : tab === "students" ? (
            members.length === 0 ? (
              <View style={styles.emptyBox}>
                <AppIcon name="users" size={22} color={COLORS.primary} />
                <Text style={styles.emptyText}>
                  Belum ada praktikan di kelas ini.
                </Text>
              </View>
            ) : (
              members.map((member) => {
                const isRemoving = removingUid === member.uid;
                return (
                  <View key={member.uid} style={styles.personRow}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.personName} numberOfLines={1}>
                        {member.nama || "Tanpa nama"}
                      </Text>
                      <Text style={styles.personMeta} numberOfLines={1}>
                        {member.nim} · {member.email}
                      </Text>
                    </View>
                    <Pressable
                      style={({ pressed }) => [
                        styles.removeBtn,
                        pressed && styles.pressed,
                        isRemoving && styles.btnDisabled,
                      ]}
                      onPress={() =>
                        void handleRemove(member.uid, member.nama || member.nim)
                      }
                      disabled={!!removingUid}
                    >
                      {isRemoving ? (
                        <ActivityIndicator
                          size="small"
                          color={COLORS.dangerText}
                        />
                      ) : (
                        <AppIcon
                          name="trash"
                          size={14}
                          color={COLORS.dangerText}
                        />
                      )}
                    </Pressable>
                  </View>
                );
              })
            )
          ) : displayedAssistants.length === 0 ? (
            <View style={styles.emptyBox}>
              <AppIcon
                name="user-round-check"
                size={22}
                color={COLORS.primary}
              />
              <Text style={styles.emptyText}>
                Belum ada asisten praktikum yang ditugaskan.
              </Text>
            </View>
          ) : (
            displayedAssistants.map((assistant) => {
              const isRemoving = removingUid === assistant.uid;
              return (
                <View key={assistant.uid} style={styles.personRow}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.personName} numberOfLines={1}>
                      {assistant.nama || "Tanpa nama"}
                    </Text>
                    <Text style={styles.personMeta} numberOfLines={1}>
                      {assistant.nim} · {assistant.email}
                    </Text>
                  </View>
                  <Pressable
                    style={({ pressed }) => [
                      styles.removeBtn,
                      pressed && styles.pressed,
                      isRemoving && styles.btnDisabled,
                    ]}
                    onPress={() =>
                      void handleRemove(
                        assistant.uid,
                        assistant.nama || assistant.nim,
                      )
                    }
                    disabled={!!removingUid}
                  >
                    {isRemoving ? (
                      <ActivityIndicator
                        size="small"
                        color={COLORS.dangerText}
                      />
                    ) : (
                      <AppIcon
                        name="trash"
                        size={14}
                        color={COLORS.dangerText}
                      />
                    )}
                  </Pressable>
                </View>
              );
            })
          )}
        </ScrollView>
      </View>
    </BottomSheetModal>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 20,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  title: {
    fontSize: 17,
    fontWeight: "700",
    color: COLORS.textPrimary,
    letterSpacing: -0.2,
  },
  subtitle: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  bodyWrap: {
    flexShrink: 1,
    paddingHorizontal: 20,
    paddingTop: 14,
  },
  segmentRow: {
    flexDirection: "row",
    backgroundColor: COLORS.segmentedTrack,
    borderRadius: RADIUS.md,
    padding: 3,
    gap: 3,
    marginBottom: 14,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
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
  label: {
    fontSize: 12.5,
    fontWeight: "600",
    color: COLORS.textPrimary,
    marginBottom: 6,
  },
  inputRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 10,
  },
  input: {
    flex: 1,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    color: COLORS.textPrimary,
  },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.md,
    paddingHorizontal: 14,
  },
  addBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.dangerBg,
    borderWidth: 1,
    borderColor: COLORS.dangerBorder,
    borderRadius: RADIUS.md,
    padding: 10,
    marginBottom: 10,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    color: COLORS.dangerDark,
  },
  successBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.successBg,
    borderWidth: 1,
    borderColor: COLORS.successBorder,
    borderRadius: RADIUS.md,
    padding: 10,
    marginBottom: 10,
  },
  successText: {
    flex: 1,
    fontSize: 12,
    color: COLORS.successText,
  },
  listScroll: {
    flexShrink: 1,
  },
  listContent: {
    paddingBottom: 20,
  },
  centerBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 24,
    gap: 8,
  },
  centerText: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
  },
  emptyBox: {
    alignItems: "center",
    gap: 6,
    paddingVertical: 24,
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyText: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
    textAlign: "center",
  },
  personRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: COLORS.surfaceSubtle,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
  },
  personName: {
    fontSize: 13,
    fontWeight: "600",
    color: COLORS.textPrimary,
  },
  personMeta: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  removeBtn: {
    width: 32,
    height: 32,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.dangerBg,
    borderWidth: 1,
    borderColor: COLORS.dangerBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  btnDisabled: {
    opacity: 0.6,
  },
  pressed: {
    opacity: 0.82,
  },
});
