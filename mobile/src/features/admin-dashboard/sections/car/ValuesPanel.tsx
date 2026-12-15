import { useState } from "react";
import { Text, View } from "react-native";
import { Button, Card, formatRand, useAdminUi } from "@/src/features/admin-shell/ui";
import { Kv, Link, Muted, NUMS } from "./parts";
import { fullTime, lookupResult, marketGuide, offerInfo, shortTime, tuCard, valuationInfo, type Car, type CarRecords } from "./model";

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
export function ValuesPanel({ car, records, onHistory }: { car: Car; records: CarRecords | null; onHistory: () => void }) {
  const { c } = useAdminUi();
  const [lookups, setLookups] = useState(false);
  const tu = tuCard(car);
  const val = valuationInfo(car);
  const offer = offerInfo(car);
  const guide = marketGuide(car);
  const looked = records?.tu_lookups;
  return (
    <View testID="admin-price-panel" style={{ gap: 16 }}>
      <Card title="TransUnion" description="What dealers see as TransUnion's value" testID="admin-tu-card">
        {tu.state === "found" ? (
          <>
            <Figure label="Trade" value={formatRand(tu.trade)} big />
            <Figure label="Retail" value={formatRand(tu.retail)} big />
            <Figure label="New list price" value={formatRand(tu.listPrice)} />
          </>
        ) : (
          <View style={{ gap: 4 }}>
            <Text style={{ color: c.text, fontSize: 16, fontWeight: "700" }}>No TransUnion value</Text>
            {tu.noCarForVin ? <Muted>TransUnion has no car for this VIN.</Muted> : null}
          </View>
        )}
        <Sep />
        <Kv
          rows={[
            ["M&M code", tu.mmCode ?? "Not on the car"],
            ...(tu.foundBy ? [["Found by", tu.foundBy === "M&M code" ? "M&M code (VIN not on TransUnion's file)" : "VIN"] as [string, string]] : []),
            [tu.state === "found" ? "Looked up" : "Last tried", tu.fetchedAt || car.tu_values_last_attempt_at ? fullTime(tu.fetchedAt ?? car.tu_values_last_attempt_at) : "Not yet"],
          ]}
        />
        {looked ? (
          <View style={{ marginTop: 12, gap: 10 }}>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Button size="small" label={`Lookups (${looked.length})`} testID="admin-tu-lookups" onPress={() => setLookups((v) => !v)} />
            </View>
            {lookups ? (
              <View style={{ gap: 6 }}>
                {looked.length === 0 ? <Muted>No lookups on record.</Muted> : null}
                {looked.map((l, i) => (
                  <View key={i}>
                    <Text style={{ color: c.text, fontSize: 13 }}>
                      {shortTime(l.at)} · {lookupResult(l.result)}
                      {l.trade_zar != null ? ` · trade ${formatRand(l.trade_zar)}` : ""}
                    </Text>
                    <Muted>{[l.mm_used ? `by M&M code ${l.mm_used}` : "by VIN", l.who].filter(Boolean).join(" · ")}</Muted>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </Card>

      <Card title="Valuation" description="TradeAPP's figure on the Trust Report" testID="admin-valuation">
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
            <Muted style={{ marginTop: 8 }}>
              Internal guide{guide.at ? `, ${fullTime(guide.at)}` : ""} · dealers see it only as the estimate when TransUnion has no value
            </Muted>
          </>
        ) : (
          <Muted>No market guide figures for this car.</Muted>
        )}
      </Card>
    </View>
  );
}
