/**
 * One large photo out of a set, stepped through with arrows (#943). The photo on show stays until the next one has
 * loaded, so no empty block appears between two. The caller selects one image to fetch ahead after an arrow
 * interaction or the first phone photo loads. Photos already seen stay ready while it is open.
 *
 * A photo is always named for what is on screen, never for what was asked for: `onState` says "loading" while another
 * photo still stands in, so the screen's own caption can say so too. A photo that fails says so and offers Try again;
 * choosing it again asks once more. Nothing retries by itself.
 */
import React, { useLayoutEffect, useState } from "react";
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

export function PhotoStage({ photos, photo, next, label, resizeMode = "cover", onLoad, onState, testID }: {
  /** This vehicle's photos: one kept from before is only ever shown while it is still in this list. */
  photos: (string | null | undefined)[]; photo?: string | null; next?: string; label?: string;
  resizeMode?: Mode | ((uri: string) => Mode); onLoad?: (uri: string, ratio?: number) => void; onState?: (state: StageState) => void; testID?: string;
}) {
  const [asked, setAsked] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<string[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const [tries, setTries] = useState<Record<string, number>>({}); // a new try is a new image, so it is asked for again
  const [chosen, setChosen] = useState(photo);
  const [last, setLast] = useState<{ uri: string; label?: string } | null>(null); // the last one shown, with its own name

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
  if (photo && loaded.includes(photo) && (last?.uri !== photo || last.label !== label)) setLast({ uri: photo, label });

  const broken = !!photo && failed.includes(photo);
  const standIn = photo && !broken && !loaded.includes(photo) && last && last.uri !== photo && photos.includes(last.uri) ? last : null;
  const shown = standIn?.uri ?? photo;
  const state: StageState = broken ? "failed" : standIn ? "loading" : "ready";
  useLayoutEffect(() => { onState?.(state); }, [state, onState]); // before paint: the caption never names the wrong photo

  return <>
    {asked.filter(uri => photos.includes(uri) && !failed.includes(uri)).map(uri => (
      <Image key={`${uri}#${tries[uri] ?? 0}`} source={{ uri }} fadeDuration={0} style={[StyleSheet.absoluteFill, { opacity: uri === shown ? 1 : 0 }]}
        resizeMode={typeof resizeMode === "function" ? resizeMode(uri) : resizeMode}
        onLoad={event => {
          setLoaded(known => including(known, uri));
          // React Native Web supplies the decoded image as the native load event's target.
          const image = (event?.nativeEvent as { target?: { naturalWidth?: number; naturalHeight?: number } })?.target;
          onLoad?.(uri, image?.naturalWidth && image.naturalHeight ? image.naturalWidth / image.naturalHeight : undefined);
        }}
        onError={() => setFailed(known => including(known, uri))}
        {...(uri === shown ? { accessibilityLabel: standIn ? standIn.label : label, testID } : { "aria-hidden": true })} />
    ))}
    {broken ? <PhotoFailed onRetry={() => retry(photo)} /> : null}
  </>;
}

const s = StyleSheet.create({
  failed: { alignItems: "center", justifyContent: "center", gap: 8 },
});
