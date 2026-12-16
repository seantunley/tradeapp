/**
 * FlatfileUploader — admin cockpit button + native picker that ships
 * a fresh TransUnion / Kredo flat-file (.csv or .xlsx) to
 * `POST /api/admin/vehicle-specs/upload-flatfile`. That only previews it
 * (the catalogue is unchanged): what would change and any warnings. The
 * catalogue is replaced by "Replace the catalogue", which confirms that
 * preview (`/upload-flatfile/confirm`); with warnings, only after the
 * admin ticks "I understand".
 *
 * Web-first (that's where the admin cockpit lives). On mobile we fall
 * back to `expo-document-picker` so an admin on the go can still
 * refresh the flat-file if needed.
 */
import React, { useCallback, useRef, useState } from "react";
import { Alert, Platform, StyleSheet, Text, View } from "react-native";
import { radius } from "@/src/theme";
import { toast } from "@/src/components/feedback/toast";
import { Ionicons } from "@expo/vector-icons";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { apiFetch } from "@/src/api";

const BACKEND = process.env.EXPO_PUBLIC_BACKEND_URL || "";

export type Preview = {
  filename: string;
  summary: string;
  warnings: string[];
  notes?: string[]; // to know, with nothing to acknowledge
  token: string;
};

type Confirmed = { summary: string; filename: string; file_saved?: boolean };

// The uploader's own button, so it no longer borrows the retired cockpit styles (#1126).
const styles = StyleSheet.create({
  mtdRefreshBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  mtdRefreshText: { fontSize: 11, fontWeight: "700", letterSpacing: 0.4 },
});

export default function FlatfileUploader({
  onDone,
  colors,
}: {
  onDone?: () => void;
  colors: any;
}) {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [understood, setUnderstood] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canReplace = !!preview && !busy && (preview.warnings.length === 0 || understood);

  const confirm = useCallback(async () => {
    if (!preview || !canReplace) return;
    setBusy(true);
    try {
      const res = (await apiFetch("/api/admin/vehicle-specs/upload-flatfile/confirm", {
        method: "POST",
        body: JSON.stringify({ token: preview.token, acknowledged: understood }),
      })) as Confirmed;
      toast.success(
        "Catalogue replaced",
        res.file_saved === false
          ? `${res.summary}. The copy of the file kept on the server could not be saved; the catalogue itself is updated.`
          : res.summary,
      );
      setPreview(null);
      if (onDone) onDone();
    } catch (e: any) {
      toast.error("The catalogue was not replaced", e, "Something went wrong. Nothing was changed; try again.");
    } finally {
      setBusy(false);
    }
  }, [preview, canReplace, understood, onDone]);

  const uploadBlob = useCallback(
    async (fileBlob: Blob, filename: string) => {
      setBusy(true);
      setPreview(null);
      setUnderstood(false);
      try {
        const form = new FormData();
        // React Native's fetch understands a Blob-with-name on web
        // and a `{ uri, name, type }` object on native; the wrapper
        // in `apiFetch` forwards `body` untouched, so we build both
        // depending on platform.
        // @ts-ignore — FormData.append second arg accepts Blob in DOM
        form.append("file", fileBlob, filename);
        const res = (await apiFetch(
          "/api/admin/vehicle-specs/upload-flatfile",
          {
            method: "POST",
            body: form as any,
            // Let the browser/native runtime set the multipart boundary.
            headers: { Accept: "application/json" },
          },
        )) as Preview;
        setPreview(res);
      } catch (e: any) {
        toast.error("Upload failed", e, "Something went wrong — check the file is the correct flat-file (.csv or .xlsx).");
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const handlePress = useCallback(async () => {
    if (busy) return;
    if (Platform.OS === "web") {
      // Trigger the hidden input; onChange handles the actual upload.
      fileInputRef.current?.click();
      return;
    }
    // Native fallback via expo-document-picker
    try {
      const DocumentPicker = await import("expo-document-picker");
      const picked = await DocumentPicker.getDocumentAsync({
        type: [
          "text/csv",
          "text/comma-separated-values",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "application/vnd.ms-excel.sheet.macroEnabled.12",
        ],
        multiple: false,
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const asset = picked.assets[0];
      // Convert file uri → Blob for FormData upload.
      const resp = await fetch(asset.uri);
      const blob = await resp.blob();
      await uploadBlob(blob, asset.name || "flatfile.xlsx");
    } catch (e: any) {
      toast.error("Couldn't open the file picker", e, "This device couldn't open a file picker.");
    }
  }, [busy, uploadBlob]);

  const handleWebChange = useCallback(
    async (ev: any) => {
      const file: File | undefined = ev?.target?.files?.[0];
      if (!file) return;
      await uploadBlob(file, file.name);
      // Reset so the same file can be re-picked if needed.
      if (fileInputRef.current) fileInputRef.current.value = "";
    },
    [uploadBlob],
  );

  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <TouchableOpacity
          testID="cockpit-upload-flatfile"
          style={[
            styles.mtdRefreshBtn,
            {
              backgroundColor: colors.primary,
              borderColor: colors.primary,
            },
            busy && { opacity: 0.6 },
          ]}
          onPress={handlePress}
          disabled={busy}
          accessibilityLabel="Upload TransUnion flat-file"
        >
          <Ionicons
            name={busy ? "hourglass-outline" : "cloud-upload-outline"}
            size={14}
            color={colors.onPrimary}
          />
          <Text style={[styles.mtdRefreshText, { color: colors.onPrimary }]}>
            {busy && !preview ? "Uploading…" : "Upload flat-file (.csv or .xlsx)"}
          </Text>
        </TouchableOpacity>
        {Platform.OS === "web" ? (
          // Hidden native <input type="file"> — RN Web doesn't ship a
          // proper file picker so we roll our own. Only present on web
          // renders (React Native ignores the JSX in native builds).
          // @ts-ignore — DOM element rendered via RN Web
          <input
            ref={fileInputRef as any}
            data-testid="flatfile-input"
            type="file"
            accept=".csv,text/csv,.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={handleWebChange}
            style={{ display: "none" }}
          />
        ) : null}
      </View>
      {preview ? (
        <View testID="flatfile-preview" style={{ gap: 8 }}>
          <Text style={{ color: colors.textSecondary }}>
            {preview.filename}: nothing has changed yet. Replacing the catalogue would load:
          </Text>
          <Text testID="flatfile-preview-summary" style={{ color: colors.text, fontWeight: "600" }}>
            {preview.summary}
          </Text>
          {preview.notes?.map((n) => (
            <Text key={n} testID="flatfile-preview-note" style={{ color: colors.textSecondary }}>{n}</Text>
          ))}
          {preview.warnings.map((w) => (
            <View key={w} style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
              <Ionicons name="warning-outline" size={14} color={colors.warning} style={{ marginTop: 2 }} />
              <Text testID="flatfile-preview-warning" style={{ color: colors.text, flexShrink: 1 }}>{w}</Text>
            </View>
          ))}
          {preview.warnings.length ? (
            <TouchableOpacity
              testID="flatfile-understand"
              accessibilityRole="checkbox"
              accessibilityState={{ checked: understood }}
              onPress={() => setUnderstood((u) => !u)}
              style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
            >
              <Ionicons name={understood ? "checkbox" : "square-outline"} size={18} color={colors.text} />
              <Text style={{ color: colors.text }}>I understand</Text>
            </TouchableOpacity>
          ) : null}
          <View style={{ flexDirection: "row", gap: 8 }}>
            <TouchableOpacity
              testID="flatfile-replace"
              accessibilityState={{ disabled: !canReplace }}
              disabled={!canReplace}
              onPress={confirm}
              style={[styles.mtdRefreshBtn, { backgroundColor: colors.primary, borderColor: colors.primary },
                !canReplace && { opacity: 0.5 }]}
            >
              <Text style={[styles.mtdRefreshText, { color: colors.onPrimary }]}>
                {busy ? "Replacing…" : "Replace the catalogue"}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="flatfile-cancel"
              disabled={busy}
              onPress={() => { setPreview(null); setUnderstood(false); }}
              style={[styles.mtdRefreshBtn, { borderColor: colors.border, backgroundColor: colors.bg }]}
            >
              <Text style={[styles.mtdRefreshText, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export { BACKEND };
