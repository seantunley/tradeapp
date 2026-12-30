import { useRef, useState } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";
import Plus from "lucide-react-native/icons/plus";
import { apiFetch, listImageUri } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { toast } from "@/src/components/feedback/toast";
import { AdminDialog } from "@/src/features/admin-shell/AdminDialog";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { Badge, BetaBadge, Button, Card, useAdminUi, useNow } from "@/src/features/admin-shell/ui";
import { sastDay, sastLocaleDateString } from "@/src/utils/sast";
import { keys, placements, PlacementPreview, sample, type Placement } from "./PlacementPreview";

import { Choices, Field, Select, day, days, valid, money, pickCreative, row, names, keyFor,
  type Studio, type Campaign, type Asset, type Plan } from "./Controls";
import { Directory, Rates, Bookings } from "./Commercial";
import { Simulator, Reports } from "./Simulation";

type Legacy = Asset & { dealership_name?: string | null };
type Editor = { number: number; revision: string | null; campaign: Campaign; uri?: string | null; upload?: string };

const dateLabel = (d: string) => sastLocaleDateString(d, "en-ZA", { day: "numeric", month: "short", year: "numeric" });
const statuses = { draft: "Draft", planned: "Planned", paused: "Paused" } as const;
const status = (a: Campaign, today: string) => a.end < today ? "Ended" : statuses[a.state];
const overlaps = (a: Campaign, b: Campaign) => a.placement === b.placement && b.state === "planned"
  && a.start <= b.end && b.start <= a.end;
export function CampaignStudio(props: Studio & {
  limit: number; legacy: Legacy[]; section: string; navigate: (page: string) => void;
}) {
  const { section, navigate } = props;
  return <View style={{ gap: 16 }}>
    <Choices label="Advertising tools" items={["Planner", "Advertisers", "Rate cards", "Review & bookings", "Simulator", "Test reports"]}
      change={navigate} value={section} />
    {section === "Advertisers" ? <Directory {...props} /> : section === "Rate cards" ? <Rates {...props} />
      : section === "Review & bookings" ? <Bookings {...props} /> : section === "Simulator" ? <Simulator {...props} />
      : section === "Test reports" ? <Reports {...props} /> : <Planner {...props} />}
  </View>;
}

function Planner(props: Studio & { limit: number; legacy: Legacy[] }) {
  const { plans, limit, legacy, reload, maxBytes } = props;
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
        <View style={row}>{keys.map(k => {
          const count = plans.filter(p => p.campaign.placement === k && p.campaign.state === "planned" && p.campaign.end >= today).length;
          return <Pressable key={k} accessibilityRole="button" accessibilityState={{ selected: placement === k }}
            accessibilityLabel={placements[k].name} onPress={() => setPlacement(k)}
            style={{ ...row, flexBasis: 153, flexGrow: 1, padding: 10, borderWidth: 1, borderRadius: 10,
              borderColor: placement === k ? c.ok : c.border, backgroundColor: placement === k ? c.okBg : c.card }}>
            <Text style={{ color: placement === k ? c.ok : c.text, fontSize: 14, fontWeight: "600", width: "100%" }}>{placements[k].name}</Text>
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
          const conflict = !p.booking && a.state === "planned" && sorted.some(q => q !== p && overlaps(a, q.campaign));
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
              {!!p.review && <Badge label={p.review.status} tone="info" />}
              <Button label="Edit" disabled={!!p.booking} size="small" accessibilityLabel={`Edit ${a.headline}`} onPress={() => void open(p)} />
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
    {editor && <CampaignEditor studio={props} initial={editor} plans={plans} maxBytes={maxBytes} close={() => setEditor(null)}
      saved={() => { setEditor(null); reload(); }} />}
  </View>;
}

function CampaignEditor({ studio, initial, plans, maxBytes, close, saved }: {
  studio: Studio; initial: Editor; plans: Plan[]; maxBytes: number; close: () => void; saved: () => void;
}) {
  const { c, s } = useAdminUi();
  const [a, update] = useState(initial.campaign);
  const profile = studio.profiles.find(p => p.slot_number === a.profile_id);
  const rate = studio.rates.find(r => r.rate.placement === a.placement)?.rate;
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
        <Select label="Approved advertiser" value={String(a.profile_id || "")} empty="Manual draft"
          items={studio.profiles.filter(p => p.profile.status === "approved").map(p => ({ id: String(p.slot_number), name: p.profile.name }))}
          change={id => set({ ...a, profile_id: Number(id) || null, destination: "", advertiser: studio.profiles.find(p => p.slot_number === Number(id))?.profile.name || "" })} />
        {!a.profile_id && <Field label="Advertiser" value={a.advertiser} change={advertiser => set({ ...a, advertiser })} limit={50} hint="Business name" />}
        <Field label="Headline" value={a.headline} change={headline => set({ ...a, headline })} limit={64} hint="One short offer" />
        <Field label="Supporting line (optional)" value={a.detail} change={detail => set({ ...a, detail })} limit={100} />
        <Choices label="Action preview" items={["None", "Learn more", "View offer", "Get a quote"]}
          value={a.action || "None"} change={action => set({ ...a, action: action === "None" ? "" : action,
            destination: action === "None" ? "" : a.destination })} />
        {!!a.action && <Field label="HTTPS destination" value={a.destination || ""} limit={180}
          hint={"https://" + (profile?.profile.domain || "example.com") + "/offer"} change={destination => set({ ...a, destination })} />}
        <View style={row}>
          <Field label="Start (SAST)" value={a.start} change={start => set({ ...a, start })} half limit={10} hint="YYYY-MM-DD" />
          <Field label="End (SAST)" value={a.end} change={end => set({ ...a, end })} half limit={10} hint="YYYY-MM-DD" />
        </View>
        <Choices label="Planning status" items={Object.values(statuses)} value={statuses[a.state]}
          change={label => set({ ...a, state: label.toLowerCase() as Campaign["state"] })} />
      </View>
      <View style={{ flexGrow: 2, flexBasis: 440, flexShrink: 1, gap: 12, minWidth: 0 }}>
        <PlacementPreview logo={profile ? listImageUri(profile) : undefined} creative={a} placement={a.placement} image={upload || initial.uri} />
        <View style={row}>
          <Button size="small" label={upload || initial.uri ? "Replace image" : "Add image"} disabled={busy} onPress={() => void pick()} />
          <Text style={s.label}>Optional · JPG, PNG or WebP · 3 MB max</Text>
        </View>
        <Select label="Province" items={studio.provinces.map(id => ({ id, name: id }))} empty="All provinces"
          value={a.province || ""} change={province => set({ ...a, province })} />
        <Select label="Dealership group" items={studio.groups} empty="All groups" value={a.group_id || ""}
          change={group_id => set({ ...a, group_id })} />
        {studio.more_groups && <Text style={s.description}>First 500 groups shown.</Text>}
        <Choices label="Rotation priority (5 highest)" items={["1","2","3","4","5"]} value={String(a.priority ?? 1)}
          change={v => set({ ...a, priority: Number(v) })} />
        <Choices label="Daily limit per test viewer" items={Array.from({ length: 12 }, (_, i) => String(i + 1))}
          value={String(a.daily_cap ?? 2)} change={v => set({ ...a, daily_cap: Number(v) })} />
        <Text style={s.description}>{rate && !invalid ? money(days(a) * rate.daily_cents) + " for " + days(a) + " days" :
          "Choose an approved advertiser and configure a rate before submitting for review."}</Text>
        {initial.revision && <Text style={s.description}>Saving resets review and test counts. Export any results first.</Text>}
        {conflict && <Text style={{ color: c.warn }}>Dates overlap with {conflict.campaign.advertiser} in this placement. Check capacity in Rate cards.</Text>}
      </View>
    </View>
    {!!error && <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text>}
  </AdminDialog>;
}
