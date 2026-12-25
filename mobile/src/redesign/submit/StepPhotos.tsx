/** Step 2 Photos: the six photos of the car. Asked for on every car, seen or unseen. */
import React from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { PHOTO_ORDER } from "@/src/features/submit/options";
import { isTouchScreen } from "@/src/features/submit/hooks/usePhotosAndRecon";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { nextRequiredPhoto, PHOTO_GUIDANCE } from "@/src/features/submit/guidedInspection";
import { body, TYPE } from "../fonts";
import { move, phoneMotion } from "../phoneMotion";
import { NavIcon } from "../NavIcon";
import { C, radius, useDesk } from "../tokens";
import { Box, Grid } from "./controls";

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

export function StepPhotos({ vm, cols }: { vm: SubmitVehicleVM; cols: number }) {
  const desk = useDesk();
  const animatePhotos = !desk && phoneMotion();
  const taken = PHOTO_ORDER.filter((p) => vm.photos[p.key]).length;
  const touch = isTouchScreen();
  const next = nextRequiredPhoto(vm.photos);
  const phoneWeb = Platform.OS === "web" && !desk && touch;
  return (
    <Box label={`Photos · ${taken} of 6 photos`}>
      <Text style={[TYPE.textSm, { color: C.white }]}>All six photos are needed.</Text>
      <Text style={[TYPE.textSm, { color: C.sand }]}>{touch ? "Take new photos in landscape. Gallery photos can be portrait or landscape and skip photo checks." : "Choose a photo for each view. Uploads can be portrait or landscape and skip photo checks."}</Text>
      {phoneWeb ? <Text style={[TYPE.textSm, { color: C.sand }]}>When camera view checks are available, a small copy of each new shot is sent for external processing. Shots without a vehicle are rejected. Keep people and documents out of view.</Text> : null}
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
                style={({ hovered }: any) => [s.shot, { borderRadius: desk ? 10 : radius.field }, touch ? s.touchShot : { aspectRatio: 4 / 3 },
                  uri ? { borderStyle: "solid", borderColor: phoneWeb ? C.green : C.white } : { borderColor: phoneWeb && check?.status === "checking" ? C.green : hovered ? C.sand : C.fog },
                  phoneWeb && { backgroundColor: "#1B2827" }]}>
                {/* A taken photo shows itself under its name and a tick (owner, 5 December 2026); tap to replace it. */}
                {animatePhotos ? <PhonePhoto uri={uri} slot={key} /> : uri ? <Image source={{ uri }} style={[StyleSheet.absoluteFill, desk ? null : { opacity: 0.55 }]} resizeMode="cover" testID={`photo-preview-${key}`} /> : null}
                {/* On a computer the name and tick sit on a solid strip, so the photo stays clear and the words readable. */}
                <View style={uri && desk ? s.strip : s.stack}>
                  <NavIcon name={uri ? "check" : "plus"} size={uri && desk ? 15 : 22} color={uri ? (phoneWeb || desk ? C.green : C.white) : C.sand} />
                  <Text style={[body(600), { fontSize: 12, lineHeight: 18, textAlign: "center", color: uri ? C.white : C.sand }]}>{PHOTO_LABEL[key]}</Text>
                </View>
              </Pressable>
              {/* Separate full target so choosing a file never covers the camera or its label. */}
              {touch ? (
                <Pressable onPress={() => phoneWeb ? vm.pickPhoto(key, "gallery", true) : vm.pickPhoto(key, "gallery")} testID={`photo-gallery-${key}`} accessibilityRole="button"
                  accessibilityLabel={`Choose the ${PHOTO_LABEL[key]} photo from your gallery`} style={s.gallery}>
                  <View style={s.galleryIcon}><NavIcon name="gallery" size={17} color={C.white} /></View>
                </Pressable>
              ) : null}
              {check ? <Text testID={`photo-check-${key}`} accessibilityLiveRegion="polite" style={[TYPE.textSm, { color: check.status === "ok" ? C.green : check.status === "rejected" || check.status === "duplicate" ? C.red : check.status === "checking" ? C.sand : C.amber, marginTop: 5 }]}>{check.message}</Text> : null}
            </View>
          );
        })}
      </Grid>
    </Box>
  );
}

const s = StyleSheet.create({
  shot: { borderWidth: 1.5, borderStyle: "dashed", alignItems: "center", justifyContent: "center", gap: 4, overflow: "hidden", paddingHorizontal: 4 },
  stack: { alignItems: "center", gap: 4 },
  strip: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 5, paddingVertical: 4, paddingHorizontal: 4, backgroundColor: C.void },
  touchShot: { paddingTop: 44, paddingBottom: 8, minHeight: 100 },
  gallery: { position: "absolute", top: 0, right: 0, width: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  galleryIcon: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: C.mist,
    backgroundColor: C.overPhoto, alignItems: "center", justifyContent: "center" },
});
