/**
 * The Submit form's pieces in the Car Feed look (#483), from the prototype's `.field`, `.input select`, `.chip`,
 * `.seg2`/`.seg3`, `.grid2`/`.grid3` and `.check` (styles.css, desktop.css). Labels, fields, chips and segments are the
 * design system's own (Labelled, Field, Chip, Seg); this file only adds the select, the grid and the check box.
 */
import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import WheelPicker from "@/src/components/WheelPicker";
import { body, TYPE } from "../fonts";
import { radioKeys } from "./radioKeys";
import { NavIcon } from "../NavIcon";
import { C, CONTROL, radius, useDesk } from "../tokens";
import { Chip, Chips, FieldInfo, Labelled, Seg } from "../ui";

/** `.field`: a 14 sand label over its control. A Field inside is named by the label. */
export function Box({ label, children, style }: { label: string; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <Labelled label={label} style={style}>{children}</Labelled>;
}

type SelectProps<T extends string | number> = {
  leadingIcon?: React.ReactNode;
  controlRef?: (control: View | HTMLSelectElement | null) => void;
  value: T | null; options: T[]; onChange: (v: T) => void; title: string; placeholder?: string; disabled?: boolean; testID?: string;
  /** How a value reads, where that isn't the value itself. */
  formatter?: (v: T) => string;
};

/** The sand chevron the prototype draws on its selects. */
const CHEVRON = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%23C7B9A6' stroke-width='2' viewBox='0 0 24 24'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E") right 14px center no-repeat`;

/** `.input select`: a browser select on the web; a bottom-sheet wheel on the phone. 52 high (44 on desktop). */
export function Select<T extends string | number>({ value, options, onChange, title, placeholder = "", disabled, testID, leadingIcon, controlRef, formatter = String }: SelectProps<T>) {
  const desk = useDesk();
  const info = React.useContext(FieldInfo);
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState(false);
  if (Platform.OS === "web") {
    const select = React.createElement(
      "select",
      {
        value: value ?? "", disabled, "data-testid": testID, "aria-label": title, ref: controlRef,
        "aria-required": info?.label.endsWith(" *") || undefined,
        "aria-invalid": info?.error ? true : undefined, "aria-describedby": info?.noteId,
        onFocus: () => setFocus(true), onBlur: () => setFocus(false),
        onChange: (e: any) => { const o = options.find((x) => String(x) === e.target.value); if (o != null) onChange(o); },
        style: {
          height: leadingIcon ? (desk ? 52 : 44) : desk ? 44 : 52, borderRadius: leadingIcon ? 9 : desk ? 10 : radius.field, border: `1.5px solid ${focus ? C.white : info?.error ? C.red : leadingIcon ? C.fog : C.mist}`,
          background: `${CHEVRON}, ${C.ink}`, padding: leadingIcon ? "0 34px 0 43px" : "0 38px 0 14px", appearance: "none", WebkitAppearance: "none",
          color: C.white, fontFamily: body(400).fontFamily, fontSize: 16, width: "100%", minWidth: 0, outline: "none",
          colorScheme: "dark", cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.6 : 1,
        },
      },
      value == null ? <option value="">{placeholder}</option> : null,
      ...options.map((o) => <option key={String(o)} value={String(o)} style={{ background: C.ink }}>{formatter(o)}</option>),
    );
    if (!leadingIcon) return select;
    return <View style={{ justifyContent: "center" }}>{select}<View pointerEvents="none" style={{ position: "absolute", left: 14 }}>{leadingIcon}</View></View>;
  }
  const shown = value == null ? placeholder : formatter(value);
  return (
    <>
      <Pressable ref={controlRef} onPress={() => !disabled && setOpen(true)} testID={testID} accessibilityRole="button"
        accessibilityLabel={info?.label ?? title} accessibilityHint={info?.error} accessibilityValue={{ text: shown }}
        style={[s.select, { minHeight: desk ? 44 : 52, borderRadius: desk ? 10 : radius.field }, leadingIcon ? { minHeight: 44, borderColor: C.fog, borderRadius: 9 } : null, info?.error && { borderColor: C.red }]}>
        {leadingIcon}
        <Text numberOfLines={1} style={[TYPE.textMd, { flex: 1, color: value == null ? C.dusk : C.white }]}>{shown}</Text>
        {disabled ? null : <NavIcon name="down" size={16} color={C.sand} />}
      </Pressable>
      <WheelPicker visible={open} title={title} options={options} value={value} formatter={formatter} onSelect={onChange} onClose={() => setOpen(false)} />
    </>
  );
}

/** One `.chip` choice. (`fill`/`tall` are old props: Chips and Seg size themselves.) */
export function Pill({ label, on, onPress, testID }: { label: string; on: boolean; onPress: () => void; fill?: boolean; tall?: boolean; testID?: string }) {
  return <Chip label={label} on={on} onPress={onPress} testID={testID} />;
}

/** A row of wrapping chips (`.chips`), named for screen readers. */
export function PillRow({ label, children }: { label: string; children: React.ReactNode }) {
  return <View role="group" accessibilityLabel={label}><Chips>{children}</Chips></View>;
}

/** `.seg2` / `.seg3`: equal chips sharing one row (warranty, ratings, paint). */
export function Pills({ options, value, onChange, label, testID }: { options: string[]; value: string | null; onChange: (v: string) => void; label?: string; tall?: boolean; testID?: string }) {
  return (
    <View role="group" accessibilityLabel={label}>
      <Seg options={options.map((o) => ({ key: o, label: o }))} value={value} onChange={onChange} testID={testID} />
    </View>
  );
}

/** Equal, non-wrapping condition tiles. Labels may wrap inside their own tile on narrow screens. */
export function RatingBlocks({ options, value, onChange, label, testID }: {
  options: string[]; value: string | null; onChange: (v: string) => void; label: string; testID: string;
}) {
  return (
    <View role="radiogroup" accessibilityLabel={label} testID={`${testID}-row`}
      style={{ flexDirection: "row", flexWrap: "nowrap", gap: 6, width: "100%" }}>
      {options.map(option => {
        const selected = value === option;
        return <Pressable key={option} testID={`${testID}-${option}`} accessibilityRole="radio"
          aria-checked={selected} {...radioKeys(selected || (!options.includes(value ?? "") && option === options[0]))}
          accessibilityState={{ checked: selected, selected }} onPress={() => onChange(option)}
          style={({ pressed }) => ({
            flex: 1, minWidth: 0, minHeight: 48, borderRadius: CONTROL.radius, borderWidth: 1,
            borderColor: selected ? CONTROL.selected : CONTROL.edge, backgroundColor: selected ? CONTROL.selected : CONTROL.surface,
            justifyContent: "center", alignItems: "center", paddingHorizontal: 3, paddingVertical: 12,
            opacity: pressed ? 0.8 : 1,
          })}>
          {selected ? <View style={{ position: "absolute", top: 1, right: 3 }}><NavIcon name="check" size={11} color={CONTROL.selectedText} /></View> : null}
          <Text style={[body(600), { fontSize: 13, lineHeight: 17, textAlign: "center", color: selected ? CONTROL.selectedText : CONTROL.text }]}>
            {option}
          </Text>
        </Pressable>;
      })}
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

/** `.check`: an 18px box (mint when ticked) and its 14px label. */
export function Check({ on, onPress, label, testID }: { on: boolean; onPress: () => void; label: string; testID?: string }) {
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="checkbox" accessibilityState={{ checked: on }} aria-checked={on}
      accessibilityLabel={label} style={s.check}>
      <View style={[s.box, { backgroundColor: on ? CONTROL.selected : CONTROL.surface, borderColor: on ? CONTROL.selected : CONTROL.edge }]}>
        {on ? <NavIcon name="check" size={14} color={C.void} /> : null}
      </View>
      <Text style={[TYPE.textSm, { flex: 1, color: C.white }]}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  select: { borderWidth: 1.5, borderColor: C.mist, backgroundColor: C.ink, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 6 },
  check: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginTop: 16, alignSelf: "flex-start" },
  box: { width: 18, height: 18, borderRadius: 3, borderWidth: 1.5, alignItems: "center", justifyContent: "center", marginTop: 1 },
});
