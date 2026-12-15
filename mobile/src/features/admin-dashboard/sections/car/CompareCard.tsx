import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Button, Card, useAdminUi } from "@/src/features/admin-shell/ui";
import { dayMonthYear } from "@/src/redesign/format";
import { Muted } from "./parts";
import { compareRows, type Car } from "./model";

/**
 * Earlier valuations of the same VIN, on the car page itself (#1126): this car against one earlier one, rows that
 * differ highlighted. Closing it only hides it; the car stays open.
 */
export function CompareCard({ car, matches, onClose }: { car: Car; matches: Car[]; onClose: () => void }) {
  const { c } = useAdminUi();
  const [pickedId, setPickedId] = useState<string | null>(matches[0]?.id ?? null);
  const other = matches.find((m) => m.id === pickedId) ?? matches[0];
  if (!other) return null;
  const rows = compareRows(car, other);
  const label = (m: Car) => `${m.reference ?? m.id} · ${dayMonthYear(m.created_at)}`;
  return (
    <Card title="Earlier valuations of this VIN" testID="admin-compare-card" actions={<Button size="small" label="Close" testID="vin-compare-close" onPress={onClose} />}>
      <View style={{ gap: 14 }}>
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Text style={{ color: c.info, fontSize: 12, fontWeight: "600" }}>This car · {car.reference}</Text>
          <Muted>compared with</Muted>
          {matches.map((m) => {
            const on = m.id === other.id;
            return (
              <Pressable key={m.id} accessibilityRole="button" accessibilityState={{ selected: on }} testID={`vin-compare-pick-${m.reference}`}
                onPress={() => setPickedId(m.id)}
                style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, backgroundColor: c.cardElev, borderWidth: on ? 1 : 0, borderColor: c.text }}>
                <Text style={{ color: on ? c.text : c.textSecondary, fontSize: 12, fontWeight: "600" }}>{label(m)}</Text>
              </Pressable>
            );
          })}
        </View>
        <View>
          <View style={{ flexDirection: "row", paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: c.border }}>
            <View style={{ width: 200 }} />
            <Text style={{ flex: 1, color: c.textSecondary, fontSize: 12.5, fontWeight: "600" }}>{car.reference} (this car)</Text>
            <Text style={{ flex: 1, color: c.textSecondary, fontSize: 12.5, fontWeight: "600" }}>{other.reference}</Text>
          </View>
          {rows.map((r) => (
            <View key={r.label} testID={r.differs ? "admin-compare-diff" : undefined}
              style={{ flexDirection: "row", paddingVertical: 10, paddingHorizontal: 0, backgroundColor: r.differs ? c.warnBg : undefined }}>
              <Text style={{ width: 200, color: c.textSecondary, fontSize: 14 }}>{r.label}</Text>
              <Text style={{ flex: 1, color: c.text, fontSize: 14 }}>{r.a}</Text>
              <Text style={{ flex: 1, color: c.text, fontSize: 14 }}>{r.b}</Text>
            </View>
          ))}
        </View>
        <Muted>Highlighted rows differ. Opens on the car page; closing it keeps the car open.</Muted>
      </View>
    </Card>
  );
}
