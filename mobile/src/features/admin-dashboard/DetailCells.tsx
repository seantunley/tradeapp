import { useMemo } from "react";
import { View, Text } from "react-native";
import { fonts } from "@/src/theme";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { makeStyles } from "@/src/features/admin-dashboard/styles";

export function HeroPill({ label, value }: { label: string; value?: number }) {
  const colors = useThemeColors();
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
  value: string;
  color?: string;
  last?: boolean;
  mono?: boolean;
}) {
  const themeColors = useThemeColors();
  const styles = useMemo(() => makeStyles(themeColors), [themeColors]);
  return (
    <View style={[styles.detailRow, last && { borderBottomWidth: 0 }]}>
      <Text style={styles.detailRowLabel}>{label}:</Text>
      <Text
        style={[
          styles.detailRowValue,
          mono && { fontFamily: fonts.mono, letterSpacing: 0.5 },
          color ? { color } : null,
        ]}
        numberOfLines={2}
      >
        {value}
      </Text>
    </View>
  );
}
