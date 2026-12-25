/** The car as Submit builds it, beside the form on a computer (#1545): its photo, facts, condition and TransUnion values.
 * Everything here is what the dealer has entered; the values come from the lookup Review & submit already makes. */
import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { panelsText, PHOTO_ORDER } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import type { TuQuote } from "@/src/features/submit/useTuQuote";
import { typedVin, vinUnknown } from "@/src/utils/vin";
import { body, heading, TYPE } from "../fonts";
import { km, rand } from "../format";
import { C, radius } from "../tokens";
import { carTitle, photoOf } from "./Frame";
import { digits, SERVICE } from "./model";
import { PanelDiagram, viewFor } from "./PanelMap";
import { PhotoOutline } from "./PhotoOutline";

type Fact = { label: string; value: string; tone: "done" | "part" | "none" };
const TONE = { done: C.green, part: C.amber, none: C.white } as const;

function facts(vm: SubmitVehicleVM): Fact[] {
  const taken = PHOTO_ORDER.filter((p) => vm.photos[p.key]).length;
  const service = SERVICE.find(([value]) => value === vm.serviceHistory)?.[2];
  const answer = (label: string, value?: string | null): Fact => vm.unseen ? { label, value: "Unseen", tone: "none" }
    : { label, value: value || "Not started", tone: value ? "done" : "none" };
  return [
    { label: "Identity", value: vm.scannedIdentity ? "Read from the disc" : vinUnknown(vm.vin) ? "VIN not entered" : "Typed in",
      tone: vm.scannedIdentity || !vinUnknown(vm.vin) ? "done" : "none" },
    { label: "Photos", value: `${taken} of ${PHOTO_ORDER.length}`, tone: taken === PHOTO_ORDER.length ? "done" : taken ? "part" : "none" },
    answer("Overall condition", vm.overallCondition),
    answer("Service history", service),
  ];
}

/** Trade and retail on one line, at their true distance. Drawn only from TransUnion's answer. */
function Values({ quote }: { quote: TuQuote | null }) {
  if (quote?.state !== "ok") {
    return (
      <View style={{ gap: 8 }}>
        <View style={s.line} />
        <Text style={[TYPE.textSm, { color: C.sand }]} testID="car-card-values-wait">
          {!quote ? "Fills in at Review & submit, when the TransUnion values arrive." : quote.state === "loading" ? "Getting the TransUnion values…"
            : quote.state === "none" ? "TransUnion has no trade figure for this car." : quote.state === "missing"
              ? "TransUnion needs the VIN, registration and mileage." : "Couldn’t reach TransUnion."}
        </Text>
      </View>
    );
  }
  const { trade, retail } = quote;
  const low = Math.min(trade, retail ?? trade) * 0.92, high = Math.max(trade, retail ?? trade) * 1.08;
  const at = (value: number) => `${((value - low) / (high - low)) * 100}%` as const;
  return (
    <View style={{ gap: 10 }} testID="car-card-values">
      <View style={s.line} aria-hidden>
        <View style={[s.dot, { left: at(trade), backgroundColor: C.white }]} />
        {retail ? <View style={[s.dot, { left: at(retail), backgroundColor: C.sand }]} /> : null}
      </View>
      <View style={s.values}>
        <View><Text style={s.label}>TransUnion trade</Text><Text style={s.value}>{rand(trade)}</Text></View>
        {retail ? <View style={{ alignItems: "flex-end" }}><Text style={s.label}>TransUnion retail</Text><Text style={[s.value, { color: C.sand }]}>{rand(retail)}</Text></View> : null}
      </View>
    </View>
  );
}

/** `quote`: the last step's lookup; null on the steps before it, which never ask TransUnion. */
export function CarCard({ vm, quote }: { vm: SubmitVehicleVM; quote: TuQuote | null }) {
  const photo = photoOf(vm);
  const marks = vm.markedPanels ?? [];
  const plate = vm.manualLicenseNumber?.trim().toUpperCase();
  const mileage = digits(vm.mileage);
  const views = (["panels", "interior", "dashboard"] as const).filter((view) => view !== "dashboard" || marks.some((m) => viewFor(m.panel) === view));
  return (
    <View style={s.card} testID="submit-summary" role="complementary" accessibilityLabel="The car so far">
      <View style={s.photo}>
        {photo ? <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <PhotoOutline slot="front_quarter" width="66%" />}
      </View>
      <View style={s.inside}>
        <View style={{ gap: 3 }}>
          <Text accessibilityRole="header" style={[heading(600), { fontSize: 24, lineHeight: 28, color: C.white }]}>{carTitle(vm) || "New vehicle"}</Text>
          <Text style={[TYPE.textSm, { color: C.sand }]}>
            {[mileage ? km(Number(mileage)) : "", vm.fuelType, vm.transmission, vm.colour].filter(Boolean).join(" · ") || "Its details fill in here as you go."}
          </Text>
          <Text style={[TYPE.textSm, { color: C.sand }]}>{[plate, vinUnknown(vm.vin) ? "" : `VIN ${typedVin(vm.vin)}`].filter(Boolean).join(" · ")}</Text>
        </View>
        <View style={s.tiles}>
          {facts(vm).map((fact) => (
            <View key={fact.label} style={s.tile}>
              <Text style={s.label}>{fact.label}</Text>
              <Text style={[body(700), { fontSize: 14, lineHeight: 19, color: TONE[fact.tone] }]}>{fact.value}</Text>
            </View>
          ))}
        </View>
        <View style={{ gap: 8 }}>
          <View style={s.head}>
            <Text accessibilityRole="header" style={s.title}>Condition map</Text>
            {vm.reconTotal ? <Text style={[TYPE.textSm, { color: C.white }]}>{`Recon ${rand(vm.reconTotal)}`}</Text> : null}
          </View>
          {vm.unseen ? <Text style={[TYPE.textSm, { color: C.sand }]}>Unseen. No condition is recorded.</Text> : (
            <>
              <View style={s.maps} testID="car-card-map">
                {views.map((view) => <View key={view} style={{ flex: 1, minWidth: 0 }}><PanelDiagram view={view} marks={marks} fill /></View>)}
              </View>
              <Text style={[TYPE.textSm, { color: marks.length ? C.paper : C.sand }]}>
                {marks.length ? panelsText({ marked_panels: marks }) : "Panels you mark in Recon light up here, and dealers see the same picture."}
              </Text>
            </>
          )}
        </View>
        <View style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={s.title}>TransUnion values</Text>
          <Values quote={quote} />
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: { flex: 1, minWidth: 0, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, overflow: "hidden", alignSelf: "flex-start" },
  photo: { aspectRatio: 1.84, backgroundColor: C.slate, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  inside: { padding: 18, gap: 18 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: { flexBasis: "45%", flexGrow: 1, minWidth: 0, backgroundColor: C.slate, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 12, gap: 2 },
  label: { ...body(500), fontSize: 13, lineHeight: 17, color: C.sand },
  title: { ...body(700), fontSize: 15, lineHeight: 20, color: C.white },
  head: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  maps: { flexDirection: "row", gap: 10 },
  line: { height: 8, borderRadius: 4, backgroundColor: C.mist },
  dot: { position: "absolute", top: -3, width: 14, height: 14, marginLeft: -7, borderRadius: 7, borderWidth: 2, borderColor: C.ink },
  values: { flexDirection: "row", justifyContent: "space-between", gap: 10 },
  value: { ...heading(600), fontSize: 20, lineHeight: 24, color: C.white },
});
