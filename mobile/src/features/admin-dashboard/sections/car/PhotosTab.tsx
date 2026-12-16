import { Image, Pressable, Text, View } from "react-native";
import { Card, useAdminUi } from "@/src/features/admin-shell/ui";
import { resolvePhoto, photoUri } from "@/src/utils/vehicle-detail";
import { PHOTO_ORDER } from "@/src/features/admin-dashboard/helpers";
import { Link, Muted } from "./parts";
import { panelLabel, type Car } from "./model";
import type { Lazy } from "./useLazyRead";

export type Tile = { key: string; uri: string; label: string; testID: string };

function Tiles({ tiles, onOpen }: { tiles: Tile[]; onOpen: (uri: string) => void }) {
  const { c } = useAdminUi();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
      {tiles.map((t) => (
        <Pressable key={t.key} testID={t.testID} accessibilityRole="button" accessibilityLabel={`Open ${t.label} at full size`}
          onPress={() => onOpen(t.uri)} style={{ flexGrow: 1, flexBasis: 170, maxWidth: 360, aspectRatio: 4 / 3, borderRadius: 10, overflow: "hidden", backgroundColor: c.cardElev }}>
          <Image source={{ uri: t.uri }} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
          <View style={{ position: "absolute", left: 8, bottom: 7, backgroundColor: c.card, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 }}>
            <Text style={{ color: c.text, fontSize: 12 }}>{t.label}</Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

/** The photos that open the Photos tab's count: the main six, as dealers see them. */
export function mainPhotos(car: Car): Tile[] {
  return PHOTO_ORDER.flatMap((p) => {
    const uri = resolvePhoto(car.photos, p.key, p.fallback);
    return uri ? [{ key: p.key, uri, label: p.label, testID: `admin-photo-${p.key}` }] : [];
  });
}

/** Photos the car has besides the main ones: licence disc, reconditioning lines, and (when the server lets an admin read them) panels. */
export function otherPhotos(car: Car, panels: Record<string, string> | null): Tile[] {
  const tiles: Tile[] = [];
  const disc = photoUri(car.license_disk_photo);
  if (disc) tiles.push({ key: "disc", uri: disc, label: "Licence disc", testID: "admin-photo-disc" });
  for (const [panel, link] of Object.entries(panels ?? {})) {
    const uri = photoUri(link);
    if (uri) tiles.push({ key: `panel-${panel}`, uri, label: panelLabel(panel), testID: `admin-photo-panel-${panel}` });
  }
  (Array.isArray(car.reconditioning_items) ? car.reconditioning_items : []).forEach((r: any, i: number) => {
    const list: string[] = Array.isArray(r?.photos) && r.photos.length ? r.photos.filter((x: any) => typeof x === "string" && x) : r?.photo ? [r.photo] : [];
    list.forEach((uri, j) => tiles.push({ key: `recon-${i}-${j}`, uri, label: `Recon: ${r?.category || r?.label || "line"}`, testID: `admin-recon-thumb-${i}-${j}` }));
  });
  return tiles;
}

/** Photos: the main photos, then the rest. Each opens at full size in the carousel; nothing larger is loaded before. */
export function PhotosTab({ car, panels, open }: { car: Car; panels: Lazy<Record<string, string>>; open: (uri: string) => void }) {
  const main = mainPhotos(car);
  const rest = otherPhotos(car, panels.value);
  return (
    <View style={{ gap: 16 }}>
      <Card title="Main photos" description="As dealers see them">
        {main.length ? <Tiles tiles={main} onOpen={open} /> : <Muted>No main photos were loaded.</Muted>}
      </Card>
      <Card title="Panels, documents and reconditioning" description="Each opens at full size">
        <View style={{ gap: 12 }}>
          {/* The panel photos are their own read: its state is shown on its own, whatever the other tiles. */}
          {panels.loading ? <Muted>Loading the panel photos…</Muted> : null}
          {panels.failed ? (
            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }} testID="admin-panel-photos-failed">
              <Muted>Couldn&apos;t load the panel photos.</Muted>
              <Link label="Try again" onPress={panels.reload} testID="admin-panel-photos-retry" />
            </View>
          ) : null}
          {rest.length ? <Tiles tiles={rest} onOpen={open} />
            : !panels.loading && !panels.failed ? <Muted>No other photos.</Muted> : null}
        </View>
      </Card>
    </View>
  );
}
