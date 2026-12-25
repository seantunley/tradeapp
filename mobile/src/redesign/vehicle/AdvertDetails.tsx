/**
 * What a listing says about its car, under its card and in a popup (#1529), from the mockup the owner approved on
 * 25 December 2026: AutoTrader's previous owners, service history, last updated and seller's note; WeBuyCars' condition
 * grade, service history and roadworthy issues, from its own inspection.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import type { HeldDetails } from "@/src/features/vehicle/advertDetails";
import { SITE_META, type ListingsSite } from "@/src/features/vehicle/liveListingsNames";
import { sastLocaleDateString } from "@/src/utils/sast";
import { body, heading } from "../fonts";
import { Sheet } from "../Sheet";
import { C, useDesk } from "../tokens";
import { Btn, Row, Rows } from "../ui";

/** WeBuyCars' own inspection, part of its search answer. */
export type ListingCondition = {
  grade: number | null; wear: string | null; category: string | null; service: string | null;
  serviced_on: string | null; serviced_km: number | null; issues: { name: string; note: string | null }[]; issue_count: number | null;
};
type Fact = [label: string, value: string | null];

const day = (v: string | null) =>
  v ? sastLocaleDateString(v, "en-ZA", { day: "numeric", month: "short", year: "numeric" }).replace(/^0/, "") : null;
const issuesOf = (c: ListingCondition) => (c.issue_count == null ? null : c.issue_count === 0 ? "None listed" : String(c.issue_count));

function factsOf(details: HeldDetails, condition?: ListingCondition | null): Fact[] {
  if (condition) return [["Condition grade", condition.grade ? `${condition.grade} of 5` : null], ["Service history", condition.service],
    ["Roadworthy issues", issuesOf(condition)]];
  const d = details === "loading" ? null : details, wait = details === "loading" ? "…" : null;
  return [["Previous owners", d?.owners == null ? wait : String(d.owners)], ["Service history", d?.service ?? wait],
    ["Last updated", day(d?.updated ?? null) ?? wait]];
}

function Facts({ facts, boxed }: { facts: Fact[]; boxed?: boolean }) {
  const desk = useDesk();
  return (
    <View style={[s.facts, desk ? { gap: boxed ? 36 : 28 } : s.spread, boxed && s.box]}>
      {facts.map(([label, value]) => (
        <View key={label} style={{ flexShrink: 1 }}>
          <Text style={[s.label, !desk && { fontSize: 12 }]}>{label}</Text>
          <Text style={[s.value, !desk && { fontSize: 13 }, !value && s.none]}>{value ?? "Not stated"}</Text>
        </View>
      ))}
    </View>
  );
}

/** Under a listing's card: its details and the button to read more. Nothing for a site that gives none. */
export function AdvertFacts({ site, details, condition, title, onLoad, onRead }: {
  site: ListingsSite; details: HeldDetails; condition?: ListingCondition | null; title: string; onLoad: () => void; onRead: () => void;
}) {
  const desk = useDesk();
  if (site !== "autotrader" && !condition) return null;
  const button = (label: string, icon: "chat" | "eye" | undefined, onPress: () => void, testID: string) => (
    <Btn small block={!desk} icon={icon} label={label} onPress={onPress} testID={testID} accessibilityLabel={`${label}: ${title}`} />
  );
  return (
    <View style={[s.more, desk ? s.moreDesk : { gap: 12 }]} testID="advert-facts">
      {condition || details ? <Facts facts={factsOf(details, condition)} /> : details === null ? (
        <Text style={[s.small, desk && { flex: 1 }]}>This advert&apos;s details couldn&apos;t be loaded.</Text>
      ) : null}
      {condition ? button("Condition details", "eye", onRead, "advert-condition-open")
        : details === undefined ? button("Show details", undefined, onLoad, "advert-details-load")
          : details === null ? button("Try again", undefined, onLoad, "advert-details-retry")
            : details !== "loading" && details.note ? button("Seller’s note", "chat", onRead, "advert-note-open") : null}
    </View>
  );
}

/** The popup: the seller's own words, or WeBuyCars' findings. */
export function AdvertSheet({ open, onClose, onOpenAdvert, site, title, line, details, condition }: {
  open: boolean; onClose: () => void; onOpenAdvert: () => void; site: ListingsSite; title: string; line: string;
  details: HeldDetails; condition?: ListingCondition | null;
}) {
  const name = SITE_META[site].label;
  const served = condition ? [day(condition.serviced_on), condition.serviced_km ? `${condition.serviced_km.toLocaleString("en-ZA")} km` : null].filter(Boolean).join(" at ") : "";
  const row = (label: string, value: string | null) => <Row label={label} value={<Text style={s.rowValue}>{value || "Not stated"}</Text>} />;
  return (
    <Sheet open={open} onClose={onClose} title={condition ? "Condition details" : "Seller’s note"} accent={C.sky} icon={condition ? "eye" : "chat"} testID="advert-sheet"
      actions={<>
        <Btn block icon="external" label={`Open advert on ${name}`} onPress={onOpenAdvert} testID="advert-sheet-open" />
        <Btn block label="Close" onPress={onClose} testID="advert-sheet-close" />
      </>}>
      <View style={{ gap: 14 }}>
        <View style={{ gap: 4 }}>
          <Text style={s.title}>{title}</Text>
          <Text style={s.line}>{line}</Text>
        </View>
        {condition ? (
          <>
            <Rows>
              {row("Condition grade", condition.grade ? `${condition.grade} of 5` : null)}
              {row("Condition note", condition.wear)}
              {row(`${name} category`, condition.category)}
              {row("Service history", condition.service)}
              {served ? row("Last service", served) : null}
              {row("Roadworthy issues", issuesOf(condition))}
            </Rows>
            {condition.issues.length ? (
              <View style={s.box} testID="advert-issues">
                {condition.issues.map((i, n) => (
                  <View key={i.name} style={[s.issue, n > 0 && s.issueNext]}>
                    <Text style={s.value}>{i.name}</Text>
                    {i.note ? <Text style={s.small}>{i.note}</Text> : null}
                  </View>
                ))}
              </View>
            ) : null}
            <Text style={s.small}>{`From ${name}’ own inspection. TradeAPP hasn’t checked it.`}</Text>
          </>
        ) : details && details !== "loading" ? (
          <>
            <Facts boxed facts={factsOf(details)} />
            <Text style={s.words} selectable>{details.note}</Text>
            <Text style={s.small}>{`Written by the seller on ${name}. TradeAPP hasn’t checked it.`}</Text>
          </>
        ) : null}
      </View>
    </Sheet>
  );
}

/** Amber, over a listing's own spec pill: what its note says happened to the car. */
export const warningPill = { ...body(600), color: C.void, backgroundColor: C.amber, borderColor: C.amber };

const s = StyleSheet.create({
  more: { borderTopWidth: 1, borderTopColor: C.mist, marginTop: 10, paddingTop: 10 },
  moreDesk: { flexDirection: "row", alignItems: "center", gap: 24 },
  facts: { flexDirection: "row", flex: 1, minWidth: 0 },
  spread: { flexGrow: 0, flexShrink: 0, flexBasis: "auto", justifyContent: "space-between", gap: 8 },
  box: { borderWidth: 1, borderColor: C.mist, borderRadius: 12, backgroundColor: C.void, paddingVertical: 12, paddingHorizontal: 14 },
  label: { ...body(400), fontSize: 13, lineHeight: 18, color: C.sand },
  value: { ...body(600), fontSize: 14, lineHeight: 20, color: C.white },
  none: { ...body(400), color: C.sand },
  small: { ...body(400), fontSize: 13, lineHeight: 19, color: C.sand },
  title: { ...heading(600), fontSize: 22, lineHeight: 27, color: C.white },
  line: { ...body(400), fontSize: 14, lineHeight: 21, color: C.sand },
  words: { ...body(400), fontSize: 16, lineHeight: 25, color: C.paper },
  rowValue: { ...body(600), fontSize: 14, lineHeight: 20, color: C.white, textAlign: "right", flexShrink: 1 },
  issue: { gap: 2 },
  issueNext: { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: C.mist },
});
