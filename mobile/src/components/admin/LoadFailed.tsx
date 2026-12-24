import { Text, View } from "react-native";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { radius, spacing } from "@/src/theme";
import { useThemeColors } from "@/src/theme/ThemeContext";

/**
 * A read that failed on an admin's phone or narrow window: said as a failure with a way to try again, never as an
 * empty list or a zero (#1499). `stale` is for a refresh that failed while the last good answer is still on screen.
 */
export function LoadFailed({ what, onRetry, stale, testID }: { what: string; onRetry: () => void; stale?: boolean; testID: string }) {
  const colors = useThemeColors();
  return (
    <View testID={testID} accessibilityRole="alert" style={{ padding: spacing.md, marginBottom: stale ? spacing.sm : 0, gap: spacing.sm,
      borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
      <Text style={{ color: colors.text, fontSize: 14, lineHeight: 20 }}>
        {stale ? `Couldn't refresh ${what}. This is what was loaded last.` : `Couldn't load ${what}.`}
      </Text>
      <TouchableOpacity testID={`${testID}-retry`} accessibilityRole="button" onPress={onRetry} style={{ alignSelf: "flex-start", paddingVertical: 6 }}>
        <Text style={{ color: colors.primary, fontSize: 14, fontWeight: "800" }}>Try again</Text>
      </TouchableOpacity>
    </View>
  );
}
