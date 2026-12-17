/** Mounted cards request pictures together. Never cache a grant or use one scope's response in another. */
import React, { useEffect, useLayoutEffect, useState } from "react";
import { authGeneration } from "@/src/context/authGeneration";
import { readDealerList } from "../submissions/listThumbnails";
type GiveCar = Record<string, any>;

type Request = { id: string; generation: number; deliver: (image: string) => void; cancel?: () => void };
const pending = new Set<Request>();
let running = 0;

async function flush() {
  if (!pending.size || running >= 2) return;
  const generation = authGeneration();
  const ids = new Set<string>();
  const group = new Set<Request>();
  for (const request of pending) {
    if (request.generation !== generation) { pending.delete(request); continue; }
    if (ids.size === 12 && !ids.has(request.id)) continue;
    pending.delete(request);
    ids.add(request.id);
    group.add(request);
  }
  if (!group.size) return;
  running++;
  const controller = new AbortController();
  for (const request of group) request.cancel = () => {
    group.delete(request);
    if (!group.size) controller.abort();
  };
  try {
    const query = [...ids].map(id => "ids=" + encodeURIComponent(id)).join("&");
    const result = await readDealerList("/api/cover/thumbnails?" + query, "thumbnail", controller.signal);
    if (generation !== authGeneration()) return;
    for (const row of result?.submissions ?? []) {
      if (typeof row.thumbnail !== "string" || !row.thumbnail.startsWith("data:image/")) continue;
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

export function useCoverPicture(car?: GiveCar) {
  const [picture, setPicture] = useState<{ car: GiveCar; generation: number; uri: string } | null>(null);
  const generation = authGeneration();
  useEffect(() => {
    if (!car?.thumbnail_pending || car.thumbnail || typeof car.id !== "string") return;
    const request: Request = { id: car.id, generation, deliver: (uri: string) => setPicture({ car, generation, uri }) };
    pending.add(request);
    void Promise.resolve().then(flush);
    return () => { pending.delete(request); request.cancel?.(); };
  }, [car, generation]);
  return car?.front_photo ?? car?.thumbnail ?? (picture && picture.car === car && picture.generation === generation ? picture.uri : null);
}

export function CoverPicture({ car, previews, children }: {
  car: GiveCar; previews?: WeakMap<object, string>; children: (uri: string | null) => React.ReactNode;
}) {
  const uri = useCoverPicture(car);
  // Only mounted rows can hand a lazy picture to their own detail on press.
  useLayoutEffect(() => {
    if (!previews || typeof uri !== "string" || !car.thumbnail_pending || !uri.startsWith("data:image/")) return;
    previews.set(car, uri);
    return () => { previews.delete(car); };
  }, [previews, car, uri]);
  return <>{children(uri)}</>;
}
