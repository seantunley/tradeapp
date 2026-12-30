import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { Button, Card, useAdminUi } from "@/src/features/admin-shell/ui";
import { Choices, Field, Select, keyFor, names, row, valid, type Plan, type Studio } from "./Controls";
import { placements, type Placement } from "./PlacementPreview";
import { SavedPreview } from "./SavedPreview";

type Offer = { plan: Plan; ticket: string };
type Step = "next" | "impression" | "engagement" | "click";

export function Simulator({ sites, profiles, plans }: Studio) {
  const { c, s } = useAdminUi();
  const [site, choose] = useState("");
  const [key, place] = useState<Placement>("recon_footer");
  const [offer, show] = useState<Offer>();
  const [step, advance] = useState<Step>("next");
  const [ready, loaded] = useState(false);
  const [busy, wait] = useState(false);
  const [message, tell] = useState("");
  const card = useRef<View>(null);
  const version = useRef(0);
  function reset() {
    version.current++;
    show(undefined);
    loaded(false);
    tell("");
    advance("next");
    wait(false);
  }
  const run = useCallback(async (event: Step) => {
    const id = ++version.current;
    const generation = authGeneration();
    wait(true);
    tell("");
    try {
      const data = await apiFetch("/api/admin/ads/tools/preview", { method: "POST",
        body: JSON.stringify({ dealership_id: site, placement: key, event, ticket: offer?.ticket || "" }) });
      if (id !== version.current || generation !== authGeneration()) return;
      if (event === "next") {
        show(undefined);
        loaded(false);
        if (!data.selected) { tell("No matching reservation today, or the daily limit has been reached."); return; }
        const plan = plans.find(p => p.slot_number === data.selected && p.updated_at === data.revision);
        if (!plan) throw new Error("Campaign changed. Refresh the planner.");
        show({ plan, ticket: data.ticket });
      }
      advance(event);
    } catch (e: any) {
      if (id === version.current && generation === authGeneration()) tell(e?.message || "Run the preview again.");
    } finally { if (version.current === id) wait(false); }
  }, [site, key, plans, offer]);
  useEffect(() => {
    if (!ready || !card.current || step !== "next" || busy || message || typeof IntersectionObserver === "undefined") return;
    let visible = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      if (visible && document.visibilityState === "visible") timer = setTimeout(() => void run("impression"), 1050);
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.intersectionRatio >= 0.5;
      schedule();
    }, { threshold: 0.5 });
    observer.observe(card.current as unknown as Element);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [step, busy, ready, message, run]);

  return <Card title="Simulator" description="Today's reservations in South Africa. Each admin and dealership pair is one test viewer. Only this tool counts test events.">
    <View style={{ gap: 16 }}>
      <Select label="Test dealership" items={sites} value={site} change={id => { reset(); choose(id); }} empty="Choose a dealership" />
      <Choices label="Test placement" value={placements[key].name} items={names} change={name => { reset(); place(keyFor(name)); }} />
      <View style={row}><Button label="Run preview" variant="primary" disabled={!site || busy} onPress={() => void run("next")} /></View>
      {!!message && <Text accessibilityRole="alert" style={{ color: c.warn }}>{message}</Text>}
      {offer && <View style={{ gap: 12 }} key={offer.ticket}>
        <SavedPreview plan={offer.plan} profiles={profiles} ready={loaded} cardRef={card} />
        <Text style={s.description}>{step === "next" ? "Keep at least half the card visible for one second to count an impression." :
          step === "impression" ? "Test impression recorded." : step === "engagement" ? "Test engagement recorded." : "Test click recorded. No link opened."}</Text>
        {step === "impression" && <Button label="Inspect offer" disabled={busy} onPress={() => void run("engagement")} />}
        {(step === "engagement" || step === "click") && <Text style={{ color: c.text }}>{offer.plan.campaign.destination || "No action configured."}</Text>}
        {step === "engagement" && !!offer.plan.campaign.destination && <Button label="Simulate click" disabled={busy} onPress={() => void run("click")} />}
      </View>}
    </View>
  </Card>;
}

type Counts = { impression: number; engagement: number; click: number };
type Report = Pick<Plan, "campaign" | "slot_number"> & { metrics?: Record<string, Counts> };
type Entry = Counts & { report: Report; date: string };
function totals(entries: Entry[]) {
  return entries.reduce((n, e) => ({ impression: n.impression + e.impression,
    engagement: n.engagement + e.engagement, click: n.click + e.click }), { impression: 0, engagement: 0, click: 0 });
}
const percent = (n: number, total: number) => total ? (100 * n / total).toFixed(1) + "%" : "—";
function summary(n: Counts) {
  return n.impression + " impressions · " + n.engagement + " engagements · " + n.click + " clicks · CTR " + percent(n.click, n.impression);
}

export function testCsv(entries: Entry[]) {
  const escape = (value: unknown) => {
    const str = String(value).replace(/[\r\n\t]/g, " ").replace(/"/g, '""');
    return '"' + (/^\s*[=+@-]/.test(str) ? "'" : "") + str + '"';
  };
  return ["Traffic,Date (SAST),Advertiser,Campaign ID,Headline,Placement,Impressions,Engagements,Clicks,CTR",
    ...entries.map(({ report: r, date, impression, engagement, click }) => ["Simulator only", date, r.campaign.advertiser,
      r.slot_number, r.campaign.headline, placements[r.campaign.placement].name, impression, engagement, click,
      percent(click, impression)].map(escape).join(","))].join("\r\n");
}

function download(entries: Entry[]) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([testCsv(entries)], { type: "text/csv;charset=utf-8" }));
  link.href = url;
  link.download = "advertising-simulator.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Reports({ profiles }: Studio) {
  const { c, s } = useAdminUi();
  const [records, receive] = useState<Report[]>([]);
  const [status, set] = useState("Loading test results…");
  const [id, choose] = useState("");
  const [start, from] = useState("");
  const [end, until] = useState("");
  useEffect(() => {
    let active = true;
    const generation = authGeneration();
    apiFetch("/api/admin/ads/tools/reports").then(data => {
      if (active && generation === authGeneration()) { receive(data.reports); set(""); }
    }).catch(() => { if (active) set("Could not load test results. Refresh to retry."); });
    return () => { active = false; };
  }, []);
  const ok = (!start || valid(start)) && (!end || valid(end)) && (!start || !end || start <= end);
  const filtered = records.filter(r => !id || r.campaign.profile_id === Number(id));
  const entries = filtered.flatMap(report => Object.entries(report.metrics || {}).filter(([date]) =>
    ok && (!start || date >= start) && (!end || date <= end)).map(([date, n]) => ({ ...n, date, report })));
  return <Card title="Test reports" description="Simulator traffic only. Each campaign keeps its latest 90 test days. Editing a campaign resets its counts.">
    <View style={{ gap: 16 }}>
      <Select label="Report advertiser" value={id} change={choose} empty="All advertisers"
        items={profiles.map(p => ({ id: String(p.slot_number), name: p.profile.name }))} />
      <View style={row}>
        <Field label="From (SAST)" hint="YYYY-MM-DD" value={start} change={from} half limit={10} />
        <Field label="Through (SAST)" hint="YYYY-MM-DD" value={end} change={until} half limit={10} />
        <Button label="Export test CSV" disabled={!entries.length} onPress={() => download(entries)} />
      </View>
      {!!status ? <Text style={s.description}>{status}</Text> : !ok ? <Text style={{ color: c.warn }}>Check the date range.</Text> : <>
        <Text style={{ color: c.text, fontWeight: "600" }}>{summary(totals(entries))}</Text>
        {filtered.map(r => <View key={r.slot_number} style={{ gap: 5 }}>
          <Text style={{ color: c.text }}>{r.campaign.advertiser} · {r.campaign.headline} · {placements[r.campaign.placement].name}</Text>
          <Text style={s.description}>{summary(totals(entries.filter(e => e.report === r)))}</Text>
        </View>)}
      </>}
    </View>
  </Card>;
}
