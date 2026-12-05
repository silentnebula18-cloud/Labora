import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import { router } from "expo-router";
import * as Sharing from "expo-sharing";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import AppIcon from "../../../components/AppIcon";
import BottomSheetModal from "../../../components/BottomSheetModal";
import BulkInsertPreviewTable, {
  type PreviewColumn,
  type PreviewRow,
} from "../../../components/BulkInsertPreviewTable";
import ClassCodeDropdown from "../../../components/ClassCodeDropdown";
import SelectDropdown, {
  type DropdownOption,
} from "../../../components/SelectDropdown";
import { COLORS, RADIUS } from "../../../constants/theme";
import { useAuth } from "../../../context/AuthContext";
import { useKeyboardHeight } from "../../../hooks/useKeyboardHeight";
import {
  describeFirestoreError,
  subscribeAllClasses,
} from "../../../services/classService";
import {
  commitBulkAssistants,
  commitBulkClasses,
  commitBulkStudents,
  getBulkInsertLabel,
  getBulkInsertTemplate,
  getBulkTemplateFileName,
  parseBulkInsertText,
  revalidateClassRow,
  revalidatePersonRow,
  type BulkClassRow,
  type BulkCommitResult,
  type BulkInsertKind,
  type BulkParsedData,
  type BulkPersonRow,
  type BulkRowStatus,
  type BulkTemplateFormat,
} from "../../../services/bulkInsertService";
import { subscribeLaboratories } from "../../../services/laboratoryService";
import type { ClassRecord, Laboratory } from "../../../types";

type BulkRow = BulkClassRow | BulkPersonRow;

const KIND_TABS: { key: BulkInsertKind; label: string }[] = [
  { key: "classes", label: "Kelas" },
  { key: "students", label: "Praktikan" },
  { key: "assistants", label: "Asprak" },
];

const FORMAT_TABS: BulkTemplateFormat[] = ["csv", "json"];

function classRowToPreview(row: BulkClassRow): PreviewRow {
  return {
    id: row.id,
    status: row.status,
    errors: row.errors,
    values: {
      mataKuliah: row.mataKuliah,
      kodeKelas: row.kodeKelas,
      ruang: row.ruang,
      gracePeriodMinutes: row.gracePeriodMinutes,
      fineAmount: row.fineAmount,
      assistantNims: row.assistantNims,
    },
  };
}

function personRowToPreview(row: BulkPersonRow): PreviewRow {
  return {
    id: row.id,
    status: row.status,
    errors: row.errors,
    values: { nim: row.nim, nama: row.nama },
  };
}

export default function BulkInsertScreen() {
  const { user } = useAuth();
  const keyboardHeight = useKeyboardHeight();

  const [kind, setKind] = useState<BulkInsertKind>("classes");
  const [format, setFormat] = useState<BulkTemplateFormat>("csv");
  const [rawText, setRawText] = useState("");
  const [parsed, setParsed] = useState<BulkParsedData | null>(null);
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [laboratories, setLaboratories] = useState<Laboratory[]>([]);
  const [selectedClassId, setSelectedClassId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [result, setResult] = useState<BulkCommitResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [templateBusy, setTemplateBusy] = useState<BulkTemplateFormat | null>(
    null,
  );

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [editError, setEditError] = useState<string | null>(null);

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

  const isClassKind = kind === "classes";
  const rows = useMemo<BulkRow[]>(() => parsed?.rows ?? [], [parsed]);
  const acceptedCount = rows.filter((row) => row.status === "accepted").length;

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

  const sampleLabName = useMemo(
    () => laboratories.find((lab) => lab.aktif)?.nama ?? laboratories[0]?.nama,
    [laboratories],
  );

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

  const columns = useMemo<PreviewColumn[]>(
    () =>
      isClassKind
        ? [
            { key: "mataKuliah", label: "Mata kuliah", width: 170 },
            { key: "kodeKelas", label: "Kode", width: 70 },
            { key: "ruang", label: "Laboratorium", width: 160 },
            { key: "gracePeriodMinutes", label: "Grace", width: 70 },
            { key: "fineAmount", label: "Denda", width: 90 },
            { key: "assistantNims", label: "NIM asisten", width: 200 },
          ]
        : [
            { key: "nim", label: "NIM", width: 150 },
            { key: "nama", label: "Nama", width: 220 },
          ],
    [isClassKind],
  );

  const previewRows = useMemo<PreviewRow[]>(
    () =>
      rows.map((row) =>
        isClassKind
          ? classRowToPreview(row as BulkClassRow)
          : personRowToPreview(row as BulkPersonRow),
      ),
    [rows, isClassKind],
  );

  function applyParsed(data: BulkParsedData) {
    setParsed(data);
    setResult(null);
    setError(null);
    setInfo(data.warnings.length > 0 ? data.warnings.join(" ") : null);
  }

  function resetParsed() {
    setParsed(null);
    setResult(null);
    setError(null);
    setInfo(null);
  }

  function handleKindChange(nextKind: BulkInsertKind) {
    setKind(nextKind);
    setRawText("");
    setSelectedClassId("");
    resetParsed();
  }

  function handleFormatChange(nextFormat: BulkTemplateFormat) {
    setFormat(nextFormat);
    setError(null);
  }

  async function saveTemplateToDevice(templateFormat: BulkTemplateFormat) {
    setTemplateBusy(templateFormat);
    setError(null);
    setInfo(null);

    try {
      const content = getBulkInsertTemplate(kind, templateFormat, {
        sampleLabName,
      });
      const fileName = getBulkTemplateFileName(kind, templateFormat);
      const mimeType =
        templateFormat === "csv" ? "text/csv" : "application/json";

      if (Platform.OS === "web" && typeof document !== "undefined") {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        setFormat(templateFormat);
        setInfo(`Template ${fileName} berhasil diunduh.`);
        return;
      }

      const targetDir = await Directory.pickDirectoryAsync();
      const targetFile = targetDir.createFile(fileName, mimeType);
      await targetFile.write(content);
      setFormat(templateFormat);
      setInfo(`Template ${fileName} berhasil disimpan ke perangkat.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/cancel|abort|dismiss/i.test(message)) {
        return;
      }
      setError(describeFirestoreError(err));
    } finally {
      setTemplateBusy(null);
    }
  }

  async function shareTemplateFile(templateFormat: BulkTemplateFormat) {
    setTemplateBusy(templateFormat);
    setError(null);
    setInfo(null);

    try {
      const content = getBulkInsertTemplate(kind, templateFormat, {
        sampleLabName,
      });
      const file = new File(
        Paths.cache,
        getBulkTemplateFileName(kind, templateFormat),
      );

      if (file.exists) file.delete();
      file.create();
      await file.write(content);

      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, {
          mimeType:
            templateFormat === "csv" ? "text/csv" : "application/json",
          dialogTitle: `Template ${getBulkInsertLabel(kind)}`,
        });
      } else {
        setFormat(templateFormat);
        setRawText(content);
        setInfo(
          "Berbagi file tidak tersedia. Template sudah dimuat ke kolom tempel.",
        );
      }
    } catch (err) {
      setError(describeFirestoreError(err));
    } finally {
      setTemplateBusy(null);
    }
  }

  function handleDownloadTemplate(templateFormat: BulkTemplateFormat) {
    if (Platform.OS === "web") {
      void saveTemplateToDevice(templateFormat);
      return;
    }

    Alert.alert(
      `Unduh Template ${templateFormat.toUpperCase()}`,
      "Pilih cara menyimpan file template:",
      [
        {
          text: "Simpan ke Perangkat",
          onPress: () => {
            void saveTemplateToDevice(templateFormat);
          },
        },
        {
          text: "Bagikan",
          onPress: () => {
            void shareTemplateFile(templateFormat);
          },
        },
        { text: "Batal", style: "cancel" },
      ],
    );
  }

  async function handlePickFile() {
    setPicking(true);
    setError(null);
    setInfo(null);

    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: [
          "text/csv",
          "text/comma-separated-values",
          "application/json",
          "text/plain",
        ],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (picked.canceled) return;

      const asset = picked.assets?.[0];
      if (!asset) return;

      const file = new File(asset.uri);
      const text = await file.text();
      const extension = asset.name.split(".").pop()?.toLowerCase();
      const nextFormat: BulkTemplateFormat =
        extension === "json" || asset.mimeType === "application/json"
          ? "json"
          : "csv";

      setFormat(nextFormat);
      setRawText(text);
      applyParsed(
        parseBulkInsertText(kind, nextFormat, text, { laboratories }),
      );
    } catch (err) {
      setError(describeFirestoreError(err));
    } finally {
      setPicking(false);
    }
  }

  function handleParseText() {
    try {
      applyParsed(parseBulkInsertText(kind, format, rawText, { laboratories }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal membaca data");
    }
  }

  function handleFillSample() {
    setFormat("csv");
    setRawText(getBulkInsertTemplate(kind, "csv", { sampleLabName }));
    setError(null);
    setInfo("Contoh CSV dimuat. Sesuaikan data lalu tekan Baca Data.");
  }

  function handleClear() {
    setRawText("");
    resetParsed();
  }

  function updateRowStatus(rowId: string, status: BulkRowStatus) {
    setParsed((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((row) =>
          row.id === rowId ? { ...row, status } : row,
        ),
      } as BulkParsedData;
    });
    setResult(null);
  }

  function handleAcceptAllValid() {
    setParsed((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((row) =>
          row.errors.length === 0 ? { ...row, status: "accepted" } : row,
        ),
      } as BulkParsedData;
    });
    setResult(null);
  }

  function handleDenyAll() {
    setParsed((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((row) => ({ ...row, status: "denied" })),
      } as BulkParsedData;
    });
    setResult(null);
  }

  function handleOpenEdit(rowId: string) {
    const row = rows.find((item) => item.id === rowId);
    if (!row) return;

    setEditingId(rowId);
    setEditError(null);

    if (isClassKind) {
      const classRow = row as BulkClassRow;
      let resolvedLabId = classRow.labId;
      if (!resolvedLabId && classRow.ruang.trim()) {
        const matched = laboratories.find(
          (lab) =>
            lab.nama.trim().toLowerCase() ===
            classRow.ruang.trim().toLowerCase(),
        );
        if (matched) resolvedLabId = matched.id;
      }
      setEditValues({
        mataKuliah: classRow.mataKuliah,
        kodeKelas: classRow.kodeKelas,
        ruang: classRow.ruang,
        labId: resolvedLabId,
        gracePeriodMinutes: classRow.gracePeriodMinutes,
        fineAmount: classRow.fineAmount,
        assistantNims: classRow.assistantNims,
      });
    } else {
      const personRow = row as BulkPersonRow;
      setEditValues({ nim: personRow.nim, nama: personRow.nama });
    }
  }

  function handleEditValue(key: string, value: string) {
    setEditError(null);
    setEditValues((prev) => ({ ...prev, [key]: value }));
  }

  function handleSaveEdit() {
    if (!editingId) return;

    const original = rows.find((row) => row.id === editingId);
    if (!original) return;

    let nextRow: BulkRow;

    if (isClassKind) {
      const classRow = original as BulkClassRow;
      const selectedLab = laboratories.find(
        (lab) => lab.id === (editValues.labId ?? ""),
      );
      if (!selectedLab) {
        setEditError("Laboratorium wajib dipilih");
        return;
      }
      nextRow = revalidateClassRow(
        {
          ...classRow,
          mataKuliah: editValues.mataKuliah ?? "",
          kodeKelas: editValues.kodeKelas ?? "",
          ruang: selectedLab.nama.trim(),
          labId: selectedLab.id,
          gracePeriodMinutes: editValues.gracePeriodMinutes ?? "",
          fineAmount: editValues.fineAmount ?? "",
          assistantNims: editValues.assistantNims ?? "",
        },
        laboratories,
      );
    } else {
      const personRow = original as BulkPersonRow;
      nextRow = revalidatePersonRow({
        ...personRow,
        nim: editValues.nim ?? "",
        nama: editValues.nama ?? "",
      });
    }

    if (nextRow.errors.length > 0) {
      setEditError(nextRow.errors.join("\n"));
      return;
    }

    setParsed((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((row) =>
          row.id === editingId ? nextRow : row,
        ),
      } as BulkParsedData;
    });

    setEditingId(null);
    setEditError(null);
    setResult(null);
  }

  async function handleCommit() {
    if (!user || !parsed) return;

    if (acceptedCount === 0) {
      setError("Setujui minimal satu baris sebelum menyimpan.");
      return;
    }

    if (!isClassKind && !selectedClassId) {
      setError("Pilih kelas tujuan terlebih dahulu.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setInfo(null);

    try {
      let outcome: BulkCommitResult;

      if (kind === "classes") {
        outcome = await commitBulkClasses(
          user.id,
          parsed.rows as BulkClassRow[],
          { laboratories },
        );
      } else if (kind === "students") {
        outcome = await commitBulkStudents(
          selectedClassId,
          parsed.rows as BulkPersonRow[],
        );
      } else {
        outcome = await commitBulkAssistants(
          selectedClassId,
          parsed.rows as BulkPersonRow[],
        );
      }

      setResult(outcome);

      if (outcome.created > 0) {
        setParsed(null);
        setRawText("");
      }
    } catch (err) {
      setError(describeFirestoreError(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SafeAreaView
      style={styles.safe}
      edges={["top", "left", "right", "bottom"]}
    >
      <StatusBar style="dark" />

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={[
            styles.content,
            {
              paddingBottom:
                28 + (Platform.OS === "android" ? keyboardHeight : 0),
            },
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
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
            <Text style={styles.title}>Bulk Insert</Text>
          </Pressable>
          <Text
            style={styles.subtitle}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            Impor data massal dari file CSV/JSON.
          </Text>
        </View>

        <View style={styles.segmentRow}>
          {KIND_TABS.map((tab) => {
            const active = kind === tab.key;
            return (
              <Pressable
                key={tab.key}
                style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                onPress={() => handleKindChange(tab.key)}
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

        <Text style={styles.sectionHint}>{getBulkInsertLabel(kind)}</Text>

        {!isClassKind && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Kelas tujuan</Text>
            <SelectDropdown
              value={selectedClassId}
              options={classOptions}
              onChange={setSelectedClassId}
              placeholder="Pilih kelas tujuan"
              emptyText="Belum ada kelas. Tambahkan kelas terlebih dahulu."
            />
          </View>
        )}

        {isClassKind && (
          <View style={styles.infoBox}>
            <AppIcon name="info" size={16} color={COLORS.primary} />
            <Text style={styles.infoText}>
              Kolom &quot;laboratorium&quot; pada CSV/JSON wajib diisi nama
              laboratorium yang sudah terdaftar di tab Lab. Jika belum cocok,
              ubah lewat tombol Edit pada baris pratinjau.
            </Text>
          </View>
        )}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Unduh template</Text>
          <View style={styles.templateRow}>
            {FORMAT_TABS.map((item) => (
              <Pressable
                key={item}
                style={({ pressed }) => [
                  styles.templateBtn,
                  pressed && styles.pressed,
                ]}
                onPress={() => handleDownloadTemplate(item)}
                disabled={templateBusy !== null}
              >
                {templateBusy === item ? (
                  <ActivityIndicator size="small" color={COLORS.primary} />
                ) : (
                  <AppIcon name="file-text" size={15} color={COLORS.primary} />
                )}
                <Text style={styles.templateBtnText}>
                  {item.toUpperCase()}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Sumber data</Text>

          <View style={styles.sourceRow}>
            <Pressable
              style={({ pressed }) => [
                styles.sourceBtn,
                pressed && styles.pressed,
              ]}
              onPress={handlePickFile}
              disabled={picking}
            >
              {picking ? (
                <ActivityIndicator size="small" color={COLORS.textOnPrimary} />
              ) : (
                <AppIcon name="copy" size={15} color={COLORS.textOnPrimary} />
              )}
              <Text style={styles.sourceBtnText}>Pilih file</Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.sourceBtnSecondary,
                pressed && styles.pressed,
              ]}
              onPress={handleFillSample}
            >
              <AppIcon name="sparkles" size={15} color={COLORS.primary} />
              <Text style={styles.sourceBtnSecondaryText}>Isi contoh</Text>
            </Pressable>
          </View>

          <View style={styles.formatRow}>
            {FORMAT_TABS.map((item) => {
              const active = format === item;
              return (
                <Pressable
                  key={item}
                  style={[
                    styles.formatBtn,
                    active && styles.formatBtnActive,
                  ]}
                  onPress={() => handleFormatChange(item)}
                >
                  <Text
                    style={[
                      styles.formatText,
                      active && styles.formatTextActive,
                    ]}
                  >
                    {item.toUpperCase()}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <TextInput
            style={styles.textArea}
            value={rawText}
            onChangeText={setRawText}
            placeholder={
              isClassKind
                ? format === "json"
                  ? `[{"mataKuliah":"Dasar Sistem","kodeKelas":"C1","laboratorium":"${sampleLabName || "Laboratorium Komputer B"}"}]`
                  : `mataKuliah,kodeKelas,laboratorium,labId,gracePeriodMinutes,fineAmount,assistantNims\nDasar Sistem,C1,${sampleLabName || "Laboratorium Komputer B"},,15,10000,`
                : format === "json"
                  ? '[{"nim":"24060124140001","nama":"Budi"}]'
                  : "nim,nama\n24060124140001,Budi"
            }
            placeholderTextColor={COLORS.textMuted}
            selectionColor={COLORS.primary}
            multiline
            numberOfLines={6}
            textAlignVertical="top"
          />

          <View style={styles.parseRow}>
            <Pressable
              style={({ pressed }) => [
                styles.parseBtn,
                pressed && styles.pressed,
              ]}
              onPress={handleParseText}
            >
              <AppIcon name="clipboard" size={15} color={COLORS.primary} />
              <Text style={styles.parseBtnText}>Baca data</Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.clearBtn,
                pressed && styles.pressed,
              ]}
              onPress={handleClear}
            >
              <Text style={styles.clearBtnText}>Bersihkan</Text>
            </Pressable>
          </View>
        </View>

        {error && (
          <View style={styles.errorBox}>
            <AppIcon name="alert" size={16} color={COLORS.dangerText} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {info && (
          <View style={styles.infoBox}>
            <AppIcon name="info" size={16} color={COLORS.primary} />
            <Text style={styles.infoText}>{info}</Text>
          </View>
        )}

        {result && (
          <View style={styles.resultBox}>
            <Text style={styles.resultTitle}>Hasil penyimpanan</Text>
            <View style={styles.resultStats}>
              <Text style={styles.resultStat}>
                Tersimpan: {result.created}
              </Text>
              <Text style={styles.resultStat}>
                Dilewati: {result.skipped}
              </Text>
              <Text style={styles.resultStat}>Gagal: {result.failed}</Text>
            </View>
            {result.errors.length > 0 && (
              <View style={styles.resultErrors}>
                {result.errors.slice(0, 6).map((item, index) => (
                  <Text
                    key={`${item.rowId}-${index}`}
                    style={styles.resultErrorText}
                  >
                    • {item.rowId}: {item.message}
                  </Text>
                ))}
              </View>
            )}
          </View>
        )}

        {parsed && (
          <View style={styles.section}>
            <View style={styles.previewHeader}>
              <Text style={styles.sectionTitle}>
                Pratinjau ({rows.length} baris)
              </Text>
              <View style={styles.previewActions}>
                <Pressable
                  style={({ pressed }) => [
                    styles.miniBtn,
                    pressed && styles.pressed,
                  ]}
                  onPress={handleAcceptAllValid}
                >
                  <Text style={styles.miniBtnText}>Setujui valid</Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [
                    styles.miniBtn,
                    styles.miniBtnDanger,
                    pressed && styles.pressed,
                  ]}
                  onPress={handleDenyAll}
                >
                  <Text style={styles.miniBtnDangerText}>Tolak semua</Text>
                </Pressable>
              </View>
            </View>

            <BulkInsertPreviewTable
              columns={columns}
              rows={previewRows}
              onSetStatus={updateRowStatus}
              onEdit={handleOpenEdit}
            />
          </View>
        )}

        <Pressable
          style={({ pressed }) => [
            styles.commitBtn,
            (acceptedCount === 0 || submitting || !parsed) &&
              styles.commitBtnDisabled,
            pressed && styles.pressed,
          ]}
          onPress={handleCommit}
          disabled={acceptedCount === 0 || submitting || !parsed}
        >
          {submitting ? (
            <ActivityIndicator size="small" color={COLORS.textOnPrimary} />
          ) : (
            <>
              <AppIcon name="check" size={16} color={COLORS.textOnPrimary} />
              <Text style={styles.commitBtnText}>
                Simpan {acceptedCount} baris terpilih
              </Text>
            </>
          )}
        </Pressable>
      </ScrollView>
      </KeyboardAvoidingView>

      <BottomSheetModal
        visible={editingId !== null}
        onClose={() => setEditingId(null)}
        maxHeight="90%"
        canDragBody={false}
      >
        <View style={styles.editCard}>
          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            contentContainerStyle={styles.editScrollContent}
          >
              <Text style={styles.editTitle}>Ubah Baris</Text>
              <Text style={styles.editSubtitle}>
                Lengkapi kolom kosong atau perbaiki data yang ditandai error.
              </Text>

              {editError && (
                <Text style={styles.errorText}>{editError}</Text>
              )}

              {isClassKind ? (
                <>
                  <Text style={styles.editLabel}>
                    Mata kuliah <Text style={styles.requiredMark}>*</Text>
                  </Text>
                  <TextInput
                    style={styles.editInput}
                    value={editValues.mataKuliah ?? ""}
                    onChangeText={(text) =>
                      handleEditValue("mataKuliah", text)
                    }
                    placeholder="Nama mata kuliah"
                    placeholderTextColor={COLORS.textMuted}
                    selectionColor={COLORS.primary}
                  />

                  <Text style={styles.editLabel}>
                    Kode kelas <Text style={styles.requiredMark}>*</Text>
                  </Text>
                  <ClassCodeDropdown
                    value={editValues.kodeKelas ?? ""}
                    onChange={(value) => handleEditValue("kodeKelas", value)}
                  />

                  <Text style={styles.editLabel}>
                    Laboratorium <Text style={styles.requiredMark}>*</Text>
                  </Text>
                  <SelectDropdown
                    value={editValues.labId ?? ""}
                    options={labOptions}
                    onChange={(value) => {
                      handleEditValue("labId", value);
                      const lab = laboratories.find(
                        (item) => item.id === value,
                      );
                      if (lab) handleEditValue("ruang", lab.nama);
                    }}
                    placeholder="Pilih laboratorium"
                    emptyText="Belum ada laboratorium. Tambahkan laboratorium terlebih dahulu."
                  />

                  <View style={styles.editRow}>
                    <View style={styles.editRowItem}>
                      <Text style={styles.editLabel}>Grace (menit)</Text>
                      <TextInput
                        style={styles.editInput}
                        value={editValues.gracePeriodMinutes ?? ""}
                        onChangeText={(text) =>
                          handleEditValue("gracePeriodMinutes", text)
                        }
                        keyboardType="numeric"
                        placeholder="15"
                        placeholderTextColor={COLORS.textMuted}
                        selectionColor={COLORS.primary}
                      />
                    </View>
                    <View style={styles.editRowItem}>
                      <Text style={styles.editLabel}>Denda (Rp)</Text>
                      <TextInput
                        style={styles.editInput}
                        value={editValues.fineAmount ?? ""}
                        onChangeText={(text) =>
                          handleEditValue("fineAmount", text)
                        }
                        keyboardType="numeric"
                        placeholder="10000"
                        placeholderTextColor={COLORS.textMuted}
                        selectionColor={COLORS.primary}
                      />
                    </View>
                  </View>

                  <Text style={styles.editLabel}>NIM asisten</Text>
                  <TextInput
                    style={styles.editInput}
                    value={editValues.assistantNims ?? ""}
                    onChangeText={(text) =>
                      handleEditValue("assistantNims", text)
                    }
                    placeholder="Pisahkan dengan ;"
                    placeholderTextColor={COLORS.textMuted}
                    selectionColor={COLORS.primary}
                  />
                </>
              ) : (
                <>
                  <Text style={styles.editLabel}>
                    NIM <Text style={styles.requiredMark}>*</Text>
                  </Text>
                  <TextInput
                    style={styles.editInput}
                    value={editValues.nim ?? ""}
                    onChangeText={(text) => handleEditValue("nim", text)}
                    keyboardType="numeric"
                    placeholder="14 digit NIM"
                    placeholderTextColor={COLORS.textMuted}
                    selectionColor={COLORS.primary}
                  />

                  <Text style={styles.editLabel}>Nama</Text>
                  <TextInput
                    style={styles.editInput}
                    value={editValues.nama ?? ""}
                    onChangeText={(text) => handleEditValue("nama", text)}
                    placeholder="Nama lengkap"
                    placeholderTextColor={COLORS.textMuted}
                    selectionColor={COLORS.primary}
                  />
                </>
              )}

              <View style={styles.editActions}>
                <Pressable
                  style={[styles.editBtn, styles.editCancelBtn]}
                  onPress={() => setEditingId(null)}
                >
                  <Text style={styles.editCancelText}>Batal</Text>
                </Pressable>
                <Pressable
                  style={[styles.editBtn, styles.editSaveBtn]}
                  onPress={handleSaveEdit}
                >
                  <Text style={styles.editSaveText}>Simpan Baris</Text>
                </Pressable>
              </View>
            </ScrollView>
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
  sectionHint: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 8,
    marginBottom: 14,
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
  templateRow: {
    flexDirection: "row",
    gap: 10,
  },
  templateBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    backgroundColor: COLORS.primarySoft,
    borderRadius: RADIUS.md,
    paddingVertical: 11,
  },
  templateBtnText: {
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.primary,
  },
  sourceRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 12,
  },
  sourceBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.md,
    paddingVertical: 11,
  },
  sourceBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
  sourceBtnSecondary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.md,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  sourceBtnSecondaryText: {
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.primary,
  },
  formatRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 10,
  },
  formatBtn: {
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 14,
    paddingVertical: 5,
    backgroundColor: COLORS.background,
  },
  formatBtnActive: {
    borderColor: COLORS.primary,
    backgroundColor: COLORS.primarySoft,
  },
  formatText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: COLORS.textSecondary,
  },
  formatTextActive: {
    color: COLORS.primary,
  },
  textArea: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.background,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 12.5,
    color: COLORS.textPrimary,
    minHeight: 120,
  },
  parseRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 10,
  },
  parseBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    backgroundColor: COLORS.primarySoft,
    borderRadius: RADIUS.md,
    paddingVertical: 10,
  },
  parseBtnText: {
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.primary,
  },
  clearBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.background,
  },
  clearBtnText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: COLORS.textSecondary,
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
  infoBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: COLORS.primarySoft,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    borderRadius: RADIUS.md,
    padding: 12,
    marginBottom: 12,
    gap: 8,
  },
  infoText: {
    fontSize: 12,
    color: COLORS.primary,
    flex: 1,
    lineHeight: 17,
  },
  resultBox: {
    backgroundColor: COLORS.card,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.successBorder,
    padding: 14,
    marginBottom: 12,
  },
  resultTitle: {
    fontSize: 13.5,
    fontWeight: "700",
    color: COLORS.textPrimary,
    marginBottom: 6,
  },
  resultStats: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  resultStat: {
    fontSize: 12.5,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  resultErrors: {
    marginTop: 8,
    gap: 3,
  },
  resultErrorText: {
    fontSize: 11.5,
    color: COLORS.dangerText,
    lineHeight: 16,
  },
  previewHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 10,
  },
  previewActions: {
    flexDirection: "row",
    gap: 6,
  },
  miniBtn: {
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  miniBtnText: {
    fontSize: 10.5,
    fontWeight: "700",
    color: COLORS.primary,
  },
  miniBtnDanger: {
    borderColor: COLORS.dangerBorder,
    backgroundColor: COLORS.dangerBg,
  },
  miniBtnDangerText: {
    fontSize: 10.5,
    fontWeight: "700",
    color: COLORS.dangerText,
  },
  commitBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.md,
    paddingVertical: 14,
    marginTop: 4,
  },
  commitBtnDisabled: {
    opacity: 0.45,
  },
  commitBtnText: {
    fontSize: 13.5,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
  pressed: {
    opacity: 0.85,
  },
  editCard: {
    flexShrink: 1,
    paddingHorizontal: 20,
  },
  editScrollContent: {
    paddingBottom: 20,
  },
  editTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  editSubtitle: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 3,
    marginBottom: 12,
    lineHeight: 17,
  },
  editLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.textPrimary,
    marginTop: 10,
    marginBottom: 5,
  },
  requiredMark: {
    color: COLORS.dangerText,
  },
  editInput: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.background,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    color: COLORS.textPrimary,
  },
  editRow: {
    flexDirection: "row",
    gap: 10,
  },
  editRowItem: {
    flex: 1,
  },
  editActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 18,
  },
  editBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: RADIUS.md,
    paddingVertical: 11,
  },
  editCancelBtn: {
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.background,
  },
  editCancelText: {
    fontSize: 13,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  editSaveBtn: {
    backgroundColor: COLORS.primary,
  },
  editSaveText: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
});
