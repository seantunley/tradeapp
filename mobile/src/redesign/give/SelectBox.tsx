/** A filter select drawn as the prototype's `.input.sm` (`.gfilters select`): the browser's select on the web, named. */
import React from "react";
import { Platform, StyleSheet, View } from "react-native";

import { TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Select } from "../submit/controls";
import { C } from "../tokens";

export function SelectBox({ label, name = label, value, options, onChange, testID, style }: {
  /** The first option and, without a `name`, the select's name ("All provinces"). */
  label: string; name?: string; style?: React.CSSProperties; value: string | null; options: { value: string; label: string }[]; onChange: (v: string | null) => void; testID?: string;
}) {
  if (Platform.OS !== "web") {
    return <Select title={name} value={value} options={["", ...options.map((o) => o.value)]} placeholder={label}
      formatter={(v) => options.find((o) => o.value === v)?.label ?? label} onChange={(v) => onChange(v || null)} testID={testID} />;
  }
  return (
    <View style={s.box}>
      {React.createElement(
        "select",
        {
          value: value ?? "", "aria-label": name, "data-testid": testID,
          onChange: (e: { target: { value: string } }) => onChange(e.target.value || null),
          style: {
            height: 32, borderRadius: 7, border: `1px solid ${C.fog}`, backgroundColor: C.ink, color: C.white, cursor: "pointer",
            fontFamily: TYPE.textSm.fontFamily, fontSize: 13, padding: "0 34px 0 12px", appearance: "none", WebkitAppearance: "none", colorScheme: "dark", ...style,
          },
        },
        <option value="">{label}</option>,
        ...options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>),
      )}
      <View style={s.chev}><NavIcon name="down" size={16} color={C.white} /></View>
    </View>
  );
}

const s = StyleSheet.create({
  box: { justifyContent: "center" },
  chev: { position: "absolute", right: 12, pointerEvents: "none" },
});
