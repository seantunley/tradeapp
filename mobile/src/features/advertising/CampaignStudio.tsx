import { useRef, useState } from "react";
import { Pressable, TextInput, View, useWindowDimensions } from "react-native";
import Plus from "lucide-react-native/icons/plus";
import { apiFetch, listImageUri } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { toast } from "@/src/components/feedback/toast";
import { AdminDialog } from "@/src/features/admin-shell/AdminDialog";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { Badge, BetaBadge, Button, Card, useAdminUi, useNow } from "@/src/features/admin-shell/ui";
import { sastDay, sastLocaleDateString } from "@/src/utils/sast";
import { keys, placements, PlacementPreview, sample, type Creative, type Placement } from "./PlacementPreview";

type Campaign = Creative & {
  placement: Placement; start: string; end: string; state: "draft" | "planned" | "paused";
};
type Asset = { slot_number: number; image_base64?: string | null; image_url?: string | null; has_image: boolean };
export type Plan = Asset & { updated_at: string; campaign: Campaign };
type Legacy = Asset & { dealership_name?: string | null };
type Editor = { number: number; revision: string | null; campaign: Campaign; uri?: string | null; upload?: string };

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

const day = 86400000;
const dateLabel = (d: string) => sastLocaleDateString(d, "en-ZA", { day: "numeric", month: "short", year: "numeric" });
const statuses = { draft: "Draft", planned: "Planned", paused: "Paused" } as const;
const status = (a: Campaign, today: string) => a.end < today ? "Ended" : statuses[a.state];
const valid = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
  && new Date(date).toISOString().slice(0, 10) === date;
const overlaps = (a: Campaign, b: Campaign) => a.placement === b.placement && b.state === "planned"
  && a.start <= b.end && b.start <= a.end;
const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 } as const;

function Field({ label, value, change, limit, hint, half }: {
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

function Choices({ label, items, value, change }: {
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

const names = keys.map(k => placements[k].name);
const keyFor = (name: string) => keys[names.findIndex(n => n === name)];

export function CampaignStudio({ plans, limit, legacy, maxBytes, reload }: {
  plans: Plan[]; limit: number; legacy: Legacy[]; maxBytes: number; reload: () => void;
}) {
  const { c, s } = useAdminUi();
  const { width } = useWindowDimensions();
  const now = useNow();
  const today = sastDay(now);
  const [placement, setPlacement] = useState<Placement>("recon_footer");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [filter, setFilter] = useState("All");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [opening, setOpening] = useState<number | null>(null);
  const request = useRef(0);
  const free = Array.from({ length: limit }, (_, i) => i + 11).find(n => !plans.some(p => p.slot_number === n));
  const sorted = [...plans].sort((a, b) => a.campaign.start.localeCompare(b.campaign.start));
  const visible = sorted.filter(({ campaign: a }) => (filter === "All" || filter === status(a, today))
    && [a.headline, a.advertiser, placements[a.placement].name].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const open = async (source?: Plan | Legacy, duplicate = false) => {
    const id = ++request.current;
    const generation = authGeneration();
    const editing = source && "campaign" in source && !duplicate;
    const number = editing ? source.slot_number : free;
    if (number == null) return;
    setOpening(null);
    setError("");
    try {
      let uri = source && listImageUri(source);
      if (source?.has_image && (!uri || !editing)) {
        setOpening(source.slot_number);
        const data = await apiFetch(`/api/admin/ads/${source.slot_number}`);
        if (id !== request.current || generation !== authGeneration()) return;
        if (!data.slot.image_base64 || ("campaign" in source && data.slot.updated_at !== source.updated_at)) {
          throw new Error("The original has changed or is unavailable. Refresh and try again.");
        }
        uri = data.slot.image_base64;
      }
      const campaign: Campaign = source && "campaign" in source
        ? { ...source.campaign, state: editing ? source.campaign.state : "draft" }
        : { placement, advertiser: source?.dealership_name ?? "", headline: "", detail: "", action: "",
            start: today, end: sastDay(now + 29 * day), state: "draft" };
      setEditor({ number, campaign, revision: editing ? source.updated_at : null, uri, upload: editing ? undefined : uri ?? undefined });
    } catch (e: any) {
      if (id === request.current && generation === authGeneration()) setError(e?.message || "Could not open campaign.");
    } finally {
      if (id === request.current) setOpening(null);
    }
  };

  return <View style={{ gap: 18 }}>
    <View style={{ flexDirection: width >= 1150 ? "row" : "column", gap: 16 }}>
      <Card title="Proposed placements" style={width >= 1150 ? { flex: 2 } : undefined}>
        <View style={{ gap: 8 }}>{keys.map(k => {
          const count = plans.filter(p => p.campaign.placement === k && p.campaign.state === "planned" && p.campaign.end >= today).length;
          return <Pressable key={k} accessibilityRole="button" accessibilityState={{ selected: placement === k }}
            accessibilityLabel={placements[k].name} onPress={() => setPlacement(k)}
            style={{ ...row, padding: 12, borderWidth: 1, borderRadius: 10,
              borderColor: placement === k ? c.ok : c.border, backgroundColor: placement === k ? c.okBg : c.card }}>
            <Text style={{ color: placement === k ? c.ok : c.text, fontSize: 14, fontWeight: "600", flexGrow: 1 }}>{placements[k].name}</Text>
            <Text style={{ color: c.textSecondary, fontSize: 13 }}>{count} planned</Text>
          </Pressable>;
        })}</View>
      </Card>
      <Card style={width >= 1150 ? { flex: 3 } : undefined}>
        <PlacementPreview placement={placement} creative={sample(placement)} />
        <Text style={[s.label, { marginTop: 8 }]}>Example only · {placements[placement].name}</Text>
      </Card>
    </View>
    <Card title="Campaign planner" description={`${plans.length} of ${limit} plans saved · Dates in South Africa`}
      actions={<Button icon={Plus} label="New campaign" variant="primary" disabled={!free} onPress={() => void open()} />}>
      <View style={{ gap: 14 }}>
        {!free && <Text style={{ color: c.warn }}>Planner full. Move a finished campaign to Trash to make room.</Text>}
        {!!error && <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text>}
        {!!plans.length && <View style={{ ...row, gap: 16 }}>
          <Field label="Search campaigns" value={query} change={setQuery} hint="Advertiser, headline or placement" limit={100} />
          <Choices label="Status" value={filter} change={setFilter} items={["All", ...Object.values(statuses), "Ended"]} />
        </View>}
        {!visible.length && <Text style={s.description}>{plans.length ? "No matching campaigns." : "Choose a placement above to start your first campaign."}</Text>}
        {visible.map(p => {
          const a = p.campaign;
          const conflict = a.state === "planned" && sorted.some(q => q !== p && overlaps(a, q.campaign));
          return <View key={p.slot_number} style={{ ...row, borderTopWidth: 1, borderColor: c.border, paddingTop: 14, gap: 14 }}>
            <View style={{ flexGrow: 1, flexBasis: 200, gap: 5 }}>
              <Text style={{ color: c.text, fontWeight: "600" }}>{a.headline}</Text>
              <Text style={s.description}>{a.advertiser} · {placements[a.placement].name}</Text>
              {conflict && <Text style={{ color: c.warn }}>Overlapping plans</Text>}
            </View>
            <Text style={s.description}>{dateLabel(a.start)} – {dateLabel(a.end)}</Text>
            <Badge label={status(a, today)} tone={status(a, today) === "Planned" ? "info" : "neutral"} />
            <View style={row}>
              <Button label="Duplicate" size="small" disabled={!free} loading={opening === p.slot_number} onPress={() => void open(p, true)} />
              <Button label="Edit" size="small" accessibilityLabel={`Edit ${a.headline}`} onPress={() => void open(p)} />
            </View>
          </View>;
        })}
        {legacy.some(l => l.has_image) && <View style={{ gap: 8 }}>
          <Text style={s.label}>Start a draft with an original booking image</Text>
          <View style={row}>{legacy.filter(l => l.has_image).map(l =>
            <Button key={l.slot_number} size="small" disabled={!free} loading={opening === l.slot_number}
              label={`${l.slot_number} · ${l.dealership_name || "Legacy image"}`} onPress={() => void open(l)} />)}</View>
        </View>}
      </View>
    </Card>
    {editor && <CampaignEditor initial={editor} plans={plans} maxBytes={maxBytes} close={() => setEditor(null)}
      saved={() => { setEditor(null); reload(); }} />}
  </View>;
}

function CampaignEditor({ initial, plans, maxBytes, close, saved }: {
  initial: Editor; plans: Plan[]; maxBytes: number; close: () => void; saved: () => void;
}) {
  const { c, s } = useAdminUi();
  const [a, update] = useState(initial.campaign);
  const [upload, setUpload] = useState(initial.upload);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const set = (next: Campaign) => { update(next); setError(""); };
  const conflict = plans.find(p => p.slot_number !== initial.number && overlaps(a, p.campaign));
  const invalid = !a.advertiser.trim() || !a.headline.trim() ? "Enter an advertiser and headline."
    : !valid(a.start) || !valid(a.end) || a.end < a.start || Date.parse(a.end) - Date.parse(a.start) > day * 365
      ? "Use YYYY-MM-DD dates. The end must be within 365 days of the start." : "";
  const pick = async () => {
    setError("");
    try {
      const chosen = await pickCreative(maxBytes, () => setBusy(true));
      if (chosen) setUpload(chosen.url);
    } catch (e: any) {
      setError(e?.message || "Cannot load image.");
    } finally {
      setBusy(false);
    }
  };
  const save = async (remove: boolean) => {
    if (!remove && invalid) { setError(invalid); return; }
    const generation = authGeneration();
    setBusy(true);
    setError("");
    try {
      const suffix = remove && initial.revision ? `?revision=${encodeURIComponent(initial.revision)}` : "";
      await apiFetch(`/api/admin/ads/${initial.number}${suffix}`, remove ? { method: "DELETE" } : {
        method: "PUT", body: JSON.stringify({ campaign: a, revision: initial.revision, image_base64: upload }),
      });
      if (generation !== authGeneration()) return;
      toast.success(remove ? "Campaign moved to Trash" : "Campaign saved", "Dealer advertising stays off.");
      saved();
    } catch (e: any) {
      if (generation === authGeneration()) setError(e?.message || "Cannot save campaign.");
    } finally {
      setBusy(false);
    }
  };
  return <AdminDialog title={initial.revision ? "Edit campaign" : "New campaign"} badge={<BetaBadge />}
    description="Admin preview only. Dates never start delivery." size="wide" onClose={close} closeDisabled={busy}
    footer={confirm ? <>
      <Button label="Keep campaign" disabled={busy} onPress={() => setConfirm(false)} />
      <Button label="Confirm move to Trash" variant="danger" loading={busy} onPress={() => void save(true)} />
    </> : <>
      {initial.revision && <Button label="Move to Trash" variant="danger" disabled={busy} onPress={() => setConfirm(true)} />}
      <Button label="Cancel" disabled={busy} onPress={close} />
      <Button label="Save campaign" variant="primary" loading={busy} onPress={() => void save(false)} />
    </>}>
    <Choices label="Placement" items={names} value={placements[a.placement].name} change={name => set({ ...a, placement: keyFor(name) })} />
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 20 }}>
      <View style={{ flexGrow: 1, flexBasis: 320, flexShrink: 1, gap: 12, minWidth: 0 }}>
        <Field label="Advertiser" value={a.advertiser} change={advertiser => set({ ...a, advertiser })} limit={50} hint="Business name" />
        <Field label="Headline" value={a.headline} change={headline => set({ ...a, headline })} limit={64} hint="One short offer" />
        <Field label="Supporting line (optional)" value={a.detail} change={detail => set({ ...a, detail })} limit={100} />
        <Choices label="Action preview" items={["None", "Learn more", "View offer", "Get a quote"]}
          value={a.action || "None"} change={action => set({ ...a, action: action === "None" ? "" : action })} />
        <View style={row}>
          <Field label="Start (SAST)" value={a.start} change={start => set({ ...a, start })} half limit={10} hint="YYYY-MM-DD" />
          <Field label="End (SAST)" value={a.end} change={end => set({ ...a, end })} half limit={10} hint="YYYY-MM-DD" />
        </View>
        <Choices label="Planning status" items={Object.values(statuses)} value={statuses[a.state]}
          change={label => set({ ...a, state: label.toLowerCase() as Campaign["state"] })} />
      </View>
      <View style={{ flexGrow: 2, flexBasis: 440, flexShrink: 1, gap: 12, minWidth: 0 }}>
        <PlacementPreview creative={a} placement={a.placement} image={upload || initial.uri} />
        <View style={row}>
          <Button size="small" label={upload || initial.uri ? "Replace image" : "Add image"} disabled={busy} onPress={() => void pick()} />
          <Text style={s.label}>Optional · JPG, PNG or WebP · 3 MB max</Text>
        </View>
        {conflict && <Text style={{ color: c.warn }}>Dates overlap with {conflict.campaign.advertiser} in this placement. Allow one card per page.</Text>}
      </View>
    </View>
    {!!error && <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text>}
  </AdminDialog>;
}
