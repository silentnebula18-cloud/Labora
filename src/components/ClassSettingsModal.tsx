import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { CLASS_CODES, isClassCode } from "../constants/classes";
import { COLORS, RADIUS } from "../constants/theme";
import { CLASS_LIMITS } from "../services/classService";
import type { Laboratory } from "../types";
import AppIcon from "./AppIcon";
import ClassCodeDropdown from "./ClassCodeDropdown";
import SelectDropdown, { type DropdownOption } from "./SelectDropdown";

export interface ClassSettingsDraft {
  mataKuliah: string;
  kodeKelas: string;
  labId: string;
  ruang: string;
  gracePeriodMinutes: string;
  fineAmount: string;
}

interface ClassSettingsModalProps {
  visible: boolean;
  mode: "create" | "edit";
  initialValues?: ClassSettingsDraft | null;
  laboratories: Laboratory[];
  submitting?: boolean;
  error?: string | null;
  onSubmit: (values: ClassSettingsDraft) => void;
  onClose: () => void;
}

interface FieldErrors {
  mataKuliah?: string;
  kodeKelas?: string;
  ruang?: string;
  gracePeriodMinutes?: string;
  fineAmount?: string;
}

interface FormInnerProps {
  mode: "create" | "edit";
  initialValues?: ClassSettingsDraft | null;
  laboratories: Laboratory[];
  submitting: boolean;
  error?: string | null;
  onSubmit: (values: ClassSettingsDraft) => void;
  onClose: () => void;
}

function ClassSettingsFormInner({
  mode,
  initialValues,
  laboratories,
  submitting,
  error,
  onSubmit,
  onClose,
}: FormInnerProps) {
  const [mataKuliah, setMataKuliah] = useState(
    initialValues?.mataKuliah ?? "",
  );
  const [kodeKelas, setKodeKelas] = useState(initialValues?.kodeKelas ?? "");
  const [labId, setLabId] = useState(initialValues?.labId ?? "");
  const [ruang, setRuang] = useState(initialValues?.ruang ?? "");
  const [gracePeriodMinutes, setGracePeriodMinutes] = useState(
    initialValues?.gracePeriodMinutes ?? "15",
  );
  const [fineAmount, setFineAmount] = useState(
    initialValues?.fineAmount ?? "10000",
  );
  const [errors, setErrors] = useState<FieldErrors>({});

  const labOptions = useMemo<DropdownOption[]>(
    () => [
      {
        value: "",
        label: "Tanpa lab",
        subtitle: "Isi nama ruang secara manual",
      },
      ...laboratories.map((lab) => ({
        value: lab.id,
        label: lab.nama,
        subtitle: lab.alamat,
        badge: lab.aktif ? "Aktif" : "Nonaktif",
      })),
    ],
    [laboratories],
  );

  function handleSubmit() {
    if (submitting) return;

    const nextErrors: FieldErrors = {};
    const grace = Number(gracePeriodMinutes.trim());
    const fine = Number(fineAmount.trim());

    if (!mataKuliah.trim()) {
      nextErrors.mataKuliah = "Mata kuliah wajib diisi";
    }
    if (!kodeKelas.trim() || !isClassCode(kodeKelas)) {
      nextErrors.kodeKelas = `Kode kelas harus salah satu: ${CLASS_CODES.join(", ")}`;
    }
    if (!labId && !ruang.trim()) {
      nextErrors.ruang = "Pilih laboratorium atau isi nama ruang";
    }
    if (
      !Number.isFinite(grace) ||
      grace < 0 ||
      grace > CLASS_LIMITS.gracePeriodMax
    ) {
      nextErrors.gracePeriodMinutes = `Grace period harus 0–${CLASS_LIMITS.gracePeriodMax} menit`;
    }
    if (
      !Number.isFinite(fine) ||
      fine <= 0 ||
      fine > CLASS_LIMITS.fineAmountMax
    ) {
      nextErrors.fineAmount = `Nominal denda harus antara 1–${CLASS_LIMITS.fineAmountMax}`;
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    onSubmit({
      mataKuliah: mataKuliah.trim(),
      kodeKelas: kodeKelas.trim().toUpperCase(),
      labId,
      ruang: ruang.trim(),
      gracePeriodMinutes: String(Math.floor(grace)),
      fineAmount: String(Math.floor(fine)),
    });
  }

  return (
    <View style={styles.card} accessibilityViewIsModal>
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.title}>
          {mode === "create" ? "Tambah Kelas" : "Ubah Kelas"}
        </Text>
        <Text style={styles.subtitle}>
          Atur identitas kelas, laboratorium, grace period, dan nominal denda.
        </Text>

        {error && (
          <View style={styles.bannerError}>
            <AppIcon name="alert" size={16} color={COLORS.dangerText} />
            <Text style={styles.bannerErrorText}>{error}</Text>
          </View>
        )}

        <View style={styles.fieldGroup}>
          <Text style={styles.label}>
            Nama mata kuliah <Text style={styles.req}>*</Text>
          </Text>
          <TextInput
            style={[styles.input, errors.mataKuliah && styles.inputError]}
            value={mataKuliah}
            onChangeText={(text) => {
              setMataKuliah(text);
              setErrors((prev) => ({ ...prev, mataKuliah: undefined }));
            }}
            placeholder="Contoh: Algoritma & Pemrograman"
            placeholderTextColor={COLORS.textMuted}
            selectionColor={COLORS.primary}
            maxLength={CLASS_LIMITS.mataKuliahMax}
            editable={!submitting}
          />
          {errors.mataKuliah && (
            <Text style={styles.errorText}>{errors.mataKuliah}</Text>
          )}
        </View>

        <View style={styles.fieldGroup}>
          <Text style={styles.label}>
            Kode kelas <Text style={styles.req}>*</Text>
          </Text>
          <ClassCodeDropdown
            value={kodeKelas}
            onChange={(selected) => {
              setKodeKelas(selected);
              setErrors((prev) => ({ ...prev, kodeKelas: undefined }));
            }}
            disabled={submitting}
            hasError={!!errors.kodeKelas}
          />
          {errors.kodeKelas && (
            <Text style={styles.errorText}>{errors.kodeKelas}</Text>
          )}
        </View>

        <View style={styles.fieldGroup}>
          <Text style={styles.label}>Laboratorium</Text>
          <SelectDropdown
            value={labId}
            options={labOptions}
            onChange={(selected) => {
              setLabId(selected);
              const lab = laboratories.find((item) => item.id === selected);
              if (lab) setRuang(lab.nama);
              setErrors((prev) => ({ ...prev, ruang: undefined }));
            }}
            placeholder="Pilih laboratorium"
            disabled={submitting}
            hasError={!!errors.ruang}
          />
        </View>

        <View style={styles.fieldGroup}>
          <Text style={styles.label}>
            Nama ruang <Text style={styles.req}>*</Text>
          </Text>
          <TextInput
            style={[styles.input, errors.ruang && styles.inputError]}
            value={ruang}
            onChangeText={(text) => {
              setRuang(text);
              setErrors((prev) => ({ ...prev, ruang: undefined }));
            }}
            placeholder="Contoh: Laboratorium Komputer B"
            placeholderTextColor={COLORS.textMuted}
            selectionColor={COLORS.primary}
            editable={!submitting}
          />
          {errors.ruang ? (
            <Text style={styles.errorText}>{errors.ruang}</Text>
          ) : (
            <Text style={styles.hintText}>
              Nama ruang harus sama dengan ruang pada jadwal praktikum.
            </Text>
          )}
        </View>

        <View style={styles.row}>
          <View style={styles.rowItem}>
            <Text style={styles.label}>Grace period (menit)</Text>
            <TextInput
              style={[
                styles.input,
                errors.gracePeriodMinutes && styles.inputError,
              ]}
              value={gracePeriodMinutes}
              onChangeText={(text) => {
                setGracePeriodMinutes(text);
                setErrors((prev) => ({
                  ...prev,
                  gracePeriodMinutes: undefined,
                }));
              }}
              placeholder="15"
              placeholderTextColor={COLORS.textMuted}
              selectionColor={COLORS.primary}
              keyboardType="numeric"
              editable={!submitting}
            />
            {errors.gracePeriodMinutes && (
              <Text style={styles.errorText}>
                {errors.gracePeriodMinutes}
              </Text>
            )}
          </View>

          <View style={styles.rowItem}>
            <Text style={styles.label}>Denda (Rp)</Text>
            <TextInput
              style={[styles.input, errors.fineAmount && styles.inputError]}
              value={fineAmount}
              onChangeText={(text) => {
                setFineAmount(text);
                setErrors((prev) => ({ ...prev, fineAmount: undefined }));
              }}
              placeholder="10000"
              placeholderTextColor={COLORS.textMuted}
              selectionColor={COLORS.primary}
              keyboardType="numeric"
              editable={!submitting}
            />
            {errors.fineAmount && (
              <Text style={styles.errorText}>{errors.fineAmount}</Text>
            )}
          </View>
        </View>

        <View style={styles.actionRow}>
          <Pressable
            style={[styles.btn, styles.cancelBtn]}
            onPress={onClose}
            disabled={submitting}
          >
            <Text style={styles.cancelBtnText}>Batal</Text>
          </Pressable>

          <Pressable
            style={[
              styles.btn,
              styles.submitBtn,
              submitting && { opacity: 0.7 },
            ]}
            onPress={handleSubmit}
            disabled={submitting}
          >
            {submitting ? (
              <ActivityIndicator size="small" color={COLORS.textOnPrimary} />
            ) : (
              <Text style={styles.submitBtnText}>
                {mode === "create" ? "Simpan Kelas" : "Simpan"}
              </Text>
            )}
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

export default function ClassSettingsModal({
  visible,
  mode,
  initialValues,
  laboratories,
  submitting = false,
  error,
  onSubmit,
  onClose,
}: ClassSettingsModalProps) {
  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={submitting ? undefined : onClose}
          accessibilityLabel="Tutup form kelas"
        />

        <ClassSettingsFormInner
          key={
            initialValues
              ? `${initialValues.mataKuliah}-${initialValues.kodeKelas}`
              : "new-class"
          }
          mode={mode}
          initialValues={initialValues}
          laboratories={laboratories}
          submitting={submitting}
          error={error}
          onSubmit={onSubmit}
          onClose={onClose}
        />
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.45)",
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 24,
  },
  card: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.xl,
    padding: 22,
    maxHeight: "90%",
  },
  title: {
    fontSize: 17.5,
    fontWeight: "700",
    color: COLORS.textPrimary,
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
    marginTop: 3,
    marginBottom: 14,
    lineHeight: 18,
  },
  bannerError: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: COLORS.dangerBg,
    borderWidth: 1,
    borderColor: COLORS.dangerBorder,
    borderRadius: RADIUS.md,
    padding: 11,
    marginBottom: 12,
    gap: 8,
  },
  bannerErrorText: {
    flex: 1,
    fontSize: 12,
    color: COLORS.dangerDark,
    fontWeight: "500",
  },
  fieldGroup: {
    marginBottom: 13,
  },
  label: {
    fontSize: 12.5,
    fontWeight: "600",
    color: COLORS.textPrimary,
    marginBottom: 6,
  },
  req: {
    color: COLORS.dangerText,
    fontWeight: "700",
  },
  input: {
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontSize: 13.5,
    color: COLORS.textPrimary,
  },
  inputError: {
    borderColor: COLORS.dangerText,
  },
  errorText: {
    fontSize: 11.5,
    color: COLORS.dangerText,
    marginTop: 4,
  },
  hintText: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
    marginTop: 4,
    lineHeight: 16,
  },
  row: {
    flexDirection: "row",
    gap: 10,
  },
  rowItem: {
    flex: 1,
  },
  actionRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 6,
  },
  btn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: RADIUS.md,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelBtn: {
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.background,
  },
  cancelBtnText: {
    fontSize: 13.5,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  submitBtn: {
    backgroundColor: COLORS.primary,
  },
  submitBtnText: {
    fontSize: 13.5,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
});
