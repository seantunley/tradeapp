import { useState } from "react";
import { Image, View } from "react-native";
import { apiFetch, listImageUri } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { AdminDialog } from "@/src/features/admin-shell/AdminDialog";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { Badge, Button, Card, useAdminUi, useNow } from "@/src/features/admin-shell/ui";
import { sastDay } from "@/src/utils/sast";
import { Choices, Field, Select, days, money, pickCreative, row, valid, type Plan, type Profile, type Studio } from "./Controls";
import { keys, placements, type Placement } from "./PlacementPreview";
import { SavedPreview } from "./SavedPreview";

function useSave(reload: () => void) {
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const { c } = useAdminUi();
  async function save(path: string, data: object, method = "PUT") {
    const generation = authGeneration();
    wait(true);
    fail("");
    try {
      await apiFetch("/api/admin/ads/" + path, { method, body: JSON.stringify(data) });
      if (generation === authGeneration()) reload();
    } catch (e: any) {
      if (generation === authGeneration()) fail(e?.message || "Could not save changes.");
    } finally { wait(false); }
  }
  return { save, busy, wait, fail, message: error ? <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text> : null };
}

export function Directory(props: Studio) {
  const { profiles, plans } = props;
  const { s, c } = useAdminUi();
  const [edit, select] = useState<number>();
  const [query, search] = useState("");
  const free = Array.from({ length: 100 }, (_, i) => i + 61).find(n => !profiles.some(p => p.slot_number === n));
  return <Card title="Advertisers" description={profiles.length + " of 100 profiles · Only approved profiles can be booked."}
    actions={<Button label="New advertiser" variant="primary" disabled={!free} onPress={() => select(free)} />}>
    <View style={{ gap: 14 }}>
      <Field label="Find advertiser" value={query} change={search} limit={50} />
      {profiles.filter(p => p.profile.name.toLowerCase().includes(query.toLowerCase())).map(p => {
        const held = plans.filter(a => a.booking && a.campaign.profile_id === p.slot_number).length;
        const logo = listImageUri(p);
        return <View key={p.slot_number} style={row}>
          {!!logo && <Image source={{ uri: logo }} resizeMode="contain" style={{ height: 36, width: 50 }} />}
          <View style={{ flexGrow: 1, flexBasis: 180, gap: 4 }}>
            <Text style={{ color: c.text, fontWeight: "600" }}>{p.profile.name}</Text>
            <Text style={s.description}>{p.profile.kind} · {p.profile.domain || "No domain"} · {p.profile.contact || "No contact"}</Text>
          </View>
          <Badge label={p.profile.status} tone={p.profile.status === "approved" ? "info" : "neutral"} />
          {held ? <Text style={s.description}>Locked by {held} booking(s)</Text> :
            <Button label="Edit profile" onPress={() => select(p.slot_number)} />}
        </View>;
      })}
      {edit && <ProfileEditor {...props} number={edit} close={() => select(undefined)} />}
    </View>
  </Card>;
}

function ProfileEditor({ number, profiles, sites, close, reload, maxBytes }: Studio & { number: number; close: () => void }) {
  const original = profiles.find(p => p.slot_number === number);
  const [a, set] = useState<Profile["profile"]>(original?.profile ??
    { name: "", kind: "partner", status: "pending", dealership_id: "", contact: "", domain: "" });
  const [image, upload] = useState("");
  const { save, busy, wait, fail, message } = useSave(reload);
  const uri = image || (original && listImageUri(original));
  const pick = async () => {
    try {
      const file = await pickCreative(maxBytes, () => wait(true));
      if (file) upload(file.url);
    } catch (e: any) { fail(e?.message || "Could not open logo."); }
    finally { wait(false); }
  };
  return <AdminDialog title={original ? "Edit advertiser" : "New advertiser"} onClose={close} closeDisabled={busy}
    description="Verify the business and its domain before marking the profile approved."
    footer={<Button label="Save advertiser" variant="primary" loading={busy} disabled={!a.name.trim() || (a.kind === "dealership" && !a.dealership_id)}
      onPress={() => void save(String(number), { profile: a, revision: original?.updated_at ?? null, image_base64: image })} />}>
    <Choices label="Type" value={a.kind} items={["dealership", "manufacturer", "partner"]}
      change={kind => set({ ...a, kind, dealership_id: "" })} />
    {a.kind === "dealership" && <Select label="Dealership" items={sites} empty="Select dealership" value={a.dealership_id}
      change={id => set({ ...a, dealership_id: id, name: sites.find(d => d.id === id)?.name.slice(0, 50) || "" })} />}
    <Field label="Business name" limit={50} value={a.name} change={name => set({ ...a, name })} />
    <Field label="Business contact" limit={120} value={a.contact} change={contact => set({ ...a, contact })} />
    <Field label="Approved domain" hint="example.com" limit={160} value={a.domain} change={domain => set({ ...a, domain })} />
    <View style={row}>
      {!!uri && <Image source={{ uri }} resizeMode="contain" style={{ height: 50, width: 80 }} />}
      <Button label={uri || original?.has_image ? "Replace logo" : "Add logo"} onPress={() => void pick()} disabled={busy} />
    </View>
    <Choices label="Advertiser status" value={a.status} items={["pending", "approved", "archived"]} change={status => set({ ...a, status })} />
    {message}
  </AdminDialog>;
}

function available(plans: Plan[], key: Placement, start: string, end: string, capacity: number) {
  const booked = plans.filter(p => p.booking && p.campaign.placement === key && p.campaign.start <= end && p.campaign.end >= start);
  const peak = Math.max(0, ...booked.map(p => booked.filter(q =>
    q.campaign.start <= p.campaign.start && q.campaign.end >= p.campaign.start).length));
  return capacity - peak;
}

export function Rates({ plans, rates, reload }: Studio) {
  const { c, s } = useAdminUi();
  const today = sastDay(useNow());
  const [start, from] = useState(today);
  const [end, until] = useState(today);
  const [key, choose] = useState<Placement>();
  const [price, charge] = useState("");
  const [capacity, limit] = useState("");
  const { save, busy, message, fail } = useSave(reload);
  const rate = rates.find(r => r.rate.placement === key);
  const ok = valid(start) && valid(end) && start <= end;
  return <Card title="Rate cards & inventory" description="Daily rand prices per reservation. Paused bookings keep their space. No charges are made.">
    <View style={{ gap: 18 }}>
      <View style={row}>
        <Field label="Available from" value={start} change={from} half limit={10} />
        <Field label="Through" value={end} change={until} half limit={10} />
      </View>
      {!ok && <Text style={{ color: c.warn }}>Check the date range (YYYY-MM-DD).</Text>}
      {keys.map(place => {
        const r = rates.find(item => item.rate.placement === place)?.rate;
        return <View key={place} style={row}>
          <View style={{ flexGrow: 1, flexBasis: 180, gap: 5 }}>
            <Text style={{ fontWeight: "600", color: c.text }}>{placements[place].name}</Text>
            <Text style={s.description}>{r ? money(r.daily_cents) + " per day" : "No rate set"}</Text>
          </View>
          {r && ok && <Badge tone="info" label={available(plans, place, start, end, r.capacity) + " of " + r.capacity + " open"} />}
          <Button size="small" label={r ? "Edit rate" : "Set rate"} accessibilityLabel={"Price " + placements[place].name}
            onPress={() => { fail(""); choose(place); charge(r ? (r.daily_cents / 100).toFixed(2) : ""); limit(String(r?.capacity ?? 1)); }} />
        </View>;
      })}
    </View>
    {key && <AdminDialog title={placements[key].name} description="Existing reservations keep their original price. Pending quotes require resubmission."
      onClose={() => choose(undefined)} closeDisabled={busy}
      footer={<Button label="Save rate" variant="primary" loading={busy}
        disabled={!/^\d{1,7}(\.\d{1,2})?$/.test(price) || Number(price) > 1000000 || !/^([1-9]|[1-4]\d|50)$/.test(capacity)}
        onPress={() => void save(String(keys.indexOf(key) + 161), { revision: rate?.updated_at ?? null,
          rate: { placement: key, capacity: Number(capacity), daily_cents: Math.round(Number(price) * 100) } })} />}>
      <Field label="Daily price (ZAR)" limit={10} hint="250.00" value={price} change={charge} />
      <Field label="Concurrent campaigns (1–50)" limit={2} value={capacity} change={limit} />
      {message}
    </AdminDialog>}
  </Card>;
}

const actions = { draft: ["submit"], returned: ["submit"], pending: ["approve", "return"],
  approved: ["pause", "release"], paused: ["resume", "release"] };
const titles: Record<string, string> = { submit: "Submit for review", approve: "Approve & reserve", return: "Return for edits",
  pause: "Pause booking", resume: "Resume booking", release: "Release booking" };

export function Bookings(props: Studio) {
  const { plans, profiles, groups, rates, reload } = props;
  const { c, s } = useAdminUi();
  const [plan, select] = useState<Plan>();
  const [note, write] = useState("");
  const [ready, loaded] = useState(false);
  const [confirm, ask] = useState("");
  const { save, busy, message, fail } = useSave(reload);
  const a = plan?.campaign;
  const rate = rates.find(r => r.rate.placement === a?.placement)?.rate;
  const quote = plan?.booking || plan?.review?.quote;
  const profile = profiles.find(p => p.slot_number === a?.profile_id)?.profile;
  const canSubmit = a?.state === "planned" && rate && profile?.status === "approved" && !!a.action === !!a.destination;
  return <Card title="Review & bookings" description="A second admin reviews each planned campaign. Reservations apply only to the simulator.">
    <View style={{ gap: 18 }}>
      {!plans.length && <Text style={s.description}>Save a campaign in Planner to review it here.</Text>}
      {plans.map(p => <View key={p.slot_number} style={row}>
        <View style={{ flexGrow: 1, flexBasis: 190, gap: 4 }}>
          <Text style={{ color: c.text, fontWeight: "600" }}>{p.campaign.headline}</Text>
          <Text style={s.description}>{p.campaign.advertiser} · {placements[p.campaign.placement].name}</Text>
          <Text style={s.description}>{p.campaign.start} – {p.campaign.end}{p.booking && " · " + money(p.booking.total_cents)}</Text>
        </View>
        <Badge label={p.review?.status || p.campaign.state} tone="info" />
        <Button label="Review" onPress={() => { loaded(false); select(p); write(""); fail(""); ask(""); }} />
      </View>)}
    </View>
    {plan && a && <AdminDialog title={placements[a.placement].name} size="wide" onClose={() => select(undefined)} closeDisabled={busy}
      description="Beta only. Approval reserves inventory without publishing or billing."
      footer={confirm ? <>
        <Button label="Back" disabled={busy} onPress={() => ask("")} />
        <Button label={"Confirm · " + titles[confirm]} variant="primary" loading={busy}
          disabled={["approve","submit"].includes(confirm) && !ready}
          onPress={() => void save(plan.slot_number + "/review", { decision: confirm, revision: plan.updated_at, note }, "POST")} />
      </> : actions[plan.review?.status || "draft"].map(action => <Button key={action} label={titles[action]}
        disabled={(action === "submit" && !canSubmit) || (action === "return" && !note.trim()) || (["approve","submit"].includes(action) && !ready)}
        onPress={() => ask(action)} />)}>
      <SavedPreview plan={plan} profiles={profiles} ready={loaded} />
      <Text style={s.description}>{a.start} – {a.end} · {days(a)} days · {a.province || "All provinces"} · {
        a.group_id ? groups.find(g => g.id === a.group_id)?.name || "Group unavailable" : "All groups"}</Text>
      <Text style={s.description}>Priority {a.priority ?? 1} · Daily limit {a.daily_cap ?? 2} · {a.destination || "No destination"}</Text>
      <Text style={{ color: c.text, fontWeight: "600" }}>{quote ? money(quote.total_cents) + " quoted" :
        rate ? money(days(a) * rate.daily_cents) + " estimated" : "Set a rate first"}{plan.booking ? " · " + plan.booking.reference :
          rate ? " · " + available(plans, a.placement, a.start, a.end, rate.capacity) + " spaces open" : ""}</Text>
      {(profile?.status !== "approved" || a.state !== "planned") && <Text style={{ color: c.warn }}>Select an approved advertiser and mark the campaign Planned in the editor.</Text>}
      {!!a.action && !a.destination && <Text style={{ color: c.warn }}>Add a destination or remove the action before submitting.</Text>}
      {!!plan.review?.note && <Text style={s.description}>{plan.review.note}</Text>}
      <Field label="Review note (required for returns)" limit={200} value={note} change={write} />
      {message}
    </AdminDialog>}
  </Card>;
}
