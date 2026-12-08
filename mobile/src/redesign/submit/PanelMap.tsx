/**
 * Body panels (#631, app.js panelMap, desktop.css `.dmg`): the car seen from above, front at the top; click a panel to
 * mark scratches, dents, a respray or a panel that needs replacing, and/or a paint-meter reading. Panels are drawn as
 * boxes (the prototype's SVG rects, 1:1 in its 240 x 384 frame) so each is a real, focusable button.
 */
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { type MarkedPanel, PANEL_STATES, PANELS } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body, heading, TYPE } from "../fonts";
import { C } from "../tokens";
import { Field, Row, Rows, Sec } from "../ui";
import { Box, Pill, PillRow } from "./controls";
import { digits } from "./model";

/** [x, y, width, height, corner, glass] per panel, in PANELS's order (app.js PANELS). */
const GEO: Record<string, [number, number, number, number, number, boolean?]> = {
  front_bumper: [62, 10, 116, 26, 12], bonnet: [62, 40, 116, 78, 8], windscreen: [66, 122, 108, 30, 6, true],
  roof: [66, 156, 108, 98, 6], rear_window: [66, 258, 108, 24, 6, true], boot: [62, 286, 116, 56, 8],
  rear_bumper: [62, 346, 116, 26, 12],
  left_front_fender: [24, 40, 34, 78, 8], left_front_door: [24, 122, 34, 80, 6], left_rear_door: [24, 206, 34, 76, 6],
  left_rear_quarter: [24, 286, 34, 56, 8],
  right_front_fender: [182, 40, 34, 78, 8], right_front_door: [182, 122, 34, 80, 6], right_rear_door: [182, 206, 34, 76, 6],
  right_rear_quarter: [182, 286, 34, 56, 8],
};
const WHEELS = [[14, 58], [218, 58], [14, 290], [218, 290]];
const NONE = "No damage";
/** desktop.css `.pn.s-*` and `.legend i`. */
const FILL: Record<string, string> = { Scratches: C.dusk, Dents: C.amber, Resprayed: C.fog, "Needs replacing": C.red };
const MICRONS_MAX = 5000;

const detail = (p: MarkedPanel) => [p.state ?? "", p.microns ? `${p.microns} microns` : ""].filter(Boolean).join(" · ");

export function PanelMap({ vm, desk }: { vm: SubmitVehicleVM; desk: boolean }) {
  const [sel, setSel] = useState<string | null>(null);
  const tap = desk ? "Click" : "Tap";
  const marks = vm.markedPanels;
  const of = (id: string) => marks.find((p) => p.panel === id);
  /** Change one panel; a panel left with no damage and no reading isn't marked. Kept in PANELS's order. */
  const set = (id: string, patch: Partial<MarkedPanel>) => {
    const next = { panel: id, state: null, microns: null, ...of(id), ...patch };
    const rest = marks.filter((p) => p.panel !== id);
    const all = next.state || next.microns ? [...rest, next] : rest;
    vm.setMarkedPanels(PANELS.map(([k]) => all.find((p) => p.panel === k)).filter((p): p is MarkedPanel => !!p));
  };
  const cur = sel ? of(sel) : undefined;
  const name = PANELS.find(([k]) => k === sel)?.[1];
  return (
    <View style={{ marginTop: 6 }}>{/* the step's 16 gap plus this: the design's 22 */}
      <Sec title="Body panels" style={{ marginTop: 0 }}
        right={<Text style={[TYPE.textSm, { color: C.sand }]}>{tap} a panel to mark damage or a paint-meter reading</Text>} />
      <View style={[s.dmg, !desk && s.dmgPhone]} testID="panel-map">
        <View style={[s.car, !desk && s.carPhone]} role="group" accessibilityLabel="Body panels, seen from above, front at the top">
          {WHEELS.map(([x, y]) => <View key={`${x}-${y}`} style={[s.wheel, { left: x - 6, top: y }]} />)}
          {PANELS.map(([id, label]) => {
            const [x, y, w, h, r, glass] = GEO[id];
            const st = of(id)?.state;
            const on = sel === id;
            return (
              <Pressable key={id} onPress={() => setSel(id)} testID={`panel-${id}`} accessibilityRole="button"
                accessibilityLabel={`${label}${st ? `: ${st.toLowerCase()}` : ""}`} accessibilityState={{ selected: on }}
                aria-pressed={on}
                style={({ hovered, focused }: any) => [s.pn, {
                  left: x, top: y, width: w, height: h, borderRadius: r,
                  backgroundColor: st ? FILL[st] : glass ? "#18202B" : C.slate,
                  borderColor: on || focused ? C.white : hovered ? C.sand : C.fog, borderWidth: on || focused ? 2.5 : 1.2,
                }]} />
            );
          })}
        </View>
        <View style={s.ed}>
          {sel ? (
            <>
              <Text style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>{name}</Text>
              <PillRow label={`${name} condition`}>
                {[NONE, ...PANEL_STATES].map((x) => (
                  <Pill key={x} label={x} on={(cur?.state ?? NONE) === x} testID={`pstate-${x}`}
                    onPress={() => set(sel, { state: x === NONE ? null : x })} />
                ))}
              </PillRow>
              <Box label="Paint meter reading in microns (optional)" style={{ maxWidth: 300 }}>
                <Field value={cur?.microns ? String(cur.microns) : ""} keyboardType="number-pad" placeholder="e.g. 180" maxLength={4}
                  testID="panel-microns"
                  onChangeText={(v) => set(sel, { microns: digits(v) ? Math.min(MICRONS_MAX, Number(digits(v))) || null : null })} />
              </Box>
            </>
          ) : (
            <>
              <Text style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>No panel selected</Text>
              <Text style={[TYPE.textSm, { color: C.sand }]}>{tap} a panel on the car to mark scratches, dents, a respray or a panel that needs replacing.</Text>
            </>
          )}
          <View style={s.legend}>
            {PANEL_STATES.map((x) => (
              <View key={x} style={s.key}><View style={[s.swatch, { backgroundColor: FILL[x] }]} /><Text style={[TYPE.textSm, { color: C.sand }]}>{x}</Text></View>
            ))}
          </View>
          <Rows>
            {marks.length ? marks.map((p) => <Row key={p.panel} label={PANELS.find(([k]) => k === p.panel)?.[1]}
              value={<Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{detail(p)}</Text>} />)
              : <Row label="No panels marked yet" />}
          </Rows>
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  dmg: { flexDirection: "row", alignItems: "flex-start", gap: 32, marginTop: 4 },
  dmgPhone: { flexDirection: "column", alignItems: "stretch", gap: 18 }, // styles.css: the car centred above its editor
  car: { width: 240, height: 384, position: "relative" },
  carPhone: { alignSelf: "center" },
  wheel: { position: "absolute", width: 10, height: 40, borderRadius: 4, backgroundColor: C.mist },
  pn: { position: "absolute" },
  ed: { flex: 1, minWidth: 0, gap: 12 },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  key: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: { width: 12, height: 12, borderRadius: 3 },
});
