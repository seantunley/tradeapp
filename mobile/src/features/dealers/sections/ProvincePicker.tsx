import { Pressable, Text, View } from "react-native";
import { useAdminUi } from "@/src/features/admin-shell/ui";
import { PROVINCES } from "@/src/features/dealers/addressLines";

/** The dealership's province: dealers see it on its cars and covers (#211). Choosing the picked one again clears it. */
export function ProvincePicker({ value, onChange, testID }: { value?: string | null; onChange: (province: string) => void; testID: string }) {
  const { c } = useAdminUi();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "600" }}>Province</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }} accessibilityRole="radiogroup">
        {PROVINCES.map((p) => {
          const on = value === p;
          return (
            <Pressable key={p} testID={`${testID}-${p}`} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => onChange(on ? "" : p)}
              style={{ paddingVertical: 6, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: on ? c.primary : c.border,
                backgroundColor: on ? c.primary : c.cardElev }}>
              <Text style={{ fontSize: 13, fontWeight: "600", color: on ? c.onPrimary : c.text }}>{p}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
