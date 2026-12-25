/** The photos on both desktop car pages: the whole car in one large photo, every other photo under it (owner, 25 Dec 2026,
 *  #1530, replacing the single photo of #874), and the enlarged window. */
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
import { PhotoStage, photoAhead, savesData, type StageState } from "../PhotoStage";
import { Sheet } from "../Sheet";
import { body } from "../fonts";
import { CONTROL } from "../tokens";
import { Btn } from "../ui";
import { Lines } from "./detailDesktop";
import { D, ds } from "./desktopStyles";

/** The block is 3 to 2. A photo near that shape fills it; a tall or very wide one is shown whole. */
const SHAPE = 3 / 2;
const fits = (ratio?: number) => !ratio || Math.abs(ratio / SHAPE - 1) < 0.12;

export function DesktopGallery({ sub, testID = "vehicle-gallery" }: { sub: any; testID?: string }) {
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
  const [ratios, setRatios] = useState<Record<string, number>>({});
  // The small photos wait for the large one, and stay names on a connection that saves data.
  const [opened, setOpened] = useState(false);
  const uris = photos.map(p => p.uri);
  const stage = { photos: uris, photo: current?.uri, ...photoAhead(uris, index, ahead, stepped), label: current?.label };
  const move = (step: number) => { setStepped(true); setAhead(step); if (photos.length) setSelectedKey(photos[(index + step + photos.length) % photos.length].key); };
  const loaded = (uri: string, width?: number, height?: number) => {
    setOpened(true);
    if (width && height) setRatios(known => known[uri] ? known : { ...known, [uri]: width / height });
  };
  const place = `${index + 1} of ${photos.length}`;
  return <>
    <View style={[ds.panel, s.gallery]} testID={testID}>
      {current ? <View style={s.hero}>
        <PhotoStage {...stage} visible={!expanded} onState={setHero} onLoad={loaded} resizeMode={uri => fits(ratios[uri]) ? "cover" : "contain"} />
        {hero === "failed" ? null : <>
          <Pressable testID="vehicle-hero" onPress={() => setExpanded(true)} accessibilityRole="button"
            accessibilityLabel={hero === "loading" ? "Enlarge photo" : `Enlarge ${current.label} photo`} style={StyleSheet.absoluteFill} />
          <View style={[s.over, s.expand]} pointerEvents="none"><Maximize size={18} color={D.text} /></View>
        </>}
        {photos.length > 1 ? <>
          <Pressable accessibilityRole="button" accessibilityLabel="Previous photo" onHoverIn={() => setAhead(-1)} onPress={() => move(-1)} style={[s.over, s.arrow, { left: 12 }]}><ChevronLeft size={20} color={D.text} /></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Next photo" onHoverIn={() => setAhead(1)} onPress={() => move(1)} style={[s.over, s.arrow, { right: 12 }]}><ChevronRight size={20} color={D.text} /></Pressable>
        </> : null}
      </View> : <View style={[s.hero, s.empty]}><ImageOff size={28} color={D.muted} /><Text style={ds.text}>No vehicle photos yet</Text></View>}
      {current ? <View style={s.strip}>
        {photos.length > 1 ? photos.map((p, i) => <Pressable key={p.key} testID={`vehicle-thumb-${p.key}`} accessibilityRole="button"
          accessibilityLabel={`Show ${p.label} photo`} accessibilityState={{ selected: i === index }} aria-current={i === index}
          onPress={() => { setAhead(0); setSelectedKey(p.key); }} style={[s.thumb, i === index && s.chosen]}>
          <Text style={s.thumbName}>{p.label}</Text>
          {opened && !savesData() ? <Image source={{ uri: p.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" aria-hidden testID="vehicle-thumb-photo" /> : null}
        </Pressable>) : null}
        <View style={s.caption}>
          <Text style={ds.value}>{hero === "loading" ? `Loading ${current.label}…` : current.label}</Text>
          {photos.length > 1 ? <Text style={ds.label}>{place}</Text> : null}
        </View>
      </View> : null}
    </View>
    <Sheet open={expanded} onClose={() => setExpanded(false)} title={!current ? "Vehicle photo" : large === "loading" ? `Loading ${current.label}…` : current.label} width={1000} testID="photos-sheet" actions={<><Btn small label="Previous photo" disabled={photos.length < 2} onPress={() => move(-1)} /><Btn small label="Next photo" disabled={photos.length < 2} onPress={() => move(1)} /><Btn small label="Close" onPress={() => setExpanded(false)} /></>}>
      {current ? <View style={{ width: "100%", aspectRatio: 16 / 9 }}><PhotoStage {...stage} visible={expanded} resizeMode="contain" onState={setLarge} /></View> : null}
      <Text style={[ds.small, { textAlign: "center" }]}>{large === "loading" ? "Loading…" : `${index + 1} / ${photos.length}`}</Text>
    </Sheet>
  </>;
}

/** The valuation timeline's four steps, each with its date. */
export function DesktopTimeline({ sub, now }: { sub: any; now: number }) {
  return <View style={s.timeline} accessibilityRole="list" testID="submission-timeline">
    <Lines fill>
      {submissionTimeline(sub, now).map((step, i) => <View key={step.label} role="listitem" style={s.step} accessibilityLabel={`${step.label}: ${step.detail}`}>
        <View style={[s.dot, step.complete ? s.done : step.current ? s.current : s.pending]}>
          {step.complete ? <Check size={13} strokeWidth={3} color={CONTROL.selectedText} /> : <Text style={[s.number, step.current && { color: D.lime }]}>{i + 1}</Text>}
        </View>
        <Text style={[ds.value, s.stepName, !step.current && !step.complete && { color: D.muted }]}>{step.label}</Text>
        <Text style={[ds.label, step.current && { color: D.lime }]}>{step.detail}</Text>
      </View>)}
    </Lines>
  </View>;
}

const s = StyleSheet.create({
  gallery: { flexGrow: 1, overflow: "hidden" },
  hero: { width: "100%", aspectRatio: SHAPE, backgroundColor: "#202426", overflow: "hidden" },
  empty: { alignItems: "center", justifyContent: "center", gap: 8 },
  over: { position: "absolute", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255,255,255,.28)", backgroundColor: "rgba(10,10,10,.66)" },
  expand: { top: 12, right: 12, width: 36, height: 36, borderRadius: 8 },
  arrow: { top: "50%", marginTop: -22, width: 44, height: 44, borderRadius: 22 },
  // Up to four take a sixth of the row each; five or six share what the caption leaves.
  strip: { flexDirection: "row", alignItems: "center", gap: 8, padding: 8 },
  thumb: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, maxWidth: "15.6%", aspectRatio: SHAPE, borderRadius: 7, borderWidth: 2, borderColor: "transparent",
    overflow: "hidden", backgroundColor: "#202426", alignItems: "center", justifyContent: "center" },
  chosen: { borderColor: D.green },
  thumbName: { ...body(500), fontSize: 10, lineHeight: 12, color: D.muted, textAlign: "center" },
  caption: { minWidth: 104, flexShrink: 0, marginLeft: "auto", paddingRight: 4, alignItems: "flex-end" },
  timeline: { flexGrow: 1, paddingVertical: 3 },
  step: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 31 },
  stepName: { flex: 1, minWidth: 0 },
  dot: { width: 20, height: 20, flexShrink: 0, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  done: { backgroundColor: D.green },
  current: { borderWidth: 2, borderColor: D.lime },
  pending: { borderWidth: 1, borderColor: CONTROL.edge },
  number: { ...body(700), fontSize: 11, lineHeight: 13, color: D.muted },
});
