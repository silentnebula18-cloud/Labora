import { useMemo, useState } from "react";
import {
  ActivityIndicator,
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
import BottomSheetModal from "./BottomSheetModal";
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
  labId?: string;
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
  const [labId, setLabId] = useState(() => {
    if (initialValues?.labId) return initialValues.labId;
    const initialRuang = initialValues?.ruang?.trim().toLowerCase();
    if (initialRuang) {
      const matched = laboratories.find(
        (lab) => lab.nama.trim().toLowerCase() === initialRuang,
      );
      if (matched) return matched.id;
    }
    return "";
  });
  const [gracePeriodMinutes, setGracePeriodMinutes] = useState(
    initialValues?.gracePeriodMinutes ?? "15",
  );
  const [fineAmount, setFineAmount] = useState(
    initialValues?.fineAmount ?? "10000",
  );
  const [errors, setErrors] = useState<FieldErrors>({});

  const labOptions = useMemo<DropdownOption[]>(
    () =>
      laboratories.map((lab) => ({
        value: lab.id,
        label: lab.nama,
        subtitle: lab.alamat,
        badge: lab.aktif ? "Aktif" : "Nonaktif",
      })),
    [laboratories],
  );

  function handleSubmit() {
    if (submitting) return;

    const nextErrors: FieldErrors = {};
    const grace = Number(gracePeriodMinutes.trim());
    const fine = Number(fineAmount.trim());
    const selectedLab = laboratories.find((item) => item.id === labId);

    if (!mataKuliah.trim()) {
      nextErrors.mataKuliah = "Mata kuliah wajib diisi";
    }
    if (!kodeKelas.trim() || !isClassCode(kodeKelas)) {
      nextErrors.kodeKelas = `Kode kelas harus salah satu: ${CLASS_CODES.join(", ")}`;
    }
    if (!labId || !selectedLab) {
      nextErrors.labId = "Laboratorium wajib dipilih";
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
    if (Object.keys(nextErrors).length > 0 || !selectedLab) return;

    onSubmit({
      mataKuliah: mataKuliah.trim(),
      kodeKelas: kodeKelas.trim().toUpperCase(),
      labId: selectedLab.id,
      ruang: selectedLab.nama.trim(),
      gracePeriodMinutes: String(Math.floor(grace)),
      fineAmount: String(Math.floor(fine)),
    });
  }

  return (
    <View style={styles.card} accessibilityViewIsModal>
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        contentContainerStyle={styles.scrollContent}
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
          <Text style={styles.label}>
            Laboratorium <Text style={styles.req}>*</Text>
          </Text>
          <SelectDropdown
            value={labId}
            options={labOptions}
            onChange={(selected) => {
              setLabId(selected);
              setErrors((prev) => ({ ...prev, labId: undefined }));
            }}
            placeholder="Pilih laboratorium"
            emptyText="Belum ada laboratorium. Tambahkan laboratorium terlebih dahulu."
            disabled={submitting}
            hasError={!!errors.labId}
          />
          {errors.labId && (
            <Text style={styles.errorText}>{errors.labId}</Text>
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
    <BottomSheetModal
      visible={visible}
      onClose={() => {
        if (!submitting) onClose();
      }}
      maxHeight="90%"
      canDragBody={false}
    >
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
    </BottomSheetModal>
  );
}

const styles = StyleSheet.create({
  card: {
    flexShrink: 1,
    paddingHorizontal: 20,
  },
  scrollContent: {
    paddingBottom: 20,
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
