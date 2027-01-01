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

/** The photos one list has shown, the oldest dropped first, so scrolling back or a refresh asks for nothing again.
 * A photo is kept under its car and the server's mark for it, which changes with the photo. A row without a mark
 * (an older server) is known only by itself. One list's memory ends with its session, dealership and picks. */
const KEPT = 40;
const mark = (car: GiveCar) => car.thumbnail_rev ? `${car.id}|${car.thumbnail_rev}` : car;
export class Pictures {
  private seen = new Map<object | string, string>();
  get(car: GiveCar) { return this.seen.get(mark(car)); }
  keep(car: GiveCar, uri: string) {
    if (uri.length > 256 * 1024 || !/^data:image\/(jpeg|png|webp);base64,/.test(uri)) return;
    this.seen.delete(mark(car));
    this.seen.set(mark(car), uri);
    if (this.seen.size > KEPT) this.seen.delete(this.seen.keys().next().value!);
  }
}

export function CoverPicture({ car, children, pictures }: {
  car: GiveCar; pictures?: Pictures; children: (uri: string | null) => React.ReactNode;
}) {
  const uri = useCoverPicture(car, pictures?.get(car));
  useLayoutEffect(() => { if (car.thumbnail_pending && uri) pictures?.keep(car, uri); }, [car, pictures, uri]);
  return <>{children(uri)}</>;
}
