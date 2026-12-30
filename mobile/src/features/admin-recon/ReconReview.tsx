/** Staff verification of research. Opening this queue never starts a paid search. */
import React, { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { Linking, Platform, View } from "react-native";
import ClipboardCheck from "lucide-react-native/icons/clipboard-check";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { apiFetch } from "@/src/api";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { AdminPage, Badge, Button, Card, EmptyState, PageHeader, useAdminUi } from "@/src/features/admin-shell/ui";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { formatKm, formatNumber, formatZAR } from "@/src/utils/format";
import { reportCaughtWithoutDetail } from "@/src/utils/reportError";
import { sastLocaleDateString } from "@/src/utils/sast";

const BASE = "/api/admin/recon-research";
const LIMIT = 10;
type Price = { low: number | null; high: number | null };
type Source = Price & { url: string; as_of: string | null; check: string | null; guide?: boolean };
type Vehicle = Partial<Record<"make" | "model" | "derivative" | "province" | "parts" | "paint" | "tyre_size" |
  "repairer" | "warranty" | "maintenance" | "service", string | null>> & { year?: number | null; mileage?: number | null };
type Item = Price & {
  id: string; revision: string; dealership_id: string; submitted_at: string; expires_at: string;
  vehicle: Vehicle; operation: string; label: string; checks: string[]; sources: Source[];
};
type Decided = Price & Pick<Item, "id" | "revision" | "vehicle" | "operation" | "label"> & {
  status: "approved" | "rejected"; reviewed_at: string };
type Page = { rows: Item[]; more: boolean; decided?: Decided[] };
type Decision = { item: Item; action: "approve" | "reject" } | { item: Decided; action: "withdraw" };

const day = (date: string) => sastLocaleDateString(date, "en-ZA", { day: "numeric", month: "short", year: "numeric" });
const range = ({ low, high }: Price) => low === high ? formatZAR(low) : formatZAR(low) + " – " + formatZAR(high);
const name = (v: Vehicle) => [v.year, v.make, v.model, v.derivative].filter(Boolean).join(" ");

// Never use a supplied title as the link destination or label.
function citation(url: string) {
  try {
    const link = new URL(url);
    if (link.protocol === "https:" && !link.username && !link.password && !link.port &&
        /^(?:[a-z0-9][a-z0-9-]*\.)+za$/i.test(link.hostname)) return link;
  } catch { /* silent-ok: invalid citations are displayed as unavailable and block approval. */ }
  return null;
}

function SourceLine({ source }: { source: Source }) {
  const { c, s } = useAdminUi();
  const link = citation(source.url);
  const label = link ? `${link.hostname} ↗` : "";
  return <View style={{ gap: 3, paddingVertical: 8, borderTopWidth: 1, borderColor: c.border }}>
    <Text style={s.td}>{source.check || range(source)}</Text>
    <View style={s.actions}>
      {!link ? <Text style={{ color: c.danger }}>Source unavailable</Text> : Platform.OS === "web" ?
        <a href={link.href} rel="noopener noreferrer" target="_blank" title={link.href}
          style={{ font: "600 14px AdminSans, sans-serif", color: c.info, overflowWrap: "anywhere" }}>{label}</a> :
        <Text accessibilityRole="link" style={{ color: c.info, textDecorationLine: "underline" }}
          onPress={() => Linking.openURL(link.href).catch(reportCaughtWithoutDetail("open a recon source"))}>{label}</Text>}
      <Text style={s.label}>{source.guide ? "Guide · " : ""}{source.as_of ? day(source.as_of) : "Undated"}</Text>
    </View>
  </View>;
}

function Evidence({ item, choose, busy }: { item: Item; choose: (choice: Decision) => void; busy: boolean }) {
  const { c, s } = useAdminUi();
  const v = item.vehicle;
  const checks = item.operation === "checks";
  // The research request groups odometers to the nearest lower 10 000 km.
  const mileage = v.mileage != null && formatNumber(v.mileage) + "–" + formatKm(v.mileage + 9999);
  const facts = [v.province, mileage, v.repairer && v.repairer + " repairer",
    v.paint && v.paint + " paint", v.parts && v.parts + " parts", v.tyre_size].filter(Boolean).join(" · ");
  const valid = item.sources.length > 0 && item.sources.every(source => citation(source.url)) &&
    (checks ? item.checks.length > 0 && item.checks.every(check => item.sources.some(src => src.check === check))
      : item.low != null && item.high != null && item.low > 0 && item.high >= item.low);
  return <Card title={name(v)} description={facts} actions={<Badge tone="info" label={checks ? "Inspection" : "Repair price"} />}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 20 }}>
      <View style={{ flexGrow: 1, flexBasis: 260, gap: 6 }}>
        <Text style={{ color: c.text, fontWeight: "600", fontSize: 16 }}>{item.label}</Text>
        {!checks && <Text style={{ color: c.primary, fontSize: 22, fontWeight: "700" }}>{range(item)}</Text>}
        <Text style={s.cardDescription}>Warranty {v.warranty || "unknown"} · Maintenance plan {v.maintenance || "unknown"} · Service plan {v.service || "unknown"}</Text>
        <Text style={s.label}>Dealership {item.dealership_id}</Text>
        <Text style={s.label}>Received {day(item.submitted_at)} · Expires {day(item.expires_at)}</Text>
      </View>
      <View style={{ flexGrow: 2, flexBasis: 340 }}>
        <Text style={[s.label, { marginBottom: 6 }]}>{checks ? "Suggested checks and sources" : "Source prices"}</Text>
        {item.sources.map((source, i) => <SourceLine key={i} source={source} />)}
        {!valid && <Text style={{ color: c.danger }}>Incomplete evidence. Approval unavailable.</Text>}
      </View>
      <View style={s.actions}>
        <Button variant="danger" label="Reject" testID={"reject-" + item.id} disabled={busy}
          onPress={() => choose({ item, action: "reject" })} />
        <Button variant="primary" label="Approve" testID={"approve-" + item.id} disabled={busy || !valid}
          onPress={() => choose({ item, action: "approve" })} />
      </View>
    </View>
  </Card>;
}

function RecentlyDecided({ items, choose, busy }: { items: Decided[]; choose: (choice: Decision) => void; busy: boolean }) {
  const { c, s } = useAdminUi();
  return <Card title="Recently decided" description="Withdraw a wrong decision to put the evidence back for review. Nothing is looked up again." testID="recon-decided">
    {items.map((item, i) => <View key={item.id} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12,
      paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderColor: c.border }}>
      <View style={{ flexGrow: 1, flexBasis: 240, gap: 3 }}>
        <Text style={s.td}>{[item.label, item.operation !== "checks" && range(item)].filter(Boolean).join(" · ")}</Text>
        <Text style={s.label}>{name(item.vehicle)}</Text>
      </View>
      <Badge tone={item.status === "approved" ? "ok" : "danger"} label={item.status === "approved" ? "Approved" : "Rejected"} />
      <Text style={s.label}>{day(item.reviewed_at)}</Text>
      <Button size="small" label="Withdraw" accessibilityLabel={`Withdraw the decision on ${item.label}, ${name(item.vehicle)}`}
        testID={"withdraw-" + item.id} disabled={busy} onPress={() => choose({ item, action: "withdraw" })} />
    </View>)}
  </Card>;
}

function Queue({ generation }: { generation: number }) {
  const { s } = useAdminUi();
  const [query, setQuery] = useState({ offset: 0 });
  const [page, setPage] = useState<Page | null>(null);
  const [decision, choose] = useState<Decision | null>(null);
  const [message, setMessage] = useState("");
  const posting = useRef(false);
  const [busy, setBusy] = useState(false);
  const read = useCallback(async (): Promise<Page> =>
    apiFetch(`${BASE}?limit=${LIMIT}&offset=${query.offset}`, { generation }), [generation, query]);
  const loading = useLoadOnOpen(read, { apply: setPage, fail: () => setPage(null) });
  const open = (offset: number, notice = "") => {
    choose(null);
    setMessage(notice);
    setQuery({ offset });
  };
  const review = async (asked: number) => {
    if (!decision || posting.current || asked !== generation) return;
    const { action, item } = decision;
    const withdrawing = decision.action === "withdraw";
    posting.current = true;
    setBusy(true);
    try {
      const made = withdrawing ? (decision.item.status === "approved" ? "approve" : "reject") : action;
      const result = await apiFetch(`${BASE}/${encodeURIComponent(item.id)}/${withdrawing ? "withdraw" : "review"}`, {
        generation, method: "POST", body: JSON.stringify({ decision: made, revision: item.revision,
          ...(decision.action === "withdraw" ? { reviewed_at: decision.item.reviewed_at } : {}) }),
      });
      const expected = withdrawing ? "review" : action === "approve" ? "approved" : "rejected";
      if (result?.status !== expected) throw new Error();
      if (withdrawing) {
        open(0, `${item.label} is back for review.`);
        return;
      }
      const last = page?.rows.length === 1 && !page.more;
      open(last ? Math.max(0, query.offset - LIMIT) : query.offset, `${item.label} ${expected}.`);
    } catch (err) {
      if ((err as { status?: number })?.status === 409) {
        open(0, "That evidence changed or expired. Review the refreshed queue.");
      } else {
        throw new Error("Couldn’t confirm the decision. Close and refresh before trying again.");
      }
    } finally {
      posting.current = false;
      setBusy(false);
    }
  };
  const approve = decision?.action === "approve";
  const withdrawn = decision?.action === "withdraw" ? decision.item.status : null;
  const checks = decision?.item.operation === "checks";
  return <AdminPage scroll testID="recon-review">
    <PageHeader title="Recon review" description="Check vehicle, region, date and repairer. Dealers may already see a provisional average from multiple sites."
      actions={<>
        {query.offset > 0 && <Button label="Previous" disabled={loading || busy} onPress={() => open(query.offset - LIMIT)} />}
        <Button label="Refresh" icon={RefreshCw} disabled={loading || busy} onPress={() => open(0)} />
        {page?.more && <Button label="Next" disabled={loading || busy} onPress={() => open(query.offset + LIMIT)} />}
      </>} />
    {message ? <Text accessibilityRole="alert" style={[s.td, { marginBottom: 12 }]}>{message}</Text> : null}
    {loading ? <TradeAppLoading accessibilityLabel="Loading recon research" /> :
      !page ? <EmptyState icon={RefreshCw} title="Couldn’t load recon research" detail="Select Refresh to try again." /> :
      !page.rows.length ? <EmptyState icon={ClipboardCheck} title={query.offset ? "No more items" : "No pending reviews"} /> :
      <View style={{ gap: 14 }}>
        <Text style={s.label}>Page {1 + query.offset / LIMIT} · {page.rows.length} awaiting review on this page</Text>
        {page.rows.map(item => <Evidence key={item.id} item={item} choose={choose} busy={busy} />)}
      </View>}
    {!loading && !!page?.decided?.length && <View style={{ marginTop: 14 }}>
      <RecentlyDecided items={page.decided} choose={choose} busy={busy} />
    </View>}
    {decision && <ActionDialog visible title={withdrawn ? "Withdraw this decision?" : approve ? "Approve this evidence?" : "Reject this evidence?"}
      message={[name(decision.item.vehicle), decision.item.label, !checks && range(decision.item)].filter(Boolean).join(" · ")}
      note={withdrawn === "approved"
        ? "Dealerships stop seeing this evidence at once, the copy shared with others included, until it is approved again. Accepted costs stay unchanged."
        : withdrawn ? "The evidence goes back for review. Dealers may see a provisional average from multiple sites meanwhile."
        : !approve ? "Exclude this evidence from future estimates. Accepted costs stay unchanged." : checks
        ? "Confirm that the cited sources support each suggested check for this vehicle."
        : "sources" in decision.item && decision.item.sources.some(source => source.guide)
        ? "Check the work, unit and amount on each page. Reject mismatches or starting prices. Guide prices stay indicative after approval."
        : "Confirm comparable South African fitted prices including VAT, labour and the correct parts and repair scope."}
      confirmLabel={withdrawn ? "Withdraw decision" : approve ? "Confirm approval" : "Confirm rejection"} generation={generation}
      onClose={() => choose(null)} run={review} testPrefix="recon-review" />}
  </AdminPage>;
}

export default function ReconReview() {
  const { user } = useAuth();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  return user?.role === "admin" && user.active !== false ? <Queue key={generation} generation={generation} /> : null;
}
