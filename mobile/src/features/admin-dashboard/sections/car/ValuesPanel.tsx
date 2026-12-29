import { useState } from "react";
import { View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { apiFetch } from "@/src/api";
import { useDialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { Button, Card, formatRand, useAdminUi } from "@/src/features/admin-shell/ui";
import { Kv, Link, Muted, NUMS } from "./parts";
import { fullTime, lookupResult, lookupWay, marketGuide, offerInfo, shortTime, tuCard, tuLookupOutcome, tuLookupPatch, valuationInfo, type Car, type CarRecords } from "./model";
import type { Lazy } from "./useLazyRead";
import { tuGuide } from "@/src/features/vehicle/tuAnswer";

/**
 * "Look up again" (#1126): TransUnion asked once more for this car, through the dealer's Refresh path
 * (POST /api/kredo/tu-values). That path claims the lookup on the car, so two clicks never both pay, reuses an answer
 * for the same details from the last 10 minutes, and keeps the hourly cap. It changes TransUnion's figures only, never
 * the valuation on the Trust Report, and records no charge. Asked first, since a fresh answer is paid for.
 */
function useTuLookup(car: Car, onLookedUp: (patch: Car) => void) {
  const dlg = useDialog();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy || !car.id) return;
    const ok = await dlg.confirm({
      title: "Look up TransUnion again?",
      message: "This asks TransUnion for this car's values now, a paid lookup. Dealers then see TransUnion's new figures; the valuation on the Trust Report does not change. An answer from the last 10 minutes is shown again, not paid for twice.",
      confirmLabel: "Look up",
    });
    if (!ok) return;
    const generation = authGeneration();
    setBusy(true);
    try {
      const r = await apiFetch("/api/kredo/tu-values", { method: "POST", body: JSON.stringify({ submission_id: car.id }), generation });
      if (generation !== authGeneration()) return;
      onLookedUp(tuLookupPatch(r));
      const got = tuLookupOutcome(r);
      if (got.kind === "reused") toast.success("Same answer as before", `TransUnion was asked ${got.at ? shortTime(got.at) : "a few minutes ago"}. Not paid for again.`);
      else if (got.kind === "found") toast.success("TransUnion looked up", `Trade ${formatRand(got.trade)}, retail ${formatRand(got.retail)}.`);
      else toast.success("TransUnion looked up", got.noCarForVin ? "TransUnion has no car for this VIN." : "TransUnion gave no value for this car.");
    } catch (e) {
      if (generation === authGeneration()) toast.error("Couldn't look up TransUnion", e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

/** A figure with its label, the big ones first. */
function Figure({ label, value, big }: { label: string; value: string; big?: boolean }) {
  const { c } = useAdminUi();
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 12, paddingVertical: 2 }}>
      <Text style={{ color: c.textSecondary, fontSize: 14 }}>{label}</Text>
      <Text style={[{ color: c.text, fontSize: big ? 22 : 14, fontWeight: big ? "700" : "400" }, NUMS]}>{value}</Text>
    </View>
  );
}

const Sep = () => {
  const { c } = useAdminUi();
  return <View style={{ height: 1, backgroundColor: c.border, marginVertical: 14 }} />;
};

/**
 * The values panel (#1126): each figure under the name of where it comes from. TransUnion's own answer, TradeAPP's
 * valuation on the car, the dealer's My Offer, and the market guide (not TransUnion). Nothing about buy-in or profit
 * (retired, #819, #833).
 */
export function ValuesPanel({ car, records, onWantRecords, onHistory, onLookedUp }: {
  car: Car; records: Lazy<CarRecords>; onWantRecords: () => void; onHistory: () => void; onLookedUp: (patch: Car) => void;
}) {
  const { c } = useAdminUi();
  const [lookups, setLookups] = useState(false);
  const again = useTuLookup(car, onLookedUp);
  const tu = tuCard(car, formatRand);
  const val = valuationInfo(car);
  const offer = offerInfo(car);
  const guide = marketGuide(car);
  const looked = records.value?.tu_lookups;
  // The lookups come with the car's records: read on the first press here, or when Documents opens; one read for both.
  const toggleLookups = () => {
    if (!lookups) onWantRecords();
    setLookups((v) => !v);
  };
  return (
    <View testID="admin-price-panel" style={{ gap: 16 }}>
      <Card title="TransUnion" description="The guide price dealers see, and the price adjusted for this car" testID="admin-tu-card">
        {tu.state === "found" ? (
          <>
            <Muted>Guide price, shown to dealers</Muted>
            <Figure label="Trade" value={formatRand(tu.trade)} big />
            <Figure label="Retail" value={formatRand(tu.retail)} big />
            <Figure label="New list price" value={formatRand(tu.listPrice)} />
            <Sep />
            <Muted>Adjusted for mileage and condition, not shown to dealers</Muted>
            {tu.adjusted ? (
              <View testID="admin-tu-adjusted">
                <Figure label="Adjusted trade" value={formatRand(tu.adjusted.trade)} big />
                <Figure label="Adjusted retail" value={formatRand(tu.adjusted.retail)} big />
              </View>
            ) : <Muted testID="admin-tu-adjusted-none">Not kept with this lookup. Look up again to see it.</Muted>}
          </>
        ) : (
          <View style={{ gap: 4 }}>
            <Text style={{ color: c.text, fontSize: 16, fontWeight: "700" }}>No current TransUnion value</Text>
            {tu.note ? <Muted>{tu.note}</Muted> : tu.noCarForVin ? <Muted>TransUnion has no car for this VIN.</Muted> : null}
            {tu.previous ? <Muted testID="admin-tu-previous">{tu.previous}. Not shown to dealers as the current value.</Muted> : null}
            {tu.state === "estimate" ? (
              <View testID="admin-tu-estimate" style={{ marginTop: 8 }}>
                <Muted>Dealers see an estimate instead (M&M code, year and model only):</Muted>
                <Figure label="Estimated trade" value={formatRand(tu.trade)} />
                <Figure label="Estimated retail" value={formatRand(tu.retail)} />
              </View>
            ) : null}
          </View>
        )}
        <Sep />
        <Kv
          rows={[
            ["M&M code", tu.mmCode ?? "Not on the car"],
            ...(tu.foundBy ? [["Found by", tu.foundBy !== "M&M code" ? "VIN"
              : tu.vinVariant ? `M&M code (TransUnion matched the VIN to ${tu.vinVariant})` : tu.vinMissed ? "M&M code (VIN not on TransUnion's file)" : "M&M code"] as [string, string]] : []),
            ...(tuGuide(car) ? [["Guide", tuGuide(car)!.replace(" guide", "")] as [string, string]] : []),
            [tu.state === "found" ? "Looked up" : "Last tried", tu.fetchedAt ? fullTime(tu.fetchedAt) : "Not yet"],
          ]}
        />
        <View style={{ marginTop: 12, gap: 10 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button size="small" label="Look up again" testID="admin-tu-lookup-again" loading={again.busy} disabled={again.busy} onPress={again.run} />
            <Button size="small" label={looked ? `Lookups (${looked.length})` : "Lookups"} testID="admin-tu-lookups" onPress={toggleLookups} />
          </View>
          {lookups && records.loading ? <Muted>Loading the lookups…</Muted> : null}
          {lookups && records.failed ? (
            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
              <Muted>Couldn&apos;t load the lookups.</Muted>
              <Link label="Try again" onPress={records.reload} testID="admin-tu-lookups-retry" />
            </View>
          ) : null}
          {looked && lookups ? (
            <View style={{ gap: 6 }}>
              {looked.length === 0 ? <Muted>No lookups on record.</Muted> : null}
              {looked.map((l, i) => (
                <View key={i}>
                  <Text style={{ color: c.text, fontSize: 13 }}>
                    {shortTime(l.at)} · {lookupResult(l.result)}
                    {l.trade_zar != null ? ` · trade ${formatRand(l.trade_zar)}` : ""}
                  </Text>
                  <Muted>{[lookupWay(l), l.who].filter(Boolean).join(" · ")}</Muted>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      </Card>

      <Card title="Valuation" description="TradeApp's figure on the Trust Report" testID="admin-valuation">
        {val.price != null ? <Figure label="At submission" value={formatRand(val.price)} big /> : <Text style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>None set</Text>}
        <Muted style={{ marginTop: 8 }}>{val.source}{val.setAt ? `, set ${fullTime(val.setAt)}` : ""}</Muted>
        <Sep />
        <Muted>
          {val.lastChange
            ? `Last change: ${val.lastChange.from != null ? formatRand(val.lastChange.from) + " to " : ""}${formatRand(val.lastChange.to)}, ${shortTime(val.lastChange.at)}. `
            : val.price == null ? "Nothing to change."
              : car.price_source === "transunion" ? "Set once, from TransUnion's lookup." : "No change since it was set."}
        </Muted>
        <View style={{ marginTop: 6 }}><Link label="History" onPress={onHistory} testID="admin-valuation-history" /></View>
      </Card>

      <Card title="My Offer" description="Recorded by the loading dealer" testID="admin-my-offer">
        {offer.current != null ? (
          <>
            <Figure label="Dealer's offer" value={formatRand(offer.current)} big />
            <Muted style={{ marginTop: 8 }}>
              {[offer.by ? `Recorded by ${offer.by}` : null, offer.at ? fullTime(offer.at) : null].filter(Boolean).join(", ") || "Recorded"}
              {offer.earlier ? ` · earlier ${formatRand(offer.earlier.price)}` : ""}
            </Muted>
          </>
        ) : (
          <Muted>No offer recorded yet.</Muted>
        )}
      </Card>

      <Card title="Market guide" description="Not TransUnion" testID="admin-market-guide">
        {guide.trade != null || guide.retail != null ? (
          <>
            <Figure label="Trade" value={formatRand(guide.trade)} />
            <Figure label="Retail" value={formatRand(guide.retail)} />
            <Muted style={{ marginTop: 8 }}>Internal guide{guide.at ? `, ${fullTime(guide.at)}` : ""}</Muted>
            <Muted testID="admin-market-guide-dealers">{guide.dealers}</Muted>
          </>
        ) : (
          <Muted>No market guide figures for this car.</Muted>
        )}
      </Card>
    </View>
  );
}
