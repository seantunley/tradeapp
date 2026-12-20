/** Step 3 Condition & photos (app.js vSubmit step 3): Overall, the four areas, the six photos, paint work, accident damage and body panels. */
import React from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { ACCIDENT_DAMAGE_OPTIONS, PAINT_QUALITY_OPTIONS, PHOTO_ORDER } from "@/src/features/submit/options";
import { isTouchScreen } from "@/src/features/submit/hooks/usePhotosAndRecon";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body, TYPE } from "../fonts";
import { move, phoneMotion } from "../phoneMotion";
import { NavIcon } from "../NavIcon";
import { C, radius, useDesk } from "../tokens";
import { Box, Grid, Pill, PillRow, Pills } from "./controls";
import { PanelMap } from "./PanelMap";
import { GuidedInspection } from "./GuidedInspection";
import { nextRequiredPhoto, PHOTO_GUIDANCE } from "@/src/features/submit/guidedInspection";
import { AREAS, type Area, OVERALL, PILL_SCORE, PILLS, pillOf, PRESET, type Pill as PillName } from "./model";

/** The design's photo names ("Driver's side"), keyed as the form stores them. */
const PHOTO_LABEL: Record<string, string> = {
  front_quarter: "Front quarter", front: "Front", driver_side: "Driver's side", passenger_side: "Passenger side", rear: "Rear", interior: "Interior",
};

// The existing image loads once. Only a new or replaced shot moves, never
// the six images restored together when revisiting the step.
function PhonePhoto({ uri, slot }: { uri?: string | null; slot: string }) {
  const image = React.useRef<Image>(null);
  const last = React.useRef(uri);
  if (!uri) return null;
  return <Image source={{ uri }} ref={image} style={[StyleSheet.absoluteFill, { opacity: 0.55 }]}
    resizeMode="cover" testID={`photo-preview-${slot}`} onLoad={() => {
      if (last.current !== uri) move(image.current, 180, "translateY(-6px) scale(.96)");
      last.current = uri;
    }} />;
}

export function StepCondition({ vm, cols }: { vm: SubmitVehicleVM; cols: number }) {
  const desk = useDesk();
  const rating: Record<Area, [number | null, (n: number) => void]> = {
    cosmetic: [vm.cosmeticRating, vm.setCosmeticRating], interior: [vm.interiorRating, vm.setInteriorRating],
    mechanical: [vm.mechanicalRating, vm.setMechanicalRating], history: [vm.historyRating, vm.setHistoryRating],
  };
  const pickOverall = (word: string) => {
    vm.setOverallCondition(word);
    PRESET[word].forEach((p, i) => rating[AREAS[i][0]][1](PILL_SCORE[p]));
  };
  const animatePhotos = !desk && phoneMotion();
  const taken = PHOTO_ORDER.filter((p) => vm.photos[p.key]).length;
  const touch = isTouchScreen();
  const next = nextRequiredPhoto(vm.photos);
  const phoneWeb = Platform.OS === "web" && !desk && touch;
  const yesNo = (label: string, v: boolean, set: (b: boolean) => void, id: string) => (
    <Box label={label}><Pills label={label} options={["No", "Yes"]} value={v ? "Yes" : "No"} onChange={(x) => set(x === "Yes")} testID={id} /></Box>
  );
  const two = cols === 1 ? 1 : 2;
  return (
    <View style={{ gap: 16 }}>
      {phoneWeb && !vm.unseen ? <GuidedInspection key={String(vm.formEpoch.current)} vm={vm} /> : null}
      {vm.unseen ? null : (
        <>
          <Box label="Overall condition">
            <PillRow label="Overall condition">
              {OVERALL.map(([word]) => (
                <Pill key={word} label={word} on={vm.overallCondition === word} onPress={() => pickOverall(word)} testID={`overall-${word}`} />
              ))}
            </PillRow>
            <Text style={[TYPE.textSm, { color: C.sand }]}>
              {OVERALL.find(([w]) => w === vm.overallCondition)?.[1] ?? "Choose the one that fits best."}
            </Text>
          </Box>
          <Grid cols={two}>
            {AREAS.map(([key, label]) => (
              <Box key={key} label={label}>
                <Pills label={label} options={PILLS} value={pillOf(rating[key][0])} onChange={(p) => rating[key][1](PILL_SCORE[p as PillName])} testID={`rate-${key}`} />
              </Box>
            ))}
          </Grid>
        </>
      )}
      <Box label={`Photos · ${taken} of 6 photos`} style={{ marginTop: 2 }}>
        {Platform.OS === "web" ? <Text style={[TYPE.textSm, { color: C.sand }]}>{touch ? "Turn your phone sideways for each photo. Keep the vehicle in focus and well lit." : "Choose landscape photos that are clear and well lit."}</Text> : null}
        {phoneWeb ? <Text style={[TYPE.textSm, { color: C.sand }]}>New photos are checked before being added when view checks are available. Non-vehicle photos are rejected. A small copy is sent for external processing; keep people and documents out of view. You can keep working while checks run.</Text> : null}
        {phoneWeb && next ? <Text style={[TYPE.textSm, { color: C.sand }]}>Next: {next.label}. {PHOTO_GUIDANCE[next.key]}</Text> : null}
        <Grid cols={cols === 1 ? 3 : 6} gap={10}>
          {PHOTO_ORDER.map(({ key }) => {
            const uri = vm.photos[key];
            const check = phoneWeb ? vm.photoCheckFor?.(key) : undefined;
            return (
              <View key={key}>
                {/* Tapping the slot opens the live camera on a phone and the file picker on a computer (#619). */}
                <Pressable onPress={() => phoneWeb ? vm.pickPhoto(key, undefined, true) : vm.pickPhoto(key)} testID={`photo-${key}`} accessibilityRole="button"
                  accessibilityLabel={uri ? `${PHOTO_LABEL[key]} photo, tap to replace` : `Add the ${PHOTO_LABEL[key]} photo`}
                  style={({ hovered }: any) => [s.shot, { borderRadius: desk ? 10 : radius.field },
                    uri ? { borderStyle: "solid", borderColor: phoneWeb ? C.green : C.white } : { borderColor: phoneWeb && check?.status === "checking" ? C.green : hovered ? C.sand : C.fog },
                    phoneWeb && { backgroundColor: "#1B2827" }]}>
                  {/* A taken photo shows itself under its name and a tick (owner, 5 December 2026); tap to replace it. */}
                  {animatePhotos ? <PhonePhoto uri={uri} slot={key} /> : uri ? <Image source={{ uri }} style={[StyleSheet.absoluteFill, { opacity: 0.55 }]} resizeMode="cover" testID={`photo-preview-${key}`} /> : null}
                  <NavIcon name={uri ? "check" : "plus"} size={22} color={uri ? (phoneWeb ? C.green : C.white) : C.sand} />
                  <Text numberOfLines={1} style={[body(600), { fontSize: 12, lineHeight: 18, color: uri ? C.white : C.sand }]}>{PHOTO_LABEL[key]}</Text>
                </Pressable>
                {/* The gallery, a smaller choice in the corner: a sibling of the slot, never inside it, so one tap
                    never fires both. */}
                {touch ? (
                  <Pressable onPress={() => phoneWeb ? vm.pickPhoto(key, "gallery", true) : vm.pickPhoto(key, "gallery")} testID={`photo-gallery-${key}`} accessibilityRole="button"
                    accessibilityLabel={`Choose the ${PHOTO_LABEL[key]} photo from your gallery`} hitSlop={8} style={s.gallery}>
                    <NavIcon name="gallery" size={14} color={C.white} />
                  </Pressable>
                ) : null}
                {check ? <Text testID={`photo-check-${key}`} accessibilityLiveRegion="polite" style={[TYPE.textSm, { color: check.status === "ok" ? C.green : check.status === "rejected" || check.status === "duplicate" ? C.red : check.status === "checking" ? C.sand : C.amber, marginTop: 5 }]}>{check.message}</Text> : null}
              </View>
            );
          })}
        </Grid>
      </Box>
      {vm.unseen ? null : (
        <>
          <Grid cols={two}>
            <View style={{ gap: 12 }} testID="paint-question-group">
              {yesNo("Evidence of paint work", vm.paintEvidence, vm.setPaintEvidence, "paint")}
              {vm.paintEvidence ? (
                <Box label="Paint repair quality">
                  <Pills label="Paint repair quality" options={[...PAINT_QUALITY_OPTIONS]} value={vm.paintQuality} onChange={(q) => vm.setPaintQuality(q as any)} testID="paint-quality" />
                </Box>
              ) : null}
            </View>
            <View style={{ gap: 12 }} testID="accident-question-group">
              {yesNo("Previous accident damage", vm.accidentDamage, vm.setAccidentDamage, "accident")}
              {vm.accidentDamage ? (
                <Box label="Type of damage">
                  <PillRow label="Type of damage">
                    {ACCIDENT_DAMAGE_OPTIONS.map((d) => {
                      const on = vm.accidentTypes.includes(d);
                      return <Pill key={d} label={d} on={on} testID={`damage-${d}`}
                        onPress={() => vm.setAccidentTypes(on ? vm.accidentTypes.filter((x) => x !== d) : [...vm.accidentTypes, d])} />;
                    })}
                  </PillRow>
                </Box>
              ) : null}
            </View>
          </Grid>
          <PanelMap vm={vm} desk={desk} />
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  shot: { aspectRatio: 4 / 3, borderWidth: 1.5, borderStyle: "dashed", alignItems: "center", justifyContent: "center", gap: 4, overflow: "hidden", paddingHorizontal: 4 },
  gallery: { position: "absolute", top: 5, right: 5, width: 26, height: 26, borderRadius: 999, borderWidth: 1, borderColor: C.mist,
    backgroundColor: C.overPhoto, alignItems: "center", justifyContent: "center" },
});
