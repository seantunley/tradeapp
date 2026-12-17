import Maximize from "lucide-react-native/icons/maximize";
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { PhotoStage, photoAhead, type StageState } from "../PhotoStage";
import { Sheet } from "../Sheet";
import { C, vehicleColors as V } from "../tokens";

export function SharedGallery({ photos, desk, active }: {
  photos?: Record<string, string>; desk: boolean; active: boolean;
}) {
  const list = PHOTO_ORDER.map(p => ({ label: p.label, uri: resolvePhoto(photos, p.key, p.fallback) })).filter(p => p.uri);
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [direction, setDirection] = useState(0);
  const [large, setLarge] = useState<StageState>("ready");
  const [ready, setReady] = useState(false);
  const [stage, setStage] = useState<StageState>("ready");
  const { width, height } = useWindowDimensions();
  const current = list[index];
  if (!current) return <View style={[s.empty, { height: desk ? 224 : 144 }]}>
    <NavIcon name="gallery" color={C.sand} size={28} /><Text style={s.label}>No photos supplied</Text>
  </View>;

  const uris = list.map(p => p.uri);
  const count = `${index + 1} / ${list.length}`;
  const side = desk && list.length > 1;
  // Desktop shows two alternative angles. The viewer steps through every supplied angle.
  const previews = side ? Array.from(new Set([Math.min(2, list.length - 1), list.length - 1, 0, 1]))
    .filter(n => n !== index).slice(0, 2) : list.map((_, i) => i);
  const step = (d: number) => {
    setDirection(d);
    setIndex(i => (i + d + list.length) % list.length);
  };
  return <>
    <View style={{ gap: 7, flexDirection: desk ? "row" : "column" }}>
      <View style={[s.hero, desk ? { flex: 1, height: Math.min(540, width * 0.29) } : { height: Math.min(420, (width - 36) / 1.52) }]}>
        <PhotoStage visible={active && !expanded} photos={uris} photo={current.uri} label={current.label} onLoad={() => setReady(true)} onState={setStage} />
        {stage !== "failed" ? (
          <Pressable style={s.enlarge} onPress={() => setExpanded(true)} accessibilityRole="button"
            accessibilityLabel={stage === "loading" ? "Enlarge photo" : `Enlarge photo, ${current.label}`} testID="share-enlarge">
            <View style={s.badge}><NavIcon name="gallery" color={C.white} /><Text style={s.label}>{stage === "loading" ? "Loading…" : count}</Text></View>
            <View style={s.badge}><Maximize color={C.white} size={18} /></View>
          </Pressable>
        ) : null}
      </View>
      {list.length > 1 ? (
        <View style={[s.rail, desk && { flexDirection: "column", width: "31%", height: "auto" }]}>
          {previews.map((n, i) => (
            <Pressable key={list[n].label} style={[s.thumb, !desk && index === n && s.selected]}
              accessibilityLabel={list[n].label} accessibilityRole="button" accessibilityState={{ selected: n === index }}
              onPress={() => { setIndex(n); if (desk) setExpanded(true); }} testID={`share-photo-${n}`}>
              {ready || stage === "failed" ? <Image source={{ uri: uris[n] }} style={StyleSheet.absoluteFill} /> :
                <NavIcon name="gallery" color={C.sand} />}
              {desk && i === previews.length - 1 ? <View style={[s.badge, s.all]}>
                <NavIcon name="gallery" color={C.white} /><Text style={s.label}>All {list.length} photos</Text>
              </View> : null}
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
    {/* Sheet is a portal. Removing it during the status check keeps the photo inside the same privacy boundary. */}
    {active && expanded ? (
      <Sheet title={large === "loading" ? "Loading…" : `${current.label} · ${count}`} width={980} open onClose={() => { setExpanded(false); setLarge("ready"); setDirection(0); }} testID="share-viewer">
        <View style={{ height: height * 0.58 }}>
          <PhotoStage {...photoAhead(uris, index, direction, !!direction)} onState={setLarge} photos={uris} photo={current.uri} label={current.label} resizeMode="contain" />
        </View>
        {list.length > 1 ? <View style={s.controls}>
          {([-1, 1] as const).map(d => <Pressable key={d} accessibilityRole="button" style={s.step}
            accessibilityLabel={d === 1 ? "Next photo" : "Previous photo"} onPress={() => step(d)}>
            <NavIcon name={d === 1 ? "chevron" : "back"} size={22} color={C.white} />
          </Pressable>)}
        </View> : null}
      </Sheet>
    ) : null}
  </>;
}

const s = StyleSheet.create({
  empty: { backgroundColor: C.ink, alignItems: "center", justifyContent: "center", gap: 10, borderRadius: 14 },
  hero: { backgroundColor: C.ink, borderRadius: 13, overflow: "hidden" },
  enlarge: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", padding: 12 },
  badge: { flexDirection: "row", gap: 6, alignItems: "center", borderRadius: 8, backgroundColor: "#0C0E10CB", paddingHorizontal: 10, paddingVertical: 6 },
  label: { ...TYPE.textXs, color: C.white },
  rail: { height: 48, flexDirection: "row", gap: 6 },
  thumb: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: C.slate, overflow: "hidden", borderRadius: 8 },
  selected: { borderWidth: 2, borderColor: V.badge.green },
  all: { position: "absolute", bottom: 10, right: 10 },
  controls: { flexDirection: "row", justifyContent: "space-between", marginTop: 8 },
  step: { width: 48, height: 44, backgroundColor: V.button, justifyContent: "center", alignItems: "center", borderRadius: 14 },
});
