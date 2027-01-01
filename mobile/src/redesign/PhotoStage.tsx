/**
 * One large photo out of a set, stepped through with arrows (#943). The photo on show stays until the next one has
 * loaded, so no empty block appears between two. Only this vehicle's display slots stay mounted.
 * A phone can request one neighbour with the visible image and a second after the first step.
 *
 * A photo is always named for what is on screen, never for what was asked for: `onState` says "loading" while another
 * photo still stands in, so the screen's own caption can say so too. A photo that fails says so and offers Try again;
 * choosing it again asks once more. Nothing retries by itself.
 */
import React, { useLayoutEffect, useState } from "react";
import { Image, Platform, StyleSheet, Text, View, type ImageProps } from "react-native";

import { usePhotoWait } from "@/src/utils/usePhotoWait";
import { frugal, photoPlan, type PhotoNetwork } from "./photoPlan";
import { TYPE } from "./fonts";
import { C } from "./tokens";
import { Btn } from "./ui";

type Mode = ImageProps["resizeMode"];
/** ready: the chosen photo is on show (or is the first to load). loading: an earlier one still is. failed: none is. */
export type StageState = "ready" | "loading" | "failed";

const without = (list: string[], uri: string) => list.filter(known => known !== uri);
const including = (list: string[], uri: string) => (list.includes(uri) ? list : [...list, uri]);

const connection = () => Platform.OS === "web" && typeof navigator !== "undefined"
  ? (navigator as Navigator & { connection?: PhotoNetwork }).connection : undefined;
/** True on a connection that saves data: only the chosen photo is worth its bytes. */
export const savesData = () => frugal(connection());

/** Hover warms one. A completed step allows the faster two-photo window. */
export function photoAhead(uris: (string | null | undefined)[], at: number, direction: number, stepped: boolean, warmFirst = false, phone = false) {
  const web = Platform.OS === "web" && typeof navigator !== "undefined";
  return photoPlan(uris, at, direction, stepped, web, connection(), warmFirst, phone);
}

export function PhotoFailed({ onRetry }: { onRetry: () => void }) {
  return <View style={[StyleSheet.absoluteFill, s.failed]} testID="photo-failed">
    <Text accessibilityLiveRegion="polite" style={[TYPE.textSm, { color: C.sand }]}>This photo didn’t load.</Text>
    <Btn small kind="graphite" label="Try again" onPress={onRetry} testID="photo-retry" />
  </View>;
}

export function PhotoStage({ photos, photo, next, later, visible = true, poster, posterMode = "contain", pendingCue, label, resizeMode = "cover", onLoad, onState, onPrevious, testID, renderCounter }: {
  /** This vehicle's photos: one kept from before is only ever shown while it is still in this list. */
  photos: (string | null | undefined)[]; photo?: string | null; next?: string; later?: string; visible?: boolean; label?: string;
  /** The opening's inline thumbnail bridges the first decode, even if the user steps early. */
  poster?: string | null; posterMode?: Mode;
  pendingCue?: React.ReactNode;
  onPrevious?: (uri?: string) => void;
  renderCounter?: (previous?: string) => React.ReactNode;
  resizeMode?: Mode | ((uri: string) => Mode); onLoad?: (uri: string, width?: number, height?: number) => void; onState?: (state: StageState) => void; testID?: string;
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
  const ready = !!photo && loaded.includes(photo);
  const fresh = (visible ? [photo, next, ready ? later : undefined] : []).filter((uri): uri is string =>
    !!uri && photos.includes(uri) && !asked.includes(uri));
  // A refreshed grant or different vehicle must load anew. Do not keep old signed links or readiness.
  const keep = (uri: string) => photos.includes(uri);
  const held = asked.filter(keep);
  if (held.length !== asked.length || fresh.length) setAsked([...held, ...new Set(fresh)]);
  if (loaded.some(uri => !keep(uri))) setLoaded(loaded.filter(keep));
  if (failed.some(uri => !keep(uri))) setFailed(failed.filter(keep));
  if (last && !keep(last.uri)) setLast(null);
  if (Object.keys(tries).some(uri => !keep(uri))) setTries(Object.fromEntries(Object.entries(tries).filter(([uri]) => keep(uri))));
  if (visible && photo !== chosen) {
    setChosen(photo);
    if (photo && failed.includes(photo)) retry(photo); // it failed while fetched ahead, or on an earlier visit
  }
  if (photo && keep(photo) && ready && (last?.uri !== photo || last.label !== label)) setLast({ uri: photo, label });

  const broken = !!photo && failed.includes(photo);
  usePhotoWait(visible ? photo : null, ready, broken, photo ? tries[photo] ?? 0 : 0);
  const standIn = photo && !broken && !loaded.includes(photo) && last && last.uri !== photo && photos.includes(last.uri) ? last : null;
  const preview = !ready && !broken && !standIn && photo && keep(photo) && poster ? poster : null;
  const shown = standIn?.uri ?? photo;
  const previous = standIn?.uri ?? (preview && photos[0] !== photo ? photos[0] ?? undefined : undefined);
  const state: StageState = broken ? "failed" : previous ? "loading" : "ready";
  useLayoutEffect(() => { onPrevious?.(previous); }, [previous, onPrevious]);
  useLayoutEffect(() => { onState?.(state); }, [state, onState]); // before paint: the caption never names the wrong photo

  return <>
    {preview ? <Image source={{ uri: preview }} defaultSource={{ uri: preview }} resizeMode={posterMode} fadeDuration={0}
      accessibilityLabel={photo === photos[0] && label ? label : "Vehicle thumbnail"} style={StyleSheet.absoluteFill} testID="gallery-opening-thumbnail" /> : null}
    {asked.filter(uri => photos.includes(uri) && !failed.includes(uri)).map(uri => {
      const key = `${uri}#${tries[uri] ?? 0}`;
      const active = !preview && uri === shown;
      const name = standIn ? standIn.label : label;
      const mode = typeof resizeMode === "function" ? resizeMode(uri) : resizeMode;
      const loadedImage = (width?: number, height?: number) => {
        setLoaded(known => including(known, uri));
        onLoad?.(uri, width, height);
      };
      const fail = () => setFailed(known => including(known, uri));
      // One browser element owns fetch, dimensions and display. Keep the selected
      // image ahead of speculative neighbours even while a poster is visible.
      if (Platform.OS === "web" && typeof document !== "undefined" && (mode === "contain" || mode === "cover")) {
        return <img key={key} src={uri} fetchPriority={uri === photo ? "high" : "low"} draggable={false}
          alt={active ? name ?? "" : ""} aria-hidden={!active} data-testid={active ? testID : undefined}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none",
            objectFit: mode, opacity: active ? 1 : 0 }}
          onLoad={event => loadedImage(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)} onError={fail} />;
      }
      return <Image key={key} source={{ uri }} fadeDuration={0} style={[StyleSheet.absoluteFill, { opacity: active ? 1 : 0 }]}
        resizeMode={mode} onLoad={event => loadedImage(event?.nativeEvent?.source?.width, event?.nativeEvent?.source?.height)}
        onError={fail} {...(active ? { accessibilityLabel: name, testID } : { "aria-hidden": true })} />;
    })}
    {visible && broken ? <PhotoFailed onRetry={() => retry(photo)} /> : null}
    {renderCounter?.(previous)}
    {visible && photo && keep(photo) && !ready && !broken ? pendingCue : null}
  </>;
}

const s = StyleSheet.create({
  failed: { alignItems: "center", justifyContent: "center", gap: 8 },
});
