/**
 * Phone disc scan 5b (docs/design/README.md): the 250px circular cut-out with a lime ring, and the "Disc decoded"
 * sheet (title, registration, disc expiry, VIN) that waits for Continue / Re-scan instead of leaving on its own.
 */
import React from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import { useThemeColors } from "@/src/theme";
import { PrimaryButton, SecondaryButton, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";

export function DiscRing() {
  const c = useThemeColors();
  // The cut-out is a ring whose very wide translucent border darkens the camera around the circle; it ignores touches
  // so the close and upload buttons under its overflow still work.
  return (
    <View pointerEvents="none" style={styles.mask} testID="scan-disc-ring">
      <View style={[styles.ring, { borderColor: c.lime }]} />
    </View>
  );
}

export function DecodedSheet({ info, continueLabel, onContinue, onRescan }: {
  info: Record<string, any> | null; continueLabel: string; onContinue: () => void; onRescan: () => void;
}) {
  const s = useTradeStyles();
  const c = useThemeColors();
  if (!info) return null;
  const rows: [string, string | undefined][] = [
    ["Registration", info.licenseNumber || info.licenceNo],
    ["Disc expiry", info.expiryDate],
    ["VIN", info.vin],
  ];
  const title = [info.make, info.model || info.description].filter(Boolean).join(" ") || "Licence disc";
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onRescan}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: c.bg, borderColor: c.border }]} testID="scan-decoded-sheet">
          <Text style={s.eyebrow}>Disc decoded</Text>
          <Text style={s.h2}>{title}</Text>
          {rows.map(([label, value]) => (
            <View key={label} style={styles.row}>
              <Text style={s.muted}>{label}</Text>
              <Text style={{ color: c.text, fontWeight: "600" }}>{value || "—"}</Text>
            </View>
          ))}
          <PrimaryButton label={continueLabel} onPress={onContinue} testID="scan-decoded-continue" style={{ marginTop: 12 }} />
          <SecondaryButton label="Re-scan" onPress={onRescan} testID="scan-decoded-rescan" />
        </View>
      </View>
    </Modal>
  );
}

const DIM = 600; // reaches past a phone screen's edges from the centre

const styles = StyleSheet.create({
  mask: { width: 250 + 2 * DIM, height: 250 + 2 * DIM, borderRadius: 125 + DIM, borderWidth: DIM, borderColor: "rgba(0,0,0,0.55)", margin: -DIM },
  ring: { width: 250, height: 250, borderRadius: 125, borderWidth: 4 },
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: { padding: 20, gap: 8, borderTopLeftRadius: 16, borderTopRightRadius: 16, borderWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", justifyContent: "space-between", minHeight: 28, alignItems: "center" },
});
