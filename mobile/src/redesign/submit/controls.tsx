/**
 * The Submit form's pieces, measured from prototype #5a: labels 12/18.6 at 70% with 5 below, inputs and selects 36 high
 * with radius 8 on the surface fill, pills 13 medium in a 999 radius (34 high, 36 in the service step).
 */
import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import WheelPicker from "@/src/components/WheelPicker";
import { body } from "../fonts";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";

export function Box({ label, children, style }: { label: string; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  return (
    <View style={[{ gap: 5, minWidth: 0 }, style]}>
      <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.text70 }]}>{label}</Text>
      {children}
    </View>
  );
}

type SelectProps<T extends string | number> = {
  value: T | null; options: T[]; onChange: (v: T) => void; title: string; placeholder?: string; disabled?: boolean; testID?: string;
};

/** A browser select on the web (as drawn); a bottom-sheet wheel on the phone. */
export function Select<T extends string | number>({ value, options, onChange, title, placeholder = "Select", disabled, testID }: SelectProps<T>) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  if (Platform.OS === "web") {
    return React.createElement(
      "select",
      {
        value: value ?? "", disabled, "data-testid": testID, "aria-label": title,
        onChange: (e: any) => { const o = options.find((x) => String(x) === e.target.value); if (o != null) onChange(o); },
        style: {
          height: 36, borderRadius: 8, border: `1px solid ${t.divider}`, backgroundColor: t.surface, padding: "6px 10px",
          color: value == null ? t.muted : t.text, fontFamily: body(400).fontFamily, fontSize: 14, width: "100%",
          minWidth: 0, outline: "none", colorScheme: t.mode, opacity: disabled ? 0.7 : 1,
        },
      },
      value == null ? <option value="">{placeholder}</option> : null,
      ...options.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>),
    );
  }
  return (
    <>
      <Pressable onPress={() => !disabled && setOpen(true)} testID={testID} accessibilityRole="button" accessibilityLabel={title}
        style={[s.select, { backgroundColor: t.surface, borderColor: t.divider }]}>
        <Text numberOfLines={1} style={[body(400), { flex: 1, fontSize: 14, color: value == null ? t.muted : t.text }]}>{value ?? placeholder}</Text>
        {disabled ? null : <NavIcon name="down" size={14} color={t.text} />}
      </Pressable>
      <WheelPicker visible={open} title={title} options={options} value={value} onSelect={onChange} onClose={() => setOpen(false)} />
    </>
  );
}

/** One choice pill; `fill` stretches it to share the row. */
export function Pill({ label, on, onPress, fill, tall, testID }: { label: string; on: boolean; onPress: () => void; fill?: boolean; tall?: boolean; testID?: string }) {
  const t = useTokens();
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="button" accessibilityState={{ selected: on }}
      style={[s.pill, { paddingVertical: tall ? 9 : 8, paddingHorizontal: fill ? 8 : tall ? 14 : 12, borderColor: on ? t.text : t.divider,
        backgroundColor: on ? t.text : "transparent" }, fill && { flex: 1, flexBasis: 0 }]}>
      <Text numberOfLines={1} style={[body(500), { fontSize: 13, lineHeight: 16, color: on ? t.bg : t.text }]}>{label}</Text>
    </Pressable>
  );
}

/** Pills sharing one row (warranty, ratings, paint). */
export function Pills({ options, value, onChange, tall, testID }: { options: string[]; value: string | null; onChange: (v: string) => void; tall?: boolean; testID?: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 6 }}>
      {options.map((o) => <Pill key={o} label={o} on={value === o} onPress={() => onChange(o)} fill tall={tall} testID={testID && `${testID}-${o}`} />)}
    </View>
  );
}

/** Equal columns, as the prototype's `repeat(n, minmax(0, 1fr))` grids: cells carry no padding so the split is exact. */
export function Grid({ cols, gap = 14, colGap = gap, children }: { cols: number; gap?: number; colGap?: number; children: React.ReactNode }) {
  const items = React.Children.toArray(children).filter(Boolean);
  const rows: React.ReactNode[][] = [];
  for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols));
  return (
    <View style={{ gap }}>
      {rows.map((row, r) => (
        <View key={r} style={{ flexDirection: "row", gap: colGap }}>
          {Array.from({ length: cols }, (_, c) => <View key={c} style={{ flex: 1, flexBasis: 0, minWidth: 0 }}>{row[c] ?? null}</View>)}
        </View>
      ))}
    </View>
  );
}

/** The prototype's 20px square check box with its label. */
export function Check({ on, onPress, label, testID }: { on: boolean; onPress: () => void; label: string; testID?: string }) {
  const t = useTokens();
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={s.check}>
      <View style={[s.box, { borderColor: t.text, backgroundColor: on ? t.accent : "transparent" }]}>
        {on ? <NavIcon name="check" size={14} color={t.onAccent} /> : null}
      </View>
      <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  select: { height: 36, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 6 },
  pill: { borderWidth: 1, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  check: { flexDirection: "row", alignItems: "center", gap: 10 },
  box: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
});
