/** A filter select drawn as the prototype's `.input.sm` (`.gfilters select`): the browser's select on the web, named. */
import React from "react";
import { Platform, StyleSheet, View } from "react-native";

import { TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Select } from "../submit/controls";
import { C } from "../tokens";

export function SelectBox({ label, value, options, onChange, testID }: {
  /** The first option and the select's name ("All provinces"). */
  label: string; value: string | null; options: { value: string; label: string }[]; onChange: (v: string | null) => void; testID?: string;
}) {
  if (Platform.OS !== "web") {
    return <Select title={label} value={value} options={["", ...options.map((o) => o.value)]} placeholder={label}
      onChange={(v) => onChange(v || null)} testID={testID} />;
  }
  return (
    <View style={s.box}>
      {React.createElement(
        "select",
        {
          value: value ?? "", "aria-label": label, "data-testid": testID,
          onChange: (e: { target: { value: string } }) => onChange(e.target.value || null),
          style: {
            height: 36, borderRadius: 10, border: `1.5px solid ${C.mist}`, backgroundColor: C.ink, color: C.white, cursor: "pointer",
            fontFamily: TYPE.textSm.fontFamily, fontSize: 14, padding: "0 36px 0 14px", appearance: "none", WebkitAppearance: "none", colorScheme: "dark",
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
