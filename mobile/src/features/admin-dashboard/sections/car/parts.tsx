/** Small pieces the car page's tabs share, built from the admin look (features/admin-shell/ui) and its colours. */
import React from "react";
import { Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { fonts } from "@/src/theme";
import { Table, useAdminUi, toneColors, type Column, type Tone } from "@/src/features/admin-shell/ui";

export const NUMS = { fontFamily: fonts.number, fontVariant: ["tabular-nums" as const] };

/** One figure with its label, as a quiet tile. */
export function Fact({ label, value, note, small }: { label: string; value: React.ReactNode; note?: string | null; small?: boolean }) {
  const { c } = useAdminUi();
  return (
    <View style={{ flexGrow: 1, flexBasis: 140, minWidth: 130, backgroundColor: c.cardElev, borderRadius: 10, paddingVertical: 12, paddingHorizontal: 14 }}>
      <Text style={{ color: c.textSecondary, fontSize: 12 }}>{label}</Text>
      <Text style={[{ color: c.text, fontSize: small ? 16 : 20, fontWeight: "700", marginTop: 2 }, NUMS]}>{value}</Text>
      {note ? <Text style={{ color: c.textSecondary, fontSize: 12.5, marginTop: 2 }}>{note}</Text> : null}
    </View>
  );
}

export const Facts = ({ children }: { children: React.ReactNode }) => (
  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>{children}</View>
);

/** Label and value pairs, one to a line. */
export function Kv({ rows }: { rows: [string, React.ReactNode][] }) {
  const { c } = useAdminUi();
  return (
    <View style={{ gap: 8 }}>
      {rows.map(([label, value], i) => (
        <View key={`${i}-${label}`} style={{ flexDirection: "row", gap: 14, alignItems: "flex-start" }}>
          <Text style={{ color: c.textSecondary, fontSize: 14, width: 150 }}>{label}</Text>
          <View style={{ flex: 1, minWidth: 0 }}>
            {typeof value === "string" || typeof value === "number"
              ? <Text selectable style={{ color: c.text, fontSize: 14 }}>{value}</Text> : value}
          </View>
        </View>
      ))}
    </View>
  );
}

/** Cards side by side when there is room, stacked when there is not. */
export function Cols({ children }: { children: React.ReactNode }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
      {React.Children.toArray(children).map((child, i) => (
        <View key={i} style={{ flexGrow: 1, flexBasis: 360, minWidth: 0 }}>{child}</View>
      ))}
    </View>
  );
}

export function Callout({ tone, title, children }: { tone: "warn" | "info"; title: string; children?: string }) {
  const { c } = useAdminUi();
  const t = toneColors(c, tone);
  return (
    <View style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor: t.fg + "59", backgroundColor: t.bg }}>
      <Text style={{ color: c.text, fontSize: 13, fontWeight: "700" }}>{title}</Text>
      {children ? <Text style={{ color: c.text, fontSize: 13, marginTop: 1 }}>{children}</Text> : null}
    </View>
  );
}

export function Chip({ label }: { label: string }) {
  const { c } = useAdminUi();
  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: c.cardElev }}>
      <Text style={{ color: c.textSecondary, fontSize: 12 }}>{label}</Text>
    </View>
  );
}

export const Chips = ({ children }: { children: React.ReactNode }) => (
  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{children}</View>
);

export function Link({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) {
  const { c } = useAdminUi();
  return (
    <Pressable accessibilityRole="link" testID={testID} onPress={onPress}>
      <Text style={{ color: c.info, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

export const Muted = ({ children, style, testID }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) => {
  const { c } = useAdminUi();
  return <Text testID={testID} style={[{ color: c.textSecondary, fontSize: 13, lineHeight: 19 }, style as object]}>{children}</Text>;
};

export const Strong = ({ children }: { children: React.ReactNode }) => {
  const { c } = useAdminUi();
  return <Text style={{ color: c.text, fontSize: 14, fontWeight: "700" }}>{children}</Text>;
};

export const Plain = ({ children, right }: { children: React.ReactNode; right?: boolean }) => {
  const { c } = useAdminUi();
  return <Text style={[{ color: c.text, fontSize: 14 }, right ? { textAlign: "right" } : null, NUMS]}>{children}</Text>;
};

/** A read-only table in a flush card. */
export function Rows<R>({ columns, rows, rowKey }: { columns: Column<R>[]; rows: R[]; rowKey: (row: R) => string }) {
  return <Table columns={columns} rows={rows} rowKey={rowKey} sort={null} onSort={() => {}} />;
}

export type { Column, Tone };
