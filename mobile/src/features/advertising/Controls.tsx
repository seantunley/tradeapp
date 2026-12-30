import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { Button, useAdminUi } from "@/src/features/admin-shell/ui";
import { keys, placements, type Creative, type Placement } from "./PlacementPreview";

export type Campaign = Creative & {
  placement: Placement; start: string; end: string; state: "draft" | "planned" | "paused";
  profile_id?: number | null; destination?: string; priority?: number; daily_cap?: number; province?: string; group_id?: string;
};
export type Asset = { slot_number: number; image_base64?: string | null; image_url?: string | null; has_image: boolean };
type RecordBase = Asset & { updated_at: string };
type Quote = { daily_cents: number; total_cents: number };
export type Plan = RecordBase & { campaign: Campaign; booking?: Quote & { reference: string };
  review?: { status: "pending" | "returned" | "approved" | "paused" | "draft"; note: string; quote?: Quote } };
export type Profile = RecordBase & { profile: {
  name: string; kind: string; dealership_id: string; contact: string; domain: string; status: string;
} };
export type Option = { id: string; name: string };
export type Catalogue = {
  profiles: Profile[]; groups: Option[]; more_groups?: boolean; provinces: string[];
  rates: (RecordBase & { rate: { placement: Placement; daily_cents: number; capacity: number } })[];
};
export type Studio = Catalogue & { plans: Plan[]; sites: Option[]; reload: () => void; maxBytes: number };
export const money = (cents: number) => "R " + (cents / 100).toFixed(2);
export const days = (a: Campaign) => 1 + (Date.parse(a.end) - Date.parse(a.start)) / day;

export function saveError(error: { data?: { detail?: unknown }; message?: string } | null) {
  const detail = error?.data?.detail;
  if (!Array.isArray(detail)) return error?.message || "Could not save changes.";
  // The shared endpoint also lists missing fields for the other record types.
  const prefix = "Value error, ";
  const reason = detail.find(item => typeof item?.msg === "string" && item.msg.startsWith(prefix));
  return reason?.msg.slice(prefix.length).trim() || "Check the details and try again.";
}

export async function pickCreative(maxBytes: number, reading: () => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/jpeg,image/png,image/webp";
  const file = await new Promise<File | null>(resolve => {
    input.onchange = () => resolve(input.files?.[0] || null);
    input.oncancel = () => resolve(null);
    input.click();
  });
  if (!file) return null;
  if (!file.size || file.size > maxBytes || !input.accept.split(",").includes(file.type)) {
    throw new Error("Choose a JPG, PNG or WebP file up to 3 MB.");
  }
  reading();
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read the selected image."));
    reader.readAsDataURL(file);
  });
  return { url, size: file.size };
}

export const day = 86400000;
export const valid = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
  && new Date(date).toISOString().slice(0, 10) === date;
export const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 } as const;

export function Field({ label, value, change, limit, hint, half }: {
  label: string; value: string; change: (value: string) => void; limit: number; hint?: string; half?: boolean;
}) {
  const { c } = useAdminUi();
  return <View style={{ gap: 6, flexGrow: 1, flexBasis: half ? 138 : "auto", flexShrink: 1, minWidth: 0 }}>
    <Text style={{ color: c.textSecondary, fontSize: 13, fontWeight: "600" }}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={change} maxLength={limit} placeholder={hint}
      placeholderTextColor={c.textDisabled} style={{ backgroundColor: c.inputBg, color: c.text, fontSize: 14, minHeight: 40,
        borderRadius: 8, paddingHorizontal: 10, borderColor: c.borderLight, borderWidth: 1, minWidth: 0 }} />
  </View>;
}

export function Choices({ label, items, value, change }: {
  label: string; items: string[]; value: string; change: (x: string) => void;
}) {
  const { c } = useAdminUi();
  return <View style={{ gap: 6 }}>
    <Text style={{ fontSize: 13, color: c.textSecondary, fontWeight: "600" }}>{label}</Text>
    <View style={row}>{items.map(item => <Pressable key={item} accessibilityRole="button" accessibilityLabel={item}
      accessibilityState={{ selected: value === item }} onPress={() => change(item)}
      style={{ paddingVertical: 8, paddingHorizontal: 10, borderWidth: 1, borderRadius: 8,
        borderColor: value === item ? c.ok : c.borderLight, backgroundColor: value === item ? c.okBg : c.card }}>
      <Text style={{ fontSize: 13, color: value === item ? c.ok : c.text }}>{item}</Text>
    </Pressable>)}</View>
  </View>;
}

export const names = keys.map(k => placements[k].name);
export const keyFor = (name: string) => keys[names.findIndex(n => n === name)];


export function Select({ label, items, value, change, empty }: {
  label: string; items: Option[]; value: string; change: (id: string) => void; empty: string;
}) {
  const { s } = useAdminUi();
  const [open, toggle] = useState(false);
  const [query, search] = useState("");
  const filtered = items.filter(item => item.name.toLowerCase().includes(query.toLowerCase()));
  const choose = (id: string) => { change(id); toggle(false); search(""); };
  return <View style={{ gap: 6 }}>
    <Text style={s.label}>{label}</Text>
    <View style={row}><Button label={items.find(item => item.id === value)?.name || (value ? "Unavailable" : empty)}
      accessibilityLabel={label} onPress={() => toggle(!open)} /></View>
    {open && <>
      {items.length > 8 && <Field label={"Find " + label.toLowerCase()} value={query} change={search} limit={100} />}
      <View style={row}>
        <Button size="small" label={empty} onPress={() => choose("")} />
        {filtered.slice(0, 12).map(item => <Button key={item.id} size="small" label={item.name} onPress={() => choose(item.id)} />)}
      </View>
      {filtered.length > 12 && <Text style={s.description}>Showing 12 of {filtered.length}. Narrow your search.</Text>}
    </>}
  </View>;
}
