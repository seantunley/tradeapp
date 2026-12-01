import { useMemo } from "react";
import { View, Text } from "react-native";
import { fonts } from "@/src/theme";
import { useCockpitColors } from "@/src/theme/cockpit";
import { makeStyles } from "@/src/features/admin-dashboard/styles";

export function HeroPill({ label, value }: { label: string; value?: number }) {
  const colors = useCockpitColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={styles.heroPill}>
      <Text style={styles.heroPillLabel}>{label}</Text>
      <Text style={styles.heroPillValue}>{value ? `${value}/10` : "—"}</Text>
    </View>
  );
}

export function DetailRow({
  label,
  value,
  color,
  last,
  mono,
}: {
  label: string;
  /** Empty, null or "—" shows as "Not provided" so a blank never looks like a loading glitch. */
  value: string | null | undefined;
  color?: string;
  last?: boolean;
  mono?: boolean;
}) {
  const themeColors = useCockpitColors();
  const styles = useMemo(() => makeStyles(themeColors), [themeColors]);
  const missing = value == null || String(value).trim() === "" || value === "—" || value === "undefined" || value === "null";
  return (
    <View style={[styles.detailRow, last && { borderBottomWidth: 0 }]}>
      <Text style={styles.detailRowLabel}>{label}</Text>
      {missing ? (
        <Text style={[styles.detailRowValue, { color: themeColors.textDisabled, fontWeight: "400" }]}>Not provided</Text>
      ) : (
        <Text
          style={[styles.detailRowValue, mono && { fontFamily: fonts.mono, letterSpacing: 0.5 }, color ? { color } : null]}
          numberOfLines={2}
        >
          {value}
        </Text>
      )}
    </View>
  );
}
