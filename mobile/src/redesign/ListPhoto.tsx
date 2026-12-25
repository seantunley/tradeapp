/**
 * A car's photo in a list whose rows came without photos (#1459). The row is drawn at once, and asks for its photo when
 * it is on screen (on a phone, near it), twelve to a request (useCoverPicture). A row that came with its photo draws it as it is.
 */
import React, { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dimensions, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { subscribeAuthGeneration } from "@/src/context/authGeneration";
import { useCoverPicture } from "./give/CoverPicture";
import { EveryRowDrawn, waitingPhotos } from "./ScrollRegion";

export type PhotoCar = {
  id: string; updated_at?: string | null; front_photo?: string | null; thumbnail_pending?: boolean;
  thumbnail_rev?: string | null; // changes when the server makes the list photo again, which leaves updated_at alone
  photo_path?: string; // photosFrom: a list that isn't the dealer's own
};

const KEEP = 200; // photos kept while the person scrolls back or the list refreshes, a few MB at most
const kept = new Map<string, string>();
subscribeAuthGeneration(() => kept.clear());

/** True while the element is on screen or, on a phone, within half a screen of it. In a FlatList a drawn row counts. */
export function useOnScreen(ref: React.RefObject<View | null>, done: boolean) {
  const watch = Platform.OS === "web" && typeof IntersectionObserver !== "undefined";
  const measure = useContext(EveryRowDrawn) && Platform.OS !== "web";
  const [on, setOn] = useState(!watch && !measure);
  useEffect(() => {
    if (!watch || !ref.current) return;
    const seen = new IntersectionObserver((entries) => setOn(entries[entries.length - 1].isIntersecting));
    seen.observe(ref.current as unknown as Element);
    return () => seen.disconnect();
  }, [ref, watch]);
  useEffect(() => {
    if (!measure || done) return;
    // ponytail: every row still waiting measures itself on each scroll. React Native's own IntersectionObserver can
    // replace this once a release has it on by default (0.86 doesn't).
    const look = () => ref.current?.measureInWindow((_x, y, _width, height) => {
      const screen = Dimensions.get("window").height;
      setOn(height > 0 && y < screen * 1.5 && y + height > -screen / 2);
    });
    waitingPhotos.add(look);
    look();
    return () => { waitingPhotos.delete(look); };
  }, [ref, measure, done]);
  return on;
}

/** `path`: the photo read this list's reader may use. */
export function RowPhoto({ car, path, style, testID, children }: {
  car: PhotoCar; path: string; style?: StyleProp<ViewStyle>; testID?: string; children: (uri: string | null) => React.ReactNode;
}) {
  const ref = useRef<View>(null);
  const key = `${path}|${car.id}|${car.updated_at ?? ""}|${car.thumbnail_rev ?? ""}`;
  const known = car.front_photo ?? kept.get(key);
  const on = useOnScreen(ref, !!known);
  const fetched = useCoverPicture(on ? car : undefined, known, path);
  const uri = known ?? fetched;
  useLayoutEffect(() => {
    if (!uri || !car.thumbnail_pending || kept.has(key)) return;
    kept.set(key, uri);
    if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  }, [car, key, uri]);
  return <View ref={ref} style={style} testID={testID}>{children(uri)}</View>;
}

/** What a dealer's own list row has to draw: its photo, or the car whose photo is still to come. */
export type ListPicture = string | PhotoCar | null | undefined;

export const listPicture = (car: Record<string, any>): ListPicture =>
  car.front_photo ?? car.thumbnail ?? (car.thumbnail_pending ? car as PhotoCar : null);

export const GIVEN_PHOTOS = "/api/cover/given/photos"; // cars this dealer gave a cover on, whatever became of it

/** The rows, each knowing the read that may answer with its photo. A dealer's own cars need no path. */
export const photosFrom = <T extends object>(path: string, rows: T[] = []): T[] => rows.map(row => ({ ...row, photo_path: path }));

/** Fills the row's photo frame, as the picture inside it does. */
export function ListPhoto({ photo, children }: { photo: ListPicture; children: (uri: string | null) => React.ReactNode }) {
  if (!photo || typeof photo === "string") return <>{children(photo || null)}</>;
  return <RowPhoto car={photo} path={photo.photo_path ?? "/api/submissions/photos"} testID={`list-photo-${photo.id}`}
    style={[StyleSheet.absoluteFill, s.frame]}>{children}</RowPhoto>;
}

const s = StyleSheet.create({ frame: { alignItems: "center", justifyContent: "center" } });
