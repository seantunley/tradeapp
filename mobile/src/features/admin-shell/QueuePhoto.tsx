import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, View, type StyleProp, type ViewStyle } from "react-native";
import { subscribeAuthGeneration } from "@/src/context/authGeneration";
import { useCoverPicture } from "@/src/redesign/give/CoverPicture";

type QueueCar = { id: string; updated_at?: string | null; front_photo?: string | null; thumbnail_pending?: boolean };

const KEEP = 200; // photos kept while the admin scrolls back or the list refreshes, a few MB at most
const kept = new Map<string, string>();
subscribeAuthGeneration(() => kept.clear());

/** True while the element is on screen. Phones draw only the rows near it, so there a drawn row counts. */
function useOnScreen(ref: React.RefObject<View | null>) {
  const watch = Platform.OS === "web" && typeof IntersectionObserver !== "undefined";
  const [on, setOn] = useState(!watch);
  useEffect(() => {
    if (!watch || !ref.current) return;
    const seen = new IntersectionObserver((entries) => setOn(entries[entries.length - 1].isIntersecting));
    seen.observe(ref.current as unknown as Element);
    return () => seen.disconnect();
  }, [ref, watch]);
  return on;
}

/**
 * A car's photo in an admin queue. The whole-queue reads send no photos (#1459), so a row asks for its own once it is on
 * screen, twelve to a request. A row that came with its photo draws it as it is.
 */
export function QueuePhoto({ car, style, testID, children }: {
  car: QueueCar; style?: StyleProp<ViewStyle>; testID?: string; children: (uri: string | null) => React.ReactNode;
}) {
  const ref = useRef<View>(null);
  const on = useOnScreen(ref);
  const key = `${car.id}|${car.updated_at ?? ""}`;
  const known = car.front_photo ?? kept.get(key);
  const fetched = useCoverPicture(on ? car : undefined, known, "/api/admin/submissions/photos");
  const uri = known ?? fetched;
  useLayoutEffect(() => {
    if (!uri || !car.thumbnail_pending || kept.has(key)) return;
    kept.set(key, uri);
    if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  }, [car, key, uri]);
  return <View ref={ref} style={style} testID={testID}>{children(uri)}</View>;
}
