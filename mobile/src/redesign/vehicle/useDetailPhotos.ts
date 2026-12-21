import { useMemo, useState } from "react";
import { PHOTO_ORDER, type ReconItem } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";

type Vehicle = {
  id?: string;
  photos?: Record<string, string> | null;
  reconditioning_items?: (Partial<ReconItem> & { area?: string })[] | null;
  unseen?: boolean;
};

// Only the current detail response is in scope. Private panel captures have separate permissions.
function photoGroups(sub?: Vehicle) {
  const slots = PHOTO_ORDER.map(p => ({ label: p.label, uri: resolvePhoto(sub?.photos, p.key, p.fallback) }));
  const vehicle = slots.filter(p => p.uri);
  const recon = (sub?.unseen ? [] : sub?.reconditioning_items ?? []).flatMap(item => {
    if (!item) return [];
    const name = item.area || item.category || item.label || "Repair";
    const images = Array.isArray(item.photos) ? item.photos.filter(uri => typeof uri === "string" && uri.trim()) : [];
    // The legacy single photo is often also the first image in the list.
    if (!images.length && typeof item.photo === "string" && item.photo.trim()) images.push(item.photo);
    return images.map((uri, i) => ({
      uri, label: `Recon · ${name}${images.length > 1 ? " " + (i + 1) : ""}`,
    }));
  });
  return { slots, vehicle, recon, all: [...vehicle, ...recon] };
}

/** One shared selection for the phone hero, thumbnail grid and enlarged viewer. */
export function useDetailPhotos(sub?: Vehicle) {
  const groups = useMemo(() => photoGroups(sub), [sub]);
  const [selection, setSelection] = useState<{ id?: string; hero: number; open: boolean; repair?: number }>(
    { id: sub?.id, hero: 0, open: false },
  );
  const sameCar = selection.id === sub?.id;
  const hero = sameCar && groups.vehicle[selection.hero] ? selection.hero : 0;
  // Get Cover can load its vehicle images after its repair lines. Index each group independently.
  const zoom = selection.repair == null ? hero : groups.vehicle.length + selection.repair;
  const open = sameCar && selection.open && !!groups.all[zoom];
  const select = (index: number, enlarge = open) => setSelection({
    id: sub?.id, hero: index < groups.vehicle.length ? index : hero, open: enlarge,
    repair: index >= groups.vehicle.length ? index - groups.vehicle.length : undefined,
  });
  return {
    ...groups,
    openPhoto: (index: number) => select(index, true),
    gallery: {
      // Recon stays out of the hero, its counter and its prefetch queue.
      photos: open ? groups.all : groups.vehicle,
      selection: [open ? zoom : hero, select] as [number, (index: number) => void],
      preview: { open, setOpen: (show: boolean) => select(hero, show), arrowsOnPhoto: true },
    },
  };
}

export type DetailPhotos = ReturnType<typeof useDetailPhotos>;
