/**
 * One large photo out of a set, stepped through with arrows (#943). The photo on show stays until the next one has
 * loaded, so no empty block appears between two. `next` is fetched early: pass it only once the dealer points at or
 * presses an arrow, so opening a page still downloads one photo. Photos already seen stay ready while it is open.
 */
import React, { useState } from "react";
import { Image, StyleSheet, type ImageProps } from "react-native";

type Mode = ImageProps["resizeMode"];

/** The photo one step on from `at`, once an arrow has been used (`step` 0: none yet). */
export function photoAhead(uris: (string | null | undefined)[], at: number, step: number): string | undefined {
  return step ? uris[(at + step + uris.length) % uris.length] ?? undefined : undefined;
}

export function PhotoStage({ photos, photo, next, label, resizeMode = "cover", onLoad, testID }: {
  /** This vehicle's photos: one kept from before is only ever shown while it is still in this list. */
  photos: (string | null | undefined)[]; photo?: string | null; next?: string; label?: string;
  resizeMode?: Mode | ((uri: string) => Mode); onLoad?: (uri: string) => void; testID?: string;
}) {
  const [asked, setAsked] = useState<string[]>([]);
  const [done, setDone] = useState<string[]>([]); // loaded, or failed: a broken photo never leaves another in its place
  const [last, setLast] = useState<string | null>(null);

  const fresh = [photo, next].filter((uri): uri is string => !!uri && !asked.includes(uri));
  if (fresh.length) setAsked([...asked, ...new Set(fresh)]);
  if (photo && photo !== last && done.includes(photo)) setLast(photo);

  const shown = photo && !done.includes(photo) && last && photos.includes(last) ? last : photo;
  return <>
    {asked.filter(uri => photos.includes(uri)).map(uri => (
      <Image key={uri} source={{ uri }} fadeDuration={0} style={[StyleSheet.absoluteFill, { opacity: uri === shown ? 1 : 0 }]}
        resizeMode={typeof resizeMode === "function" ? resizeMode(uri) : resizeMode}
        onLoad={() => { setDone(known => known.includes(uri) ? known : [...known, uri]); onLoad?.(uri); }}
        onError={() => setDone(known => known.includes(uri) ? known : [...known, uri])}
        {...(uri === photo ? { accessibilityLabel: label, testID } : { "aria-hidden": true })} />
    ))}
  </>;
}
