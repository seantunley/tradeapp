/** Mounted cards request pictures together. Never cache a grant or use one scope's response in another. */
import React, { useEffect, useLayoutEffect, useState } from "react";
import { authGeneration } from "@/src/context/authGeneration";
import { readDealerList } from "../submissions/listThumbnails";
type GiveCar = Record<string, any>;

type Request = { id: string; path: string; generation: number; deliver: (image: string) => void; cancel?: () => void };
const pending = new Set<Request>();
const COVER = "/api/cover/thumbnails";

/** Other dealers' cars show image data only. A dealer's own cars and an admin's list (both end in /submissions/photos)
 *  also show an imported car's photo link: the server sends one only for an image host it trusts. */
const usable = (image: unknown, path: string): image is string => typeof image === "string" &&
  (image.startsWith("data:image/") || (path.endsWith("/submissions/photos") && image.startsWith("https://")));
let running = 0;

async function flush() {
  if (!pending.size || running >= 2) return;
  const generation = authGeneration();
  const ids = new Set<string>();
  const group = new Set<Request>();
  let path: string | undefined;
  for (const request of pending) {
    if (request.generation !== generation) { pending.delete(request); continue; }
    path ??= request.path;
    if (request.path !== path || (ids.size === 12 && !ids.has(request.id))) continue;
    pending.delete(request);
    ids.add(request.id);
    group.add(request);
  }
  if (!path) return; // nobody was waiting
  running++;
  const controller = new AbortController();
  for (const request of group) request.cancel = () => {
    group.delete(request);
    if (!group.size) controller.abort();
  };
  try {
    const query = [...ids].map(id => "ids=" + encodeURIComponent(id)).join("&");
    const result = await readDealerList(path + "?" + query, "thumbnail", controller.signal);
    if (generation !== authGeneration()) return;
    for (const row of result?.submissions ?? []) {
      if (!usable(row.thumbnail, path)) continue;
      for (const request of group) if (request.id === row.id) request.deliver(row.thumbnail);
    }
  } catch {
    // silent-ok: apiFetch reports the error. A remount or refreshed row retries under fresh authorisation.
  } finally {
    running--;
    group.clear();
    void flush();
  }
}

export function useCoverPicture(car?: GiveCar, remembered?: string, path = COVER) {
  const [picture, setPicture] = useState<{ car: GiveCar; generation: number; uri: string } | null>(null);
  const generation = authGeneration();
  useEffect(() => {
    if (remembered || !car?.thumbnail_pending || car.thumbnail || typeof car.id !== "string") return;
    const request: Request = { id: car.id, path, generation, deliver: (uri: string) => setPicture({ car, generation, uri }) };
    pending.add(request);
    void Promise.resolve().then(flush);
    return () => { pending.delete(request); request.cancel?.(); };
  }, [car, generation, path, remembered]);
  return car?.front_photo ?? car?.thumbnail ?? remembered ?? (picture && picture.car === car && picture.generation === generation ? picture.uri : null);
}

export function CoverPicture({ car, previews, children, recent, current }: {
  recent?: Map<object, string>; current?: boolean;
  car: GiveCar; previews?: WeakMap<object, string>; children: (uri: string | null) => React.ReactNode;
}) {
  const uri = useCoverPicture(car, recent?.get(car));
  // Remember completed neighbours too, so rocking between two cards doesn't
  // keep requesting the outer edges. Promote again when a card becomes current.
  useLayoutEffect(() => {
    if (!recent || (!current && recent.has(car)) || !car.thumbnail_pending || !uri || uri.length > 256 * 1024 ||
        !/^data:image\/(jpeg|png|webp);base64,/.test(uri)) return;
    recent.delete(car);
    recent.set(car, uri);
    if (recent.size > 12) recent.delete(recent.keys().next().value!);
  }, [car, current, recent, uri]);
  // Only mounted rows can hand a lazy picture to their own detail on press.
  useLayoutEffect(() => {
    if (!previews || typeof uri !== "string" || !car.thumbnail_pending || !uri.startsWith("data:image/")) return;
    previews.set(car, uri);
    return () => { previews.delete(car); };
  }, [previews, car, uri]);
  return <>{children(uri)}</>;
}
