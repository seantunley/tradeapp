import React from "react";
import { Pressable, View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { toneColors, useAdminUi, type Tone } from "./ui";

type Filter<K extends string> = { key: K; label: string; tone: Tone; count: number };

/** Counts stay relative to the full list while the operator filters the table. */
export function CountFilters<K extends string>({ items, value, onChange }: {
  items: Filter<K>[];
  value: K;
  onChange: (key: K) => void;
}) {
  const { c, s } = useAdminUi();
  return (
    <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap", marginBottom: 20 }}>
      {items.map(item => {
        const selected = value === item.key;
        const ink = item.tone === "neutral" ? c.text : toneColors(c, item.tone).fg;
        return (
          <Pressable key={item.key} accessibilityRole="button" accessibilityState={{ selected }}
            accessibilityLabel={`${item.label}, ${item.count}`} onPress={() => onChange(item.key)}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [
              s.card, { flexBasis: 126, flexGrow: 1, gap: 6, padding: 16 },
              hovered && { backgroundColor: c.cardElev },
              selected && { backgroundColor: c.okBg, borderColor: c.ok },
            ]}>
            <Text style={{ color: selected ? c.ok : c.textSecondary, fontSize: 13, fontWeight: "600" }}>{item.label}</Text>
            <Text style={{ color: ink, fontSize: 25, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{item.count}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
