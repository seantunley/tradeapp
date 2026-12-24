import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";

import { manualMonitoring } from "@/src/features/operations/economy";
import { photosFrom } from "../ListPhoto";
import { readDealerList } from "../submissions/listThumbnails";
import type { DeskCar, Pane } from "./model";

const PAGE_SIZE = 40;
const PHOTOS = { receiving: "/api/submissions/photos", giving: "/api/cover/thumbnails" };
type Cursor = Record<string, string | number> | null;
type Response = { submissions: DeskCar[]; next: Cursor; truncated: boolean };
const blank = { rows: [] as DeskCar[], next: null as Cursor, truncated: false, at: null as string | null, error: false, denied: false };

export function useDeskFeed(pane: Pane, enabled: boolean) {
  const [state, setState] = useState(blank);
  const [loading, setLoading] = useState(false);
  const current = useRef(state);
  const flight = useRef<AbortController | null>(null);
  const again = useRef(false); // a refresh asked for while a read was running: that read may have missed the change (#1499)

  const request = useCallback(async function request(more: boolean) {
    if (!enabled || flight.current || (more && !current.current.next)) return;
    const controller = new AbortController();
    flight.current = controller;
    setLoading(true);
    try {
      const previous = current.current;
      const rows = new Map((more ? previous.rows : []).map(car => [car.id, car]));
      const target = more ? rows.size + PAGE_SIZE : Math.max(PAGE_SIZE, previous.rows.length);
      let cursor = more ? previous.next : null;
      let truncated = false;
      do {
        const params = new URLSearchParams({ limit: String(Math.min(200, target - rows.size)), pictures: "0" });
        for (const [key, value] of Object.entries(cursor ?? {})) params.set(key, String(value));
        const path = `/api/trading-desk/${pane}?${params}`;
        const page: Response = await readDealerList(path, "thumbnail", controller.signal);
        if (controller.signal.aborted) return;
        for (const row of photosFrom(PHOTOS[pane], page.submissions)) rows.set(row.id, row);
        const advanced = page.next && JSON.stringify(page.next) !== JSON.stringify(cursor);
        cursor = advanced ? page.next : null;
        truncated ||= page.truncated;
      } while (cursor && rows.size < target && !more);
      current.current = { rows: [...rows.values()], next: cursor, truncated, at: new Date().toISOString(), error: false, denied: false };
      setState(current.current);
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = (error as { status?: number })?.status;
      const denied = status === 401 || status === 403 || status === 404;
      current.current = { ...(denied ? blank : current.current), error: !denied, denied };
      setState(current.current);
    } finally {
      if (flight.current === controller) {
        flight.current = null;
        setLoading(false);
        if (again.current) { again.current = false; void request(false); }
      }
    }
  }, [pane, enabled]);

  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    void request(false);
    const listener = manualMonitoring() ? null : AppState.addEventListener("change", state => { if (state === "active") void request(false); });
    return () => { flight.current?.abort(); flight.current = null; again.current = false; listener?.remove(); };
  }, [enabled, request]));

  return { ...state, loading, refresh: () => { if (flight.current) again.current = true; else void request(false); }, more: () => void request(true) };
}

export type DeskFeed = ReturnType<typeof useDeskFeed>;
