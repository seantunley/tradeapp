/**
 * One large photo out of a set, stepped through with arrows (#943). The photo on show stays until the next one has
 * loaded, so no empty block appears between two. `next` is fetched early: pass it only once the dealer points at or
 * presses an arrow, so opening a page still downloads one photo. Photos already seen stay ready while it is open.
 *
 * A photo is always named for what is on screen, never for what was asked for: `onState` says "loading" while another
 * photo still stands in, so the screen's own caption can say so too. A photo that fails says so and offers Try again;
 * choosing it again asks once more. Nothing retries by itself.
 */
import React, { useEffect, useLayoutEffect, useState } from "react";
import { Image, StyleSheet, Text, View, type ImageProps } from "react-native";

import { TYPE } from "./fonts";
import { C } from "./tokens";
import { Btn } from "./ui";

type Mode = ImageProps["resizeMode"];
/** ready: the chosen photo is on show (or is the first to load). loading: an earlier one still is. failed: none is. */
export type StageState = "ready" | "loading" | "failed";

const without = (list: string[], uri: string) => list.filter(known => known !== uri);
const including = (list: string[], uri: string) => (list.includes(uri) ? list : [...list, uri]);

/** The photo one step on from `at`, once an arrow has been used (`step` 0: none yet). */
export function photoAhead(uris: (string | null | undefined)[], at: number, step: number): string | undefined {
  return step ? uris[(at + step + uris.length) % uris.length] ?? undefined : undefined;
}

export function PhotoFailed({ onRetry }: { onRetry: () => void }) {
  return <View style={[StyleSheet.absoluteFill, s.failed]} testID="photo-failed">
    <Text accessibilityLiveRegion="polite" style={[TYPE.textSm, { color: C.sand }]}>This photo didn’t load.</Text>
    <Btn small kind="graphite" label="Try again" onPress={onRetry} testID="photo-retry" />
  </View>;
}

/** Which view the photo shows, bottom right on the photo itself (#1036). */
export function PhotoName({ name, inset }: { name: string; inset?: { right: number; bottom: number } }) {
  return <Text numberOfLines={1} pointerEvents="none" style={[s.name, inset]} testID="photo-name">{name}</Text>;
}

/** The name on a photo shown whole ("contain"): at the photo's own corner, not in the empty band beside it. */
function NameOnWhole({ uri, name }: { uri: string; name: string }) {
  const [frame, setFrame] = useState({ w: 0, h: 0 });
  const [ratio, setRatio] = useState<{ uri: string; value: number } | null>(null);
  useEffect(() => {
    let live = true;
    // The copy already on screen, so nothing more is downloaded. (The load event has lost its size in a browser, #877.)
    Image.getSize(uri, (w, h) => { if (live && h) setRatio({ uri, value: w / h }); }, () => {});
    return () => { live = false; };
  }, [uri]);
  const r = ratio?.uri === uri ? ratio.value : 0;
  return <View style={StyleSheet.absoluteFill} pointerEvents="none" testID="photo-name-frame"
    onLayout={({ nativeEvent: { layout } }) => setFrame({ w: layout.width, h: layout.height })}>
    {r && frame.h ? <PhotoName name={name} inset={{
      right: 10 + Math.max(0, (frame.w - frame.h * r) / 2), bottom: 10 + Math.max(0, (frame.h - frame.w / r) / 2),
    }} /> : null}
  </View>;
}

export function PhotoStage({ photos, photo, next, label, name, resizeMode = "cover", onLoad, onState, testID }: {
  /** This vehicle's photos: one kept from before is only ever shown while it is still in this list. */
  photos: (string | null | undefined)[]; photo?: string | null; next?: string; label?: string;
  /** The view shown (Front, Rear...), drawn on the photo. */
  name?: string;
  resizeMode?: Mode | ((uri: string) => Mode); onLoad?: (uri: string) => void; onState?: (state: StageState) => void; testID?: string;
}) {
  const [asked, setAsked] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<string[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const [tries, setTries] = useState<Record<string, number>>({}); // a new try is a new image, so it is asked for again
  const [chosen, setChosen] = useState(photo);
  const [last, setLast] = useState<{ uri: string; label?: string; name?: string } | null>(null); // the last one shown, with its own name

  const retry = (uri: string) => {
    setFailed(known => without(known, uri));
    setTries(known => ({ ...known, [uri]: (known[uri] ?? 0) + 1 }));
  };
  const fresh = [photo, next].filter((uri): uri is string => !!uri && !asked.includes(uri));
  if (fresh.length) setAsked([...asked, ...new Set(fresh)]);
  if (photo !== chosen) {
    setChosen(photo);
    if (photo && failed.includes(photo)) retry(photo); // it failed while fetched ahead, or on an earlier visit
  }
  if (photo && loaded.includes(photo) && (last?.uri !== photo || last.label !== label || last.name !== name)) setLast({ uri: photo, label, name });

  const broken = !!photo && failed.includes(photo);
  const standIn = photo && !broken && !loaded.includes(photo) && last && last.uri !== photo && photos.includes(last.uri) ? last : null;
  const shown = standIn?.uri ?? photo;
  const shownName = standIn ? standIn.name : name;
  const state: StageState = broken ? "failed" : standIn ? "loading" : "ready";
  useLayoutEffect(() => { onState?.(state); }, [state, onState]); // before paint: the caption never names the wrong photo

  return <>
    {asked.filter(uri => photos.includes(uri) && !failed.includes(uri)).map(uri => (
      <Image key={`${uri}#${tries[uri] ?? 0}`} source={{ uri }} fadeDuration={0} style={[StyleSheet.absoluteFill, { opacity: uri === shown ? 1 : 0 }]}
        resizeMode={typeof resizeMode === "function" ? resizeMode(uri) : resizeMode}
        onLoad={() => { setLoaded(known => including(known, uri)); onLoad?.(uri); }}
        onError={() => setFailed(known => including(known, uri))}
        {...(uri === shown ? { accessibilityLabel: standIn ? standIn.label : label, testID } : { "aria-hidden": true })} />
    ))}
    {!shown || broken || !shownName ? null
      : (typeof resizeMode === "function" ? resizeMode(shown) : resizeMode) === "contain" ? <NameOnWhole uri={shown} name={shownName} />
        : <PhotoName name={shownName} />}
    {broken ? <PhotoFailed onRetry={() => retry(photo)} /> : null}
  </>;
}

const s = StyleSheet.create({
  failed: { alignItems: "center", justifyContent: "center", gap: 8 },
  name: { ...TYPE.textXs, position: "absolute", right: 10, bottom: 10, maxWidth: "70%", color: "#FFFFFF", backgroundColor: "rgba(10,10,10,0.65)",
    paddingVertical: 3, paddingHorizontal: 8, borderRadius: 6, overflow: "hidden" },
});
