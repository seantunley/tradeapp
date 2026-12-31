/** Receiving dealer. Only open offers compete for the highest figure. Closed deals keep their results. */
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { BuyerStatus } from "../ExternalDealers";
import { ago, rand, signed } from "../format";
import { NavIcon } from "../NavIcon";
import { PoliceVin } from "../PoliceVin";
import { Reveal } from "../Reveal";
import { useCoverSignal } from "../useCoverSignal";
import { Figures, Disclosure, phone as p } from "../Phone";
import { C, HOME, vehicleColors } from "../tokens";
import { Btn, Tag } from "../ui";
import { SubmissionAttention } from "../SubmissionAttention";
import { Gallery } from "../give/OpenCar";
import type { DetailPhotos } from "./useDetailPhotos";
import { Contact, StateCallout } from "./parts";
import { useExternalCoverSheets } from "./ExternalCovers";
import { externalColor, externalStatus, externalTime, type ExternalCover } from "./useExternalCovers";
import { feedBanner, isOpen, mmCodeOf, serviceRows, type Cover } from "./model";
import { coverDealerName, coverAgentName, coverStatus } from "./view";
import type { VehicleScreen } from "./useVehicleScreen";

export function CoverItem({
  c,
  best,
  deal,
  valuation,
  now,
}: {
  c: Cover;
  best: boolean;
  deal: VehicleScreen["sub"]["deal"];
  valuation: number | null;
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const status = coverStatus(c, deal);
  const name = coverDealerName(c);
  const when = ago(c.updated_at || c.created_at, now);
  const state = status.result || !isOpen(c) ? status.text : null;
  return (
    <View style={best ? leading.card : p.edge} testID={`cover-${c.id}`}>
      {best && <LinearGradient colors={vehicleColors.highestCover.surface} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0.25 }}
        pointerEvents="none" style={StyleSheet.absoluteFill} />}
      <Pressable
        accessibilityRole="button"
        accessibilityHint={best ? "Highest cover" : undefined}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={[p.row, best ? leading.row : { paddingVertical: 12 }]}
      >
        <View style={p.grow}>
          <View style={[p.row, { flexWrap: "wrap", gap: 4 }]}>
            <Text style={p.label}>{name}</Text>
            {status.bought ? (
              <Tag label="Bought" tone="green" />
            ) : null}
          </View>
          <Text style={[p.meta, best && leading.meta]}>{[coverAgentName(c), when].filter(Boolean).join(" · ")}</Text>
          {state ? (
            <Text
              testID={status.result ? `cover-result-${c.id}` : undefined}
              style={[p.small, { color: status.bought ? C.green : HOME.hint }]}
            >
              {state}
            </Text>
          ) : null}
        </View>
        <Text style={[p.sub, { maxWidth: "45%" }, best && leading.amount]}>{rand(c.price_zar)}</Text>
        <NavIcon name={open ? "chevUp" : "down"} color={HOME.hint} size={16} />
      </Pressable>
      <Reveal open={open} style={[p.row, { paddingBottom: 12 }, best && { paddingHorizontal: 12 }]}>
          <View style={p.grow}>
            <Text style={p.small}>
              {[c.agent_dealership_province, c.agent_phone].filter(Boolean).join(" · ") ||
                "No contact details supplied"}
            </Text>
            {valuation != null ? (
              <Text style={p.meta}>
                {c.price_zar === valuation ? "At trade value" : signed(c.price_zar - valuation) + " vs trade"}
              </Text>
            ) : null}
            {c.status === "declined" && deal?.done == null ? (
              <Text style={p.meta}>The dealer can offer another price while this car is open for covers.</Text>
            ) : null}
          </View>
          <Contact name={c.agent_name || name} phone={c.agent_phone} />
      </Reveal>
    </View>
  );
}

/** An outside dealer's cover, in the same list. It opens its own sheet: confirmation, amount, removal. */
function ExternalCoverItem({ c, best, now, onPress }: { c: ExternalCover; best: boolean; now: number; onPress: () => void }) {
  return (
    <View style={best ? leading.card : p.edge}>
      {best && <LinearGradient colors={vehicleColors.highestCover.surface} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0.25 }}
        pointerEvents="none" style={StyleSheet.absoluteFill} />}
      <Pressable accessibilityRole="button" onPress={onPress} testID={`external-cover-${c.id}`} accessibilityHint={best ? "Highest cover" : undefined}
        accessibilityLabel={`External cover from ${c.dealer}, ${rand(c.amount)}, ${externalStatus(c)}`}
        style={[p.row, best ? leading.row : { paddingVertical: 12 }]}>
        <View style={p.grow}>
          <Text style={p.label}>{c.dealer}</Text>
          <Text style={[p.meta, best && leading.meta]}>{[c.person, ago(externalTime(c), now)].filter(Boolean).join(" · ")}</Text>
          <Text style={[p.small, { color: externalColor(c) }]}>External · {externalStatus(c)}</Text>
        </View>
        <Text style={[p.sub, { maxWidth: "45%" }, best && leading.amount]}>{rand(c.amount)}</Text>
        <NavIcon name="chevron" color={HOME.hint} size={16} />
      </Pressable>
    </View>
  );
}

const leading = StyleSheet.create({
  card: { borderWidth: 1, borderColor: vehicleColors.highestCover.edge, borderLeftWidth: 4, borderLeftColor: HOME.tiles.get.light,
    borderRadius: 12, overflow: "hidden" },
  row: { minHeight: 70, paddingVertical: 14, paddingLeft: 13, paddingRight: 9, gap: 7 },
  meta: { fontSize: 12, lineHeight: 17, marginTop: 3 },
  amount: { fontSize: 26, lineHeight: 34, color: HOME.tiles.get.light, textAlign: "right" },
});

type Fact = readonly [label: string, value: string, flex: number, mono?: boolean];

/** One strip of fact blocks under the car's title: values wrap rather than cut off on narrow phones. */
function FactRow({ items, testID }: { items: readonly Fact[]; testID: string }) {
  return (
    <View style={[p.card, p.row, { gap: 0, alignItems: "stretch", paddingHorizontal: 0, paddingVertical: 10 }]} testID={testID}>
      {items.map(([k, v, flex, mono], i) => (
        <View key={k} style={[{ flex, minWidth: 0, paddingHorizontal: 8, gap: 2 }, i > 0 && { borderLeftColor: HOME.edge, borderLeftWidth: 1 }]}>
          <Text style={[p.meta, { fontSize: 12, lineHeight: 16 }]}>{k}</Text>
          <Text style={[p.label, { fontSize: 13, lineHeight: 18 }, mono && { letterSpacing: 0.6 }]}>{v}</Text>
        </View>
      ))}
    </View>
  );
}

export function ReceivedApp({ x, now, figures, gallery }: {
  x: VehicleScreen; now: number; figures?: React.ReactNode; gallery: DetailPhotos["gallery"];
}) {
  const decided = !!x.committed || x.sub?.deal?.done != null;
  useCoverSignal(decided ? null : x.sub.id, "dealer_version",
    version => x.outcome.saving ? Promise.resolve("busy") : x.v.checkCovers(version));
  const current = decided ? [] : x.covers.filter(isOpen);
  const past = decided ? x.covers : x.covers.filter((c) => !isOpen(c));
  const banner = feedBanner(x.sub?.feed_until, now);
  const spec = (k: string) => x.specs.find((sp) => sp.k === k)?.v || "—";
  const mm = mmCodeOf(x.sub);
  const services = serviceRows(x.sub);
  const limited = x.coverActivity?.truncated || x.v.totalCoverOffers > x.covers.length;
  const external = useExternalCoverSheets(x);
  const top = current[0]?.price_zar === x.highest ? null : x.external.items.find(c => c.phase === "matched" && c.amount === x.highest);
  const outside = x.external.items.map(c => ({ price: c.amount,
    node: <ExternalCoverItem key={c.id} c={c} best={!decided && c === top} now={now} onPress={() => external.show(c.id)} /> }));
  // One list, highest first; the sort keeps the server's order for equal prices.
  const merged = (list: Cover[]) => [...list.map(c => ({ price: c.price_zar, node: row(c) })), ...outside].sort((a, b) => b.price - a.price).map(r => r.node);
  const shown = current.length + (decided ? 0 : outside.length);
  const row = (c: Cover) => (
    <CoverItem
      key={c.id}
      best={current[0]?.id === c.id && c.price_zar === x.highest}
      deal={x.sub?.deal}
      valuation={x.valuation}
      c={c}
      now={now}
    />
  );
  return (
    <>
      <View>
        <Gallery
          {...gallery}
          title={x.title}
          warmNext
          height={200}
          thumbs={false}
          flat
        />
        {/* The status sits on the photo, bottom right (owner, 16 Dec 2026, #1220). */}
        <View pointerEvents="box-none" style={{ position: "absolute", right: 12, bottom: 12 }}>
          <Tag {...x.statusBadge} testID="vehicle-status" />
        </View>
      </View>
      <View style={[p.page, { gap: 11 }]}>
        {/* The reference is in the header (#1215), so it is not repeated here (owner, 16 Dec 2026, #1241). */}
        {!decided && banner ? <Text style={p.meta}>{banner.title}</Text> : null}
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={p.name}>
            {x.title}
          </Text>
          <Text style={p.small}>{x.meta}</Text>
          {x.needsCheck ? <View style={[p.row, { marginTop: 3 }]}><SubmissionAttention /></View> : null}
        </View>
        {/* Four facts from Identity & mileage where the status and plate were (owner, 16 Dec 2026, #1220). */}
        {/* Widths follow the usual lengths (Fuel is short) and values wrap rather than cut off on narrow phones. */}
        <FactRow testID="vehicle-facts" items={([["Condition", 1], ["Mileage", 1.1], ["Fuel", 0.85], ["Transmission", 1.15]] as const)
          .map(([k, flex]) => [k, spec(k), flex])} />
        {/* Colour, service history, the M&M code when known, and the VIN replace Identity & mileage (owner, 18 Dec 2026, #1342). */}
        <FactRow testID="vehicle-facts-more" items={[["Colour", spec("Colour"), 1], ["Service history", spec("Service history"), 1.3],
          ...(mm ? [["M&M code", mm, 1, true] as Fact] : [])]} />
        {services.length ? <FactRow testID="vehicle-services" items={services.map(([label, value]) => [label, value, 1] as const)} /> : null}
        {x.sub?.vin ? <FactRow testID="vehicle-vin" items={[["VIN", String(x.sub.vin), 1, true]]} /> : null}
        <PoliceVin vin={x.sub?.vin} style={p.card} />
        {decided || x.stage === "await" ? <StateCallout x={x} /> : null}
        {/* TransUnion trade and retail share this block, just above the covers (owner, 23 Dec 2026; was under the facts, #1339). */}
        <Figures
          items={[
            [
              decided ? "Highest received" : "Highest cover",
              rand(x.highest),
              C.green,
            ],
            ["My offer", rand(x.offer.saved)],
          ]}
        >{figures}</Figures>
        {/* Deal Done and No Deal sit in the bottom bar (owner, 20 Dec 2026, #1399). */}
        {x.committed && x.canEdit && x.outcome.outsideSale ?
          <BuyerStatus id={x.sub.id} vehicleDealershipId={x.sub.dealership_id}
            key={x.sub.id + x.sub.deal.updated_at} reopen={x.outcome.reopenOutside}
            choose={(revision, reason) => x.sheet.reviewBuyer(x.sub.deal.sale_price_zar, revision, reason)} /> : null}
        {x.committed && x.canEdit && !x.outcome.outsideSale ? (
          <Btn
            kind="link"
            label="Change outcome"
            onPress={x.outcome.reopen}
            disabled={x.outcome.saving}
            testID="change-outcome"
          />
        ) : null}
        {limited ? <Text style={p.meta}>Showing {x.covers.length} covers, open covers first.</Text> : null}
        {!decided ? (
          <View>
            <View style={[p.row, shown ? { marginBottom: 9 } : [p.edge, { paddingVertical: 6 }]]}>
              <Text accessibilityRole="header" style={[p.sub, p.grow, shown > 0 && { fontSize: 21, lineHeight: 27 }]}>
                {shown
                  ? `${x.coverCount} cover${x.coverCount === 1 ? "" : "s"} received`
                  : x.v.coversLoadedAt === undefined ? "Loading covers…"
                  : x.v.coversLoadedAt === null ? "Unable to load covers"
                  : past.length ? "No open covers" : "No covers received"}
              </Text>
              {external.add ?? (shown > 1 ? <Text style={p.meta}>Highest first</Text> : null)}
            </View>
            {merged(current)}
            {x.v.coversLoadedAt === null ? <Btn kind="link" label="Retry covers" onPress={() => void x.v.loadCoverOffers()} /> : null}
          </View>
        ) : null}
        {external.retry}
        {external.sheets}
        {past.length || (decided && outside.length) ? (
          <Disclosure
            key={decided ? "results" : "past"}
            initiallyOpen={decided}
            title={decided ? "Cover results" : "Other covers"}
            summary={String(past.length + (decided ? outside.length : 0))}
          >
            {decided ? merged(past) : past.map(row)}
          </Disclosure>
        ) : null}
      </View>
    </>
  );
}
