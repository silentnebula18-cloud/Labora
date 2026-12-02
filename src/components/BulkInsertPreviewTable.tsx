import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { COLORS, RADIUS } from "../constants/theme";
import type { BulkRowStatus } from "../services/bulkInsertService";
import AppIcon from "./AppIcon";

export interface PreviewColumn {
  key: string;
  label: string;
  width: number;
}

export interface PreviewRow {
  id: string;
  status: BulkRowStatus;
  errors: string[];
  values: Record<string, string>;
}

interface BulkInsertPreviewTableProps {
  columns: PreviewColumn[];
  rows: PreviewRow[];
  onSetStatus: (rowId: string, status: BulkRowStatus) => void;
  onEdit: (rowId: string) => void;
  emptyText?: string;
}

function statusLabel(status: BulkRowStatus): string {
  if (status === "accepted") return "Disetujui";
  if (status === "denied") return "Ditolak";
  return "Menunggu";
}

export default function BulkInsertPreviewTable({
  columns,
  rows,
  onSetStatus,
  onEdit,
  emptyText = "Belum ada baris untuk ditampilkan.",
}: BulkInsertPreviewTableProps) {
  const totalWidth = columns.reduce((total, column) => total + column.width, 0);

  if (rows.length === 0) {
    return (
      <View style={styles.emptyBox}>
        <AppIcon name="clipboard" size={22} color={COLORS.primary} />
        <Text style={styles.emptyText}>{emptyText}</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ width: totalWidth }}>
          <View style={styles.headerRow}>
            {columns.map((column) => (
              <View
                key={column.key}
                style={[styles.headerCell, { width: column.width }]}
              >
                <Text style={styles.headerText}>{column.label}</Text>
              </View>
            ))}
          </View>

          {rows.map((row) => {
            const hasErrors = row.errors.length > 0;
            const isAccepted = row.status === "accepted";
            const isDenied = row.status === "denied";

            return (
              <View
                key={row.id}
                style={[
                  styles.rowWrap,
                  hasErrors && styles.rowWrapError,
                  isAccepted && styles.rowWrapAccepted,
                  isDenied && styles.rowWrapDenied,
                ]}
              >
                <View style={styles.rowMain}>
                  {columns.map((column) => (
                    <View
                      key={column.key}
                      style={[styles.cell, { width: column.width }]}
                    >
                      <Text
                        style={styles.cellText}
                        numberOfLines={2}
                        ellipsizeMode="tail"
                      >
                        {row.values[column.key]?.trim() || "—"}
                      </Text>
                    </View>
                  ))}
                </View>

                <View style={styles.rowMeta}>
                  <View
                    style={[
                      styles.statusBadge,
                      isAccepted && styles.statusAccepted,
                      isDenied && styles.statusDenied,
                      hasErrors && styles.statusError,
                    ]}
                  >
                    <Text
                      style={[
                        styles.statusText,
                        isAccepted && styles.statusTextAccepted,
                        isDenied && styles.statusTextDenied,
                        hasErrors && styles.statusTextError,
                      ]}
                    >
                      {statusLabel(row.status)}
                    </Text>
                  </View>

                  {hasErrors && (
                    <View style={styles.errorList}>
                      {row.errors.map((message, index) => (
                        <Text
                          key={`${row.id}-error-${index}`}
                          style={styles.errorText}
                        >
                          • {message}
                        </Text>
                      ))}
                    </View>
                  )}
                </View>

                <View style={styles.actions}>
                  <Pressable
                    style={({ pressed }) => [
                      styles.actionBtn,
                      styles.acceptBtn,
                      (hasErrors || isAccepted) && styles.actionBtnDisabled,
                      pressed && !hasErrors && !isAccepted && styles.pressed,
                    ]}
                    onPress={() => onSetStatus(row.id, "accepted")}
                    disabled={hasErrors || isAccepted}
                  >
                    <AppIcon
                      name="check"
                      size={14}
                      color={COLORS.textOnPrimary}
                    />
                    <Text style={styles.acceptText}>Setujui</Text>
                  </Pressable>

                  <Pressable
                    style={({ pressed }) => [
                      styles.actionBtn,
                      styles.denyBtn,
                      pressed && styles.pressed,
                    ]}
                    onPress={() =>
                      onSetStatus(row.id, isDenied ? "pending" : "denied")
                    }
                  >
                    <AppIcon
                      name={isDenied ? "unlock" : "close"}
                      size={14}
                      color={COLORS.dangerText}
                    />
                    <Text style={styles.denyText}>
                      {isDenied ? "Batalkan" : "Tolak"}
                    </Text>
                  </Pressable>

                  <Pressable
                    style={({ pressed }) => [
                      styles.actionBtn,
                      styles.editBtn,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => onEdit(row.id)}
                  >
                    <AppIcon name="edit" size={14} color={COLORS.primary} />
                    <Text style={styles.editText}>Ubah</Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.lg,
    backgroundColor: COLORS.card,
    overflow: "hidden",
  },
  emptyBox: {
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 22,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.lg,
    backgroundColor: COLORS.surfaceSubtle,
  },
  emptyText: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
    textAlign: "center",
  },
  headerRow: {
    flexDirection: "row",
    backgroundColor: COLORS.surfaceSubtle,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerCell: {
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  headerText: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 0.2,
  },
  rowWrap: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
    paddingVertical: 12,
  },
  rowWrapError: {
    backgroundColor: COLORS.dangerBg,
  },
  rowWrapAccepted: {
    backgroundColor: COLORS.successBg,
  },
  rowWrapDenied: {
    backgroundColor: COLORS.surfaceSubtle,
  },
  rowMain: {
    flexDirection: "row",
  },
  cell: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  cellText: {
    fontSize: 12,
    color: COLORS.textPrimary,
  },
  rowMeta: {
    paddingHorizontal: 10,
    paddingTop: 6,
    gap: 6,
  },
  statusBadge: {
    alignSelf: "flex-start",
    borderRadius: RADIUS.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: COLORS.neutralBadgeBg,
  },
  statusAccepted: {
    backgroundColor: COLORS.successBorder,
  },
  statusDenied: {
    backgroundColor: COLORS.border,
  },
  statusError: {
    backgroundColor: COLORS.warningBg,
  },
  statusText: {
    fontSize: 10.5,
    fontWeight: "700",
    color: COLORS.neutralBadgeText,
  },
  statusTextAccepted: {
    color: COLORS.successText,
  },
  statusTextDenied: {
    color: COLORS.textSecondary,
  },
  statusTextError: {
    color: COLORS.warningText,
  },
  errorList: {
    gap: 1,
  },
  errorText: {
    fontSize: 11,
    color: COLORS.dangerText,
    lineHeight: 15,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 10,
    paddingTop: 10,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: RADIUS.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
  },
  actionBtnDisabled: {
    opacity: 0.45,
  },
  acceptBtn: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  acceptText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: COLORS.textOnPrimary,
  },
  denyBtn: {
    backgroundColor: COLORS.dangerBg,
    borderColor: COLORS.dangerBorder,
  },
  denyText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: COLORS.dangerText,
  },
  editBtn: {
    backgroundColor: COLORS.primarySoft,
    borderColor: COLORS.primaryBorder,
  },
  editText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: COLORS.primary,
  },
  pressed: {
    opacity: 0.82,
  },
});
