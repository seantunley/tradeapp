import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Maximize from "lucide-react-native/icons/maximize";
import ImageOff from "lucide-react-native/icons/image-off";
import Check from "lucide-react-native/icons/check";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { submissionTimeline } from "./desktopModel";
import { Sheet } from "../Sheet";
import { Btn } from "../ui";
import { C } from "../tokens";
import { D, ds } from "./desktopStyles";
export const photoList = (sub: any) => PHOTO_ORDER.map(p => resolvePhoto(sub?.photos, p.key, p.fallback)).filter(Boolean) as string[];
export function DesktopGallery({ sub }: { sub: any }) {
  const [expanded, setExpanded] = useState(false);
  const photos = PHOTO_ORDER.map(p => ({ ...p, uri: resolvePhoto(sub?.photos, p.key, p.fallback) })).filter(p => !!p.uri);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const index = Math.max(0, photos.findIndex(p => p.key === selectedKey));
  const current = photos[index];
  const move = (step: number) => { if (photos.length) setSelectedKey(photos[(index + step + photos.length) % photos.length].key); };
  return <>
    <View style={s.gallery} testID="vehicle-gallery">
      <View style={s.stage}>
      {current ? <Pressable testID="vehicle-hero" onPress={() => setExpanded(true)} accessibilityRole="button" accessibilityLabel={`Enlarge ${current.label} photo`} style={StyleSheet.absoluteFill}>
        <Image source={{ uri: current.uri! }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityLabel={current.label} /><View style={s.expand}><Maximize size={18} color={D.text} /></View>
      </Pressable> : <View style={[StyleSheet.absoluteFill, s.empty]}><ImageOff size={28} color={D.muted} /><Text style={ds.text}>No vehicle photos yet</Text></View>}
      {photos.length > 1 ? <>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous photo" onPress={() => move(-1)} style={[s.arrow, { left: 12 }]}><ChevronLeft size={21} color="#FFF" /></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Next photo" onPress={() => move(1)} style={[s.arrow, { right: 12 }]}><ChevronRight size={21} color="#FFF" /></Pressable>
        <Text pointerEvents="none" style={[ds.text, s.counter]}>{index + 1} / {photos.length}</Text>
      </> : null}
      </View>
      {photos.length > 1 ? <View style={s.strip}>
          {photos.map((photo, i) => <Pressable key={photo.key} onPress={() => setSelectedKey(photo.key)} accessibilityRole="button" aria-pressed={i === index} accessibilityLabel={`Show ${photo.label} photo`} testID={`vehicle-thumb-${photo.key}`} style={[s.thumbnail, i === index && { borderColor: D.green }]}>
            <Image source={{ uri: photo.uri! }} style={StyleSheet.absoluteFill} resizeMode="cover" />
          </Pressable>)}
      </View> : null}
    </View>
    <Sheet open={expanded} onClose={() => setExpanded(false)} title={current?.label || "Vehicle photo"} width={1000} testID="photos-sheet" actions={<><Btn small label="Previous photo" disabled={photos.length < 2} onPress={() => move(-1)} /><Btn small label="Next photo" disabled={photos.length < 2} onPress={() => move(1)} /><Btn small label="Close" onPress={() => setExpanded(false)} /></>}>
      {current ? <Image source={{ uri: current.uri! }} resizeMode="contain" style={{ width: "100%", aspectRatio: 16 / 9 }} accessibilityLabel={current.label} /> : null}
      <Text style={[ds.small, { textAlign: "center" }]}>{index + 1} / {photos.length}</Text>
    </Sheet>
  </>;
}
export function DesktopTimeline({ sub, now }: { sub: any; now: number }) {
  return <View style={[ds.panel, s.timeline]} testID="submission-timeline">
    <Text style={ds.heading}>Submission timeline</Text>
    <View accessibilityRole="list" style={{ marginTop: 10 }}>
      {submissionTimeline(sub, now).map((step, i) => <View key={step.label} style={s.step} accessibilityLabel={`${step.label}: ${step.detail}`}>
        {i < 3 ? <View style={[s.connector, step.complete && { backgroundColor: "#4C9A63" }]} /> : null}
        <View style={[s.dot, step.complete ? s.done : step.current ? s.current : s.pending]}>{step.complete ? <Check size={13} color="#102418" /> : <Text style={[ds.small, { color: step.current ? D.green : "#17191A", fontWeight: "700" }]}>{i + 1}</Text>}</View>
        <View style={{ flex: 1, minWidth: 0 }}><Text style={[ds.text, { fontSize: 13, lineHeight: 17, fontWeight: "600", color: !step.current && !step.complete ? "#A0A0A0" : D.text }]}>{step.label}</Text><Text style={ds.small}>{step.detail}</Text></View>
      </View>)}
    </View>
  </View>;
}
const s = StyleSheet.create({
  gallery: { flexGrow: 1, minWidth: 0, backgroundColor: C.void, borderTopLeftRadius: 9, borderTopRightRadius: 9, overflow: "hidden" },
  stage: { width: "100%", aspectRatio: 2.34, minHeight: 192, flexGrow: 1, backgroundColor: "#202426", justifyContent: "center" },
  empty: { alignItems: "center", justifyContent: "center", gap: 8 },
  expand: { position: "absolute", top: 8, right: 8, backgroundColor: "rgba(0,0,0,.6)", padding: 7, borderWidth: 1, borderColor: "#777", borderRadius: 8 },
  strip: { flexDirection: "row", padding: 6, gap: 6 },
  arrow: { position: "absolute", width: 38, height: 38, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,.68)", borderWidth: 1, borderColor: "#CCC" },
  counter: { position: "absolute", bottom: 10, left: 12, color: "#FFF", backgroundColor: "rgba(0,0,0,.75)", paddingHorizontal: 12, paddingVertical: 3, borderRadius: 16 },
  thumbnail: { flex: 1, maxWidth: "19%", aspectRatio: 1.68, minHeight: 40, borderWidth: 2, borderColor: "#404443", borderRadius: 7, overflow: "hidden" },
  timeline: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 5 },
  step: { flexDirection: "row", gap: 10, minHeight: 43, paddingBottom: 8, position: "relative" },
  connector: { position: "absolute", top: 19, bottom: 0, left: 9, width: 2, backgroundColor: "#454A46" },
  dot: { width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" }, done: { backgroundColor: "#56BB7A" },
  current: { borderWidth: 2, borderColor: "#B9DC62", backgroundColor: D.panel }, pending: { backgroundColor: "#727575" },
});
