import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { DETAILING, isDetail, type MarkedPanel, OTHER_MAX, PANELS, panelCostTotal, panelError } from "@/src/features/submit/options";
import { body, heading } from "../fonts";
import { rand, reconRand } from "../format";
import { NavIcon } from "../NavIcon";
import { Reveal } from "../Reveal";
import { C } from "../tokens";
import { Field } from "../ui";
import { PanelSuggestion } from "./ReconSuggestions";

type Service = keyof typeof DETAILING;
const services = Object.keys(DETAILING) as Service[];
const icons: Record<Service, [string, string]> = {
  detail_valet: ["#58BFFF", "M3 22v-7a6 6 0 0 1 12 0v7zM3 17h12M6 22v2m6-2v2M9 9V7a6 6 0 0 1 12 0v13l4 3h-7l3-3"],
  detail_polish: ["#FFB74E", "M6 14v-4q0-3 3-3h5v7zM14 8l10-3v4l-10 3M10 14v4M3 21l2-3h10l2 3v2H3zM21 14v5m-2-2.5h4"],
  detail_underbody: ["#48D8F6", "M3 13l11-5 2 4-7 3-2 8H3l2-8zM15 9l3-1M20 5l3-3m-2 5 4-1m-4 3 4 1M11 15l1 3"],
  detail_engine: ["#FF8882", "M4 9h4l2-3h8l2 4h2v9h-4l-2 2H9l-2-3H4zM1 10v7m0-4h3M11 3h6m-3 0v3m8 7h3m0-3v7M13 10v7m-3-3.5h6"],
  detail_odour: ["#CF9BFF", "M2 9h13a3.5 3.5 0 1 0-3.5-3.5M5 14h16a3 3 0 1 0-3-3M2 19h11a3 3 0 1 1-3 3"],
  detail_seats: ["#6AB2FF", "M4 3h6v5H4zM4 11h6l1 7h7v5H6zM21 7q-7 10 0 10t0-10zM9 18h2"],
  detail_headlights: ["#FFCF64", "M13 5Q1 6 2 17q0 4 11 3a21 21 0 0 0 0-15ZM10 6q3 7 0 14M17 8l6-4m-5 8h7m-8 4 6 4"],
  detail_other: ["#BCC8D6", "M4 13h1m7 0h1m7 0h1"],
};

function Icon({ id, small }: { id: Service; small?: boolean }) {
  const [color, d] = icons[id];
  return <View style={small ? undefined : [s.icon, { backgroundColor: color + "19", borderColor: color + "48" }]}>
    <Svg viewBox="0 0 27 27" width={small ? 22 : 27} height={small ? 22 : 27} aria-hidden>
      <Path d={d} fill={color + "20"} stroke={color} strokeWidth={id === "detail_other" ? 4 : 1.8}
        strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  </View>;
}

type Props = {
  marks: MarkedPanel[];
  setMarks?: (next: MarkedPanel[]) => void;
  valet?: number;
  attachment?: (id: string, label: string) => React.ReactNode;
  photoPanels?: string[];
  onPhoto?: (id: string) => void;
};

export function Detailing({ marks, setMarks, valet, attachment, photoPanels, onPhoto }: Props) {
  const [width, setWidth] = useState(0);
  const [expanded, expand] = useState<Service | null>(null);
  const [invalidCost, warn] = useState<Service | null>(null);
  const wide = width >= 800;
  const selected = marks.filter(m => isDetail(m.panel));
  const subtotal = panelCostTotal(selected) + (valet ?? 0);
  const other = selected.find(m => m.panel === "detail_other");
  const error = panelError(marks);
  const archived = services.filter(id => photoPanels?.includes(id) && !selected.some(m => m.panel === id));
  const update = (id: Service, patch: Partial<MarkedPanel> | null) => {
    const all = new Map(marks.map(mark => [mark.panel, mark]));
    if (patch) all.set(id, { panel: id, state: id === "detail_other" ? "Other" : "Required",
      microns: null, ...all.get(id), ...patch });
    else {
      all.delete(id);
      if (expanded === id) expand(null);
    }
    if (invalidCost === id) warn(null);
    setMarks?.(PANELS.flatMap(([key]) => all.get(key) ?? []));
  };
  const description = other && setMarks ? <Field accessibilityLabel="Describe other detailing service"
    placeholder="Describe the service (required)" maxLength={OTHER_MAX} testID="detail-other"
    value={other.other ?? ""} onChangeText={value => update("detail_other", { other: value })} /> : null;
  return <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={[s.root, wide && s.wide]}>
    <View style={[s.column, wide && { flex: 1.12 }]}>
      <Text accessibilityRole="header" style={s.title}>Detailing services</Text>
      <Text style={s.hint}>{setMarks ? "Select all that apply" : "Recorded services"}</Text>
      <View style={s.grid}>
        {services.map(id => {
          const legacy = id === "detail_valet" && valet != null;
          const checked = legacy || selected.some(m => m.panel === id);
          const disabled = legacy || !setMarks;
          return <Pressable key={id} testID={"panel-" + id} accessibilityRole="checkbox"
            accessibilityLabel={DETAILING[id]} accessibilityState={{ checked, disabled }} disabled={disabled}
            onPress={() => update(id, checked ? null : {})}
            style={({ pressed, hovered }: any) => [s.tile, width < 360 && s.narrow,
              hovered && !disabled && { borderColor: C.paper }, checked && s.checked, pressed && { opacity: 0.7 }]}>
            <Icon id={id} />
            <Text style={[s.label, width < 360 ? { textAlign: "center" } : s.grow]}>{DETAILING[id]}</Text>
            <View style={[s.circle, width < 360 && s.corner, checked && { backgroundColor: C.green, borderColor: C.green }]}>
              {checked ? <NavIcon name="check" color={C.ink} size={14} /> : null}
            </View>
          </Pressable>;
        })}
      </View>
      {!wide ? description : null}
    </View>
    <View style={[s.column, wide && s.costs]}>
      <Text accessibilityRole="header" style={s.title}>Detailing costs</Text>
      <Text style={s.hint}>Included in the recon estimate automatically.</Text>
      {valet != null ? <View style={s.row}>
        <Icon id="detail_valet" small />
        <View style={s.grow}><Text style={s.label}>Valet</Text>
          <Text style={s.hint}>Already in recon{setMarks ? " · Edit there" : ""}</Text></View>
        <Text style={s.label}>{reconRand(valet)}</Text>
      </View> : null}
      {!selected.length && valet == null ? <Text style={s.hint}>No services selected.</Text> : null}
      {selected.map(mark => {
        const id = mark.panel;
        if (!isDetail(id)) return null;
        const label = DETAILING[id];
        const hasPhoto = photoPanels?.includes(id);
        return <View key={id} style={s.line}>
          <View style={s.row}>
            <Icon id={id} small />
            <Text style={[s.label, s.grow]}>{label}</Text>
            {setMarks ? <View style={{ width: 117 }}>
              <Field prefix="R" keyboardType="number-pad" placeholder="0" accessibilityLabel={label + " cost in rand"}
                testID={"cost-" + id} value={mark.recon_zar ? rand(mark.recon_zar).slice(2) : ""}
                onChangeText={text => {
                  const value = text.trim().replace(/^R/i, "").replace(/\s/g, "");
                  if (!/^\d*$/.test(value) || Number(value) > 10_000_000) return warn(id);
                  update(id, { recon_zar: Number(value) || undefined });
                }} />
            </View> : <Text style={s.label}>{mark.recon_zar ? rand(mark.recon_zar) : "—"}</Text>}
          </View>
          {invalidCost === id ? <Text accessibilityRole="alert" style={s.error}>Enter whole rand up to R 10 000 000.</Text> : null}
          {setMarks ? <PanelSuggestion panel={id} /> : null}
          {wide && id === "detail_other" ? description : null}
          {!setMarks && mark.other ? <Text style={s.hint}>{mark.other}</Text> : null}
          {setMarks ? <Pressable accessibilityRole="button" accessibilityLabel={"Notes and photos for " + label}
            accessibilityState={{ expanded: expanded === id }} onPress={() => expand(expanded === id ? null : id)}
            style={s.more}>
            <NavIcon name="camera" size={15} color={hasPhoto ? C.green : C.paper} />
            <Text style={s.hint}>{mark.note || "Notes and photos"}{hasPhoto ? " · Attached" : ""}</Text>
            <NavIcon name={expanded === id ? "chevUp" : "down"} size={14} color={C.paper} />
          </Pressable> : <>
            {mark.note ? <Text style={s.hint}>{mark.note}</Text> : null}
            {hasPhoto && onPhoto ? <Pressable accessibilityRole="button" onPress={() => onPhoto(id)} style={s.more}>
              <Text style={[s.label, { color: C.green }]}>View photos</Text>
            </Pressable> : null}
          </>}
          {setMarks ? <Reveal open={expanded === id} style={{ gap: 5 }}>
            <Field value={mark.note ?? ""} maxLength={OTHER_MAX} accessibilityLabel={label + " notes"}
              placeholder="Instructions for the detailer (optional)" onChangeText={note => update(id, { note: note || undefined })} />
            {attachment?.(id, label)}
          </Reveal> : null}
        </View>;
      })}
      {archived.map(id => <View key={id}>
        {onPhoto ? <Pressable accessibilityRole="button" style={s.more} onPress={() => onPhoto(id)}>
          <Text style={s.hint}>View previous photos · {DETAILING[id]}</Text>
        </Pressable> : setMarks ? attachment?.(id, DETAILING[id]) : null}
      </View>)}
      {setMarks && error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      <View style={[s.row, s.total]}>
        <Text style={[s.label, s.grow]}>Detailing subtotal</Text>
        <Text testID="detailing-total" style={s.amount}>{reconRand(subtotal)}</Text>
      </View>
    </View>
  </View>;
}

const s = StyleSheet.create({
  root: { gap: 20 }, wide: { flexDirection: "row", gap: 24 },
  column: { gap: 8, minWidth: 0 },
  costs: { flex: 1, paddingLeft: 24, borderLeftWidth: 1, borderColor: C.mist },
  title: { ...heading(700), color: C.white, fontSize: 20, textTransform: "uppercase" },
  hint: { ...body(500), fontSize: 13, color: C.paper, flexShrink: 1 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 6 },
  tile: { flexBasis: "46%", flexGrow: 1, minHeight: 72, flexDirection: "row", gap: 9, alignItems: "center",
    padding: 10, borderRadius: 11, borderWidth: 1, borderColor: C.fog, backgroundColor: C.slate },
  narrow: { flexDirection: "column", padding: 7, gap: 5 },
  corner: { position: "absolute", top: 7, right: 7 },
  checked: { backgroundColor: C.greenTint, borderColor: C.green },
  label: { ...body(700), color: C.white, fontSize: 14 },
  icon: { width: 40, height: 40, borderRadius: 10, alignItems: "center", justifyContent: "center", borderWidth: 1 },
  circle: { width: 18, height: 18, alignItems: "center", justifyContent: "center", borderRadius: 9, borderWidth: 1, borderColor: C.paper },
  line: { gap: 5, borderBottomWidth: 1, borderColor: C.mist, paddingVertical: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  grow: { flex: 1 },
  more: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 34 },
  total: { padding: 12, backgroundColor: C.slate, borderRadius: 8 },
  amount: { ...body(700), fontSize: 17, color: C.green },
  error: { ...body(600), fontSize: 13, color: C.red },
});
