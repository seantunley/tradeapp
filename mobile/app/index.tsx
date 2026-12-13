import { useMemo } from "react";
import { View, StyleSheet } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";

import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";

export default function Index() {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={styles.container} testID="splash-screen">
      <TradeAppLoading size="large" color={colors.primary} />
    </View>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: "center",
    justifyContent: "center",
  },
});
