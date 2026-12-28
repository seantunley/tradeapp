/** Recon by section, each with its total (#1589): "Bodywork R 32 025". A section opens slowly to its lines. */
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { isDetail } from "@/src/features/submit/options";
import { body } from "./fonts";
import { reconRand } from "./format";
import { NavIcon } from "./NavIcon";
import { Reveal } from "./Reveal";
import { C } from "./tokens";
import { ds } from "./vehicle/desktopStyles";

type Item = { category?: string | null; label?: string | null; area?: string | null; description?: string | null; body_panel?: string | null; amount_zar?: unknown };
type Section = { name: string; total: number; lines: { name: string; amount: number }[] };

/** The lines by section, in the order they were recorded. A panel's "Panel · Bonnet" is "Bonnet" under its section. */
export function reconSections(items: Item[]): Section[] {
  const sections = new Map<string, Section>();
  for (const r of items) {
    const kind = r?.category || r?.label || "Reconditioning";
    const name = kind === "Valet" || isDetail(r?.body_panel) ? "Detailing" : kind;
    const part = r?.area || (r?.label !== kind && r?.label) || r?.description || "";
    const amount = Number(r?.amount_zar) || 0;
    const section = sections.get(name) ?? { name, total: 0, lines: [] };
    section.total += amount;
    section.lines.push({ name: (r?.body_panel ? part.replace(/^[^·]* · /, "") : part) || (kind === name ? "" : kind), amount });
    sections.set(name, section);
  }
  return [...sections.values()];
}

/** `compact`: the desktop car pages' row sizes. A section with nothing to add (one line, no part named) doesn't open. */
export function ReconSection({ section, compact }: { section: Section; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const { name, total, lines } = section;
  const opens = lines.length > 1 || !!lines[0].name;
  const text = compact ? null : s.large;
  return <View>
    <Pressable onPress={() => setOpen(!open)} disabled={!opens} accessibilityRole={opens ? "button" : undefined}
      accessibilityState={opens ? { expanded: open } : undefined} accessibilityLabel={`${name}, ${reconRand(total)}`} testID={`recon-section-${name}`}
      style={[ds.row, !compact && s.tall]}>
      <Text style={[ds.rowLabel, ds.rowName, text]}>{name}</Text>
      {opens ? <NavIcon name={open ? "chevUp" : "down"} size={compact ? 14 : 16} color={C.sand} /> : null}
      <Text style={[ds.rowValue, text]}>{reconRand(total)}</Text>
    </Pressable>
    <Reveal open={open} style={s.lines}>
      {lines.map((line, i) => <View key={i} style={s.line}>
        <Text style={[ds.rowLabel, text, s.part]}>{line.name || "Other"}</Text>
        <Text style={[ds.rowValue, text, s.part]}>{reconRand(line.amount)}</Text>
      </View>)}
    </Reveal>
  </View>;
}

const s = StyleSheet.create({
  large: { fontSize: 15, lineHeight: 22 },
  tall: { minHeight: 48 },
  lines: { paddingLeft: 12, paddingBottom: 8, marginLeft: 2, borderLeftWidth: 1, borderLeftColor: C.mist },
  line: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 30 },
  part: { ...body(400), color: C.paper },
});
