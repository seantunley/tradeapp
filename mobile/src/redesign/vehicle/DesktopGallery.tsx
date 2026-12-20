import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Maximize from "lucide-react-native/icons/maximize";
import ImageOff from "lucide-react-native/icons/image-off";
import Check from "lucide-react-native/icons/check";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { submissionTimeline } from "./desktopModel";
import { PhotoStage, photoAhead, type StageState } from "../PhotoStage";
import { Sheet } from "../Sheet";
import { Btn } from "../ui";
import { D, ds } from "./desktopStyles";
export const photoList = (sub: any) => PHOTO_ORDER.map(p => resolvePhoto(sub?.photos, p.key, p.fallback)).filter(Boolean) as string[];
export function DesktopGallery({ sub }: { sub: any }) {
  const [expanded, setExpanded] = useState(false);
  const photos = PHOTO_ORDER.map(p => ({ ...p, uri: resolvePhoto(sub?.photos, p.key, p.fallback) })).filter(p => !!p.uri);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const index = Math.max(0, photos.findIndex(p => p.key === selectedKey));
  const current = photos[index];
  const [ahead, setAhead] = useState(0); // the arrow last pointed at or pressed
  const [stepped, setStepped] = useState(false);
  // The photo block and the enlarged window each load their own copy, so each says what it has on show.
  const [hero, setHero] = useState<StageState>("ready");
  const [large, setLarge] = useState<StageState>("ready");
  const uris = photos.map(p => p.uri);
  const stage = { photos: uris, photo: current?.uri, ...photoAhead(uris, index, ahead, stepped), label: current?.label };
  const move = (step: number) => { setStepped(true); setAhead(step); if (photos.length) setSelectedKey(photos[(index + step + photos.length) % photos.length].key); };
  return <>
    <View style={s.gallery} testID="vehicle-gallery">
      {/* The photo fills the block as a hero; arrows on it move between photos (#874). */}
      {current ? <View style={s.hero}>
        <PhotoStage {...stage} visible={!expanded} onState={setHero} />
        {hero === "failed" ? null : <>
          <Pressable testID="vehicle-hero" onPress={() => setExpanded(true)} accessibilityRole="button"
            accessibilityLabel={hero === "loading" ? "Enlarge photo" : `Enlarge ${current.label} photo`} style={StyleSheet.absoluteFill} />
          <View style={s.expand} pointerEvents="none"><Maximize size={18} color={D.text} /></View>
        </>}
        {photos.length > 1 ? <>
          <Pressable accessibilityRole="button" accessibilityLabel="Previous photo" onHoverIn={() => setAhead(-1)} onPress={() => move(-1)} style={[s.arrow, { left: 10 }]}><ChevronLeft size={26} color={D.text} /></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Next photo" onHoverIn={() => setAhead(1)} onPress={() => move(1)} style={[s.arrow, { right: 10 }]}><ChevronRight size={26} color={D.text} /></Pressable>
        </> : null}
        <View style={s.count} pointerEvents="none"><Text style={s.countText}>{hero === "loading" ? `Loading ${current.label}…` : photos.length > 1 ? `${current.label} · ${index + 1} / ${photos.length}` : current.label}</Text></View>
      </View> : <View style={[s.hero, s.empty]}><ImageOff size={28} color={D.muted} /><Text style={ds.text}>No vehicle photos yet</Text></View>}
    </View>
    <Sheet open={expanded} onClose={() => setExpanded(false)} title={!current ? "Vehicle photo" : large === "loading" ? `Loading ${current.label}…` : current.label} width={1000} testID="photos-sheet" actions={<><Btn small label="Previous photo" disabled={photos.length < 2} onPress={() => move(-1)} /><Btn small label="Next photo" disabled={photos.length < 2} onPress={() => move(1)} /><Btn small label="Close" onPress={() => setExpanded(false)} /></>}>
      {current ? <View style={{ width: "100%", aspectRatio: 16 / 9 }}><PhotoStage {...stage} visible={expanded} resizeMode="contain" onState={setLarge} /></View> : null}
      <Text style={[ds.small, { textAlign: "center" }]}>{large === "loading" ? "Loading…" : `${index + 1} / ${photos.length}`}</Text>
    </Sheet>
  </>;
}
/** The valuation timeline; `bare` sits it open inside the desktop details block (#1101) instead of its own panel. */
export function DesktopTimeline({ sub, now, bare, headingStyle }: { sub: any; now: number; bare?: boolean; headingStyle?: any }) {
  return <View style={bare ? null : [ds.panel, s.timeline]} testID="submission-timeline">
    <Text accessibilityRole="header" style={headingStyle ?? ds.heading}>Valuation timeline</Text>
    <View accessibilityRole="list" style={{ marginTop: 10 }}>
      {submissionTimeline(sub, now).map((step, i) => <View key={step.label} role="listitem" style={s.step} accessibilityLabel={`${step.label}: ${step.detail}`}>
        {i < 3 ? <View style={[s.connector, step.complete && { backgroundColor: "#4C9A63" }]} /> : null}
        <View style={[s.dot, step.complete ? s.done : step.current ? s.current : s.pending]}>{step.complete ? <Check size={13} color="#102418" /> : <Text style={[ds.small, { color: step.current ? D.green : "#17191A", fontWeight: "700" }]}>{i + 1}</Text>}</View>
        <View style={{ flex: 1, minWidth: 0 }}><Text style={[ds.text, { fontSize: 13, lineHeight: 17, fontWeight: "600", color: !step.current && !step.complete ? "#A0A0A0" : D.text }]}>{step.label}</Text><Text style={ds.small}>{step.detail}</Text></View>
      </View>)}
    </View>
  </View>;
}
const s = StyleSheet.create({
  gallery: { flexGrow: 1, minWidth: 0, backgroundColor: D.bg, borderTopLeftRadius: 9, borderTopRightRadius: 9, overflow: "hidden" },
  hero: { flexGrow: 1, width: "100%", aspectRatio: 1.9, minHeight: 240, backgroundColor: "#202426", overflow: "hidden" },
  count: { position: "absolute", left: 10, bottom: 10, backgroundColor: "rgba(0,0,0,.6)", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  countText: { color: D.text, fontSize: 12, fontWeight: "600" },
  empty: { alignItems: "center", justifyContent: "center", gap: 8 },
  expand: { position: "absolute", top: 8, right: 8, backgroundColor: "rgba(0,0,0,.6)", padding: 5, borderWidth: 1, borderColor: "#777", borderRadius: 6 },
  arrow: { position: "absolute", top: "50%", marginTop: -22, width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,.55)" },
  timeline: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 5 },
  step: { flexDirection: "row", gap: 10, minHeight: 43, paddingBottom: 8, position: "relative" },
  connector: { position: "absolute", top: 19, bottom: 0, left: 9, width: 2, backgroundColor: "#454A46" },
  dot: { width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" }, done: { backgroundColor: "#56BB7A" },
  current: { borderWidth: 2, borderColor: "#B9DC62", backgroundColor: D.panel }, pending: { backgroundColor: "#727575" },
});
