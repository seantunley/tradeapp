/** Receiving dealer. Only open offers compete for the highest figure. Closed deals keep their results. */
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { BuyerStatus } from "../ExternalDealers";
import { SUBMISSION_STATUS } from "../carStatus";
import { ago, rand, signed } from "../format";
import { NavIcon } from "../NavIcon";
import { Reveal } from "../Reveal";
import { Figures, Disclosure, phone as p } from "../Phone";
import { C, HOME } from "../tokens";
import { Btn, Tag } from "../ui";
import { SubmissionAttention } from "../SubmissionAttention";
import { Gallery } from "../give/OpenCar";
import { TrustReportButton } from "../TrustReportButton";
import { Contact, MyOffer, StateCallout, Timeline } from "./parts";
import { PhoneMark } from "../PhoneMark";
import { feedBanner, isOpen, mmCodeOf, type Cover } from "./model";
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
  const state = status.result || c.status === "declined" ? status.text
    : isOpen(c) ? null : c.status === "expired" ? "Expired" : "Closed";
  return (
    <View style={p.edge} testID={`cover-${c.id}`}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={[p.row, { paddingVertical: 12 }]}
      >
        <View style={p.grow}>
          <View style={[p.row, { flexWrap: "wrap", gap: 4 }]}>
            <Text style={p.label}>{name}</Text>
            {status.bought ? (
              <Tag label="Bought" tone="green" />
            ) : best ? (
              <Text style={[p.meta, { color: C.green }]}>Highest</Text>
            ) : null}
          </View>
          <Text style={p.meta}>{[coverAgentName(c), when].filter(Boolean).join(" · ")}</Text>
          {state ? (
            <Text
              testID={status.result ? `cover-result-${c.id}` : undefined}
              style={[p.small, { color: status.bought ? C.green : HOME.hint }]}
            >
              {state}
            </Text>
          ) : null}
        </View>
        <Text style={[p.sub, { maxWidth: "45%" }]}>{rand(c.price_zar)}</Text>
        <NavIcon name={open ? "chevUp" : "down"} color={HOME.hint} size={16} />
      </Pressable>
      <Reveal open={open} style={[p.row, { paddingBottom: 12 }]}>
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

export function ReceivedApp({ x, now, canClose, figures }: { x: VehicleScreen; now: number; canClose: boolean; figures?: React.ReactNode }) {
  const [zoom, setZoom] = useState(false);
  const decided = !!x.committed || x.sub?.deal?.done != null;
  const current = decided ? [] : x.covers.filter(isOpen);
  const past = decided ? x.covers : x.covers.filter((c) => !isOpen(c));
  const banner = feedBanner(x.sub?.feed_until, now);
  const spec = (k: string) => x.specs.find((sp) => sp.k === k)?.v || "—";
  const mm = mmCodeOf(x.sub);
  const limited = x.coverActivity?.truncated || x.v.totalCoverOffers > x.covers.length;
  const row = (c: Cover) => (
    <CoverItem
      key={c.id}
      best={current[0]?.id === c.id}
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
          sub={x.sub}
          title={x.title}
          warmNext
          height={200}
          thumbs={false}
          flat
          preview={{ open: zoom, setOpen: setZoom, arrowsOnPhoto: true }}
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
        {x.sub?.vin ? <FactRow testID="vehicle-vin" items={[["VIN", String(x.sub.vin), 1, true]]} /> : null}
        {/* TransUnion trade and retail sit straight under the four facts (owner, 18 Dec 2026, #1339). */}
        {figures}
        {decided || x.stage === "await" ? <StateCallout x={x} /> : null}
        <Figures
          items={[
            [
              decided ? "Highest received" : "Highest cover",
              rand(decided ? past[0]?.price_zar : current[0]?.price_zar),
              C.green,
            ],
            ["My offer", rand(x.offer.saved)],
          ]}
        />
        {canClose ? (
          <View style={p.row}>
            <Btn
              kind="graphite"
              small
              icon="x"
              label={SUBMISSION_STATUS.nodeal.label}
              disabled={x.outcome.saving}
              onPress={x.sheet.noDeal}
              style={[p.btn, p.grow]}
              textStyle={{ color: C.amber, flexShrink: 1 }}
              testID="no-deal"
            />
            <Btn
              kind="primary"
              small
              icon="check"
              label={SUBMISSION_STATUS.done.label}
              disabled={x.outcome.saving}
              onPress={x.sheet.record}
              style={[p.btn, p.primary, p.grow]}
              textStyle={{ flexShrink: 1 }}
              testID="record-sale"
            />
          </View>
        ) : null}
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
            <View style={[p.row, p.edge, { paddingVertical: 6 }]}>
              {current.length ? <PhoneMark key={current[0].id} kind="received" size={25} /> : null}
              <Text accessibilityRole="header" style={[p.sub, p.grow]}>
                {current.length
                  ? `${current.length} cover${current.length === 1 ? "" : "s"} received`
                  : "No covers received"}
              </Text>
              {current.length > 1 ? <Text style={p.meta}>Highest first</Text> : null}
            </View>
            {current.map(row)}
          </View>
        ) : null}
        {past.length ? (
          <Disclosure
            key={decided ? "results" : "past"}
            initiallyOpen={decided}
            title={decided ? "Cover results" : "Other covers"}
            summary={String(past.length)}
          >
            {past.map(row)}
          </Disclosure>
        ) : null}
        <TrustReportButton
          block
          preview
          waiting={x.historyArriving}
          onPress={x.openTrustReport}
          testID="download-pdf"
        />
        <View>
          <Disclosure
            initiallyOpen={decided || !x.canEdit}
            title="My offer to customer"
            summary={x.offer.dirty ? "Unsaved" : rand(x.offer.saved)}
          >
            <MyOffer x={x} />
          </Disclosure>
          <Disclosure card title="Timeline" summary={x.statusBadge.label}>
            <Timeline track={x.track} />
          </Disclosure>
        </View>
      </View>
    </>
  );
}
