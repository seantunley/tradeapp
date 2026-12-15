import { Text, View } from "react-native";
import MessageCircle from "lucide-react-native/icons/message-circle";
import { modelLabel } from "@/src/utils/carName";
import { buildWhatsappUrl } from "@/src/utils/whatsapp";
import { Badge, Button, Card, formatRand, useAdminUi } from "@/src/features/admin-shell/ui";
import { Cols, Kv, Link, Muted, Plain, Rows, Strong, type Column } from "./parts";
import { coverEarlier, coverFacts, coverStatus, fullTime, IN_PROGRESS_TEXT, offerInfo, outcomeOf, shortTime, type Car, type CoverBook, type CoverRow } from "./model";

/** A cover agent's WhatsApp link, the message as the old page built it; none without a phone number. */
export function coverWhatsappUrl(c: CoverRow, car: Car): string | null {
  if (!(c.agent_phone || "").replace(/\D/g, "")) return null;
  const message = `Hi ${c.agent_name || "there"}, regarding your cover of R${c.price_zar.toLocaleString()} on ${car.reference || "our vehicle"} (${[car.make_name, car.derivative_name || modelLabel(car.model_name)].filter(Boolean).join(" ")}).`;
  return buildWhatsappUrl(c.agent_phone!, message);
}

/** Covers: every cover with its dealership, agent, amount, state and a way to reach the agent; the outcome; My Offer. */
export function CoversTab({ car, book }: { car: Car; book: CoverBook }) {
  const { c } = useAdminUi();
  const covers = book.rows;
  const facts = coverFacts(covers, book.counts);
  const outcome = outcomeOf(car.deal, covers);
  const offer = offerInfo(car);
  const history: { price_zar: number; at?: string; by_name?: string }[] = Array.isArray(car.deal?.dealer_offer_history) ? car.deal.dealer_offer_history : [];
  const earlier = [...history].sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? ""))).slice(1);
  const columns: Column<CoverRow>[] = [
    { key: "dealership", label: "Dealership", flex: 2, render: (r) => <Strong>{r.agent_dealership_name || "—"}</Strong> },
    { key: "agent", label: "Agent", flex: 2, render: (r) => (
      <View>
        <Plain>{r.agent_name || "—"}</Plain>
        {r.agent_phone ? <Text style={{ color: c.textSecondary, fontSize: 12.5 }}>{r.agent_phone}</Text> : null}
      </View>
    ) },
    { key: "cover", label: "Cover", flex: 1, align: "right", render: (r) => {
      const was = coverEarlier(r);
      return (
        <View style={{ alignItems: "flex-end" }}>
          <Plain right>{formatRand(r.price_zar)}</Plain>
          {was != null ? <Text style={{ color: c.textSecondary, fontSize: 12.5 }}>was {formatRand(was)}</Text> : null}
        </View>
      );
    } },
    { key: "placed", label: "Placed", flex: 1, render: (r) => <Text style={{ color: c.textSecondary, fontSize: 14 }}>{shortTime(r.created_at)}</Text> },
    { key: "status", label: "Status", flex: 1, render: (r) => { const s = coverStatus(r); return <Badge label={s.label} tone={s.tone} testID={`admin-cover-status-${r.id}`} />; } },
    { key: "wa", label: "", flex: 1, align: "right", render: (r) => {
      const url = coverWhatsappUrl(r, car);
      return url ? (
        <Button size="small" icon={MessageCircle} label="WhatsApp" testID={`admin-cover-whatsapp-${r.id}`}
          onPress={() => { if (typeof window !== "undefined") window.open(url, "_blank"); }} />
      ) : null;
    } },
  ];
  return (
    <View style={{ gap: 16 }}>
      <Card title="Covers" flush
        description={`${car.unseen ? "Subject to view: the car was loaded unseen. " : ""}Covers stay open until the outcome is recorded.`}>
        {book.status === "loading" ? <View style={{ padding: 16 }}><Muted>Loading the covers…</Muted></View>
          : book.status === "failed" ? (
            <View style={{ padding: 16, flexDirection: "row", gap: 8, alignItems: "center" }}>
              <Muted>Couldn&apos;t load the covers.</Muted>
              <Link label="Try again" onPress={book.reload} testID="admin-covers-tab-retry" />
            </View>
          ) : covers.length ? (
            <>
              <Rows columns={columns} rows={covers} rowKey={(r) => r.id} />
              {facts.total > facts.shown ? (
                <View style={{ padding: 16 }} testID="admin-covers-truncated">
                  <Muted>{`Showing ${facts.shown} of ${facts.total} covers: every open cover first, highest first, then the accepted one. The rest are not listed here.`}</Muted>
                </View>
              ) : null}
            </>
          ) : <View style={{ padding: 16 }}><Muted>No covers have been given on this car.</Muted></View>}
      </Card>
      <Cols>
        <Card title="Outcome" testID="admin-deal-tracking">
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: "row" }}>
              <Badge label={outcome.label} tone={outcome.state === "done" ? "ok" : "neutral"} testID="admin-outcome-card-state" />
            </View>
            {outcome.state === "done" ? (
              <Kv rows={[["Buyer", outcome.buyer ?? "Not recorded"], ["Agreed price", outcome.price != null ? formatRand(outcome.price) : "Not recorded"], ...(car.deal?.updated_at ? [["Recorded", fullTime(car.deal.updated_at)] as [string, string]] : [])]} />
            ) : outcome.state === "nodeal" ? (
              <Kv rows={[["Reason", outcome.reason ?? ""]]} />
            ) : (
              <Muted>{IN_PROGRESS_TEXT}</Muted>
            )}
          </View>
        </Card>
        <Card title="My Offer">
          {offer.current != null ? (
            <Kv rows={[
              ["Current", `${formatRand(offer.current)}${offer.at ? `, ${fullTime(offer.at)}` : ""}`],
              ...earlier.map((h, i) => [i === 0 ? "Earlier" : "", `${formatRand(h.price_zar)}${h.at ? `, ${fullTime(h.at)}` : ""}`] as [string, string]),
              ...(offer.by ? [["Recorded by", offer.by] as [string, string]] : []),
            ]} />
          ) : <Muted>The dealer has not recorded an offer.</Muted>}
        </Card>
      </Cols>
    </View>
  );
}
