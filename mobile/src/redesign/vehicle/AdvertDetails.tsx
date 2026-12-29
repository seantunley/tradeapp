/**
 * What a listing says about its car, on its card (#1529, #1540): AutoTrader's previous owners, service history and last
 * updated; WeBuyCars' condition, from its own inspection; the condition and roadworthy a Cars.co.za seller chose
 * (#1607). Only the longer reading opens in a popup: the seller's note and
 * the roadworthy issues (owner, 25 December 2026).
 */
import React, { useEffect, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { HeldDetails } from "@/src/features/vehicle/advertDetails";
import { SITE_META, type ListingsSite } from "@/src/features/vehicle/liveListingsNames";
import { sastLocaleDateString } from "@/src/utils/sast";
import { body, heading } from "../fonts";
import { useOnScreen } from "../ListPhoto";
import { Sheet } from "../Sheet";
import { C } from "../tokens";
import { Btn } from "../ui";

/** WeBuyCars' own inspection, part of its search answer. */
export type ListingCondition = {
  grade: number | null; wear: string | null; category: string | null; service: string | null;
  serviced_on: string | null; serviced_km: number | null; issues: { name: string; note: string | null }[]; issue_count: number | null;
};
type Fact = [label: string, value: string | null];

const day = (v: string | null) =>
  v ? sastLocaleDateString(v, "en-ZA", { day: "numeric", month: "short", year: "numeric" }).replace(/^0/, "") : null;
const SETTLE_MS = 200; // a card only flicked past costs no read

const UNDER_PHOTO = 3; // on a phone; the others go beside them, under the car's own words

function factsOf(details: HeldDetails, c?: ListingCondition | null): Fact[] {
  if (c) {
    const served = [day(c.serviced_on), c.serviced_km ? `${c.serviced_km.toLocaleString("en-ZA")} km` : null].filter(Boolean).join(" at ");
    const facts: Fact[] = [["Condition grade", c.grade ? `${c.grade} of 5` : null], ["Category", c.category], ["Service history", c.service],
      ["Condition note", c.wear]];
    if (served) facts.push(["Last service", served]);
    if (!c.issues.length && c.issue_count != null) facts.push(["Roadworthy issues", c.issue_count ? String(c.issue_count) : "None listed"]);
    return facts;
  }
  if (details && "roadworthy" in details) {
    return [["Condition", details.condition], ["Roadworthy", details.roadworthy == null ? null : details.roadworthy ? "Yes" : "No"]];
  }
  const wait = details ? null : "…";
  return [["Previous owners", details?.owners == null ? wait : String(details.owners)], ["Service history", details?.service ?? wait],
    ["Last updated", day(details?.updated ?? null) ?? wait]];
}

const Facts = ({ facts, desk }: { facts: Fact[]; desk: boolean }) => facts.map(([label, value]) => (
  <View key={label}>
    <Text style={[s.label, !desk && s.labelPhone]}>{label}</Text>
    <Text style={[s.value, !desk && s.valuePhone, !value && s.none]}>{value ?? "Not stated"}</Text>
  </View>
));

/** The details on the card: in a row on a desktop, under the photo on a phone. Nothing for a site that gives none. */
export function AdvertFacts({ site, url, details, condition, load, wide }: {
  site: ListingsSite; url: string; details: HeldDetails; condition?: ListingCondition | null; load: (url: string) => void; wide: boolean;
}) {
  const ref = useRef<View>(null);
  const loads = site === "autotrader";
  const on = useOnScreen(ref, !loads);
  useEffect(() => {
    if (!on || !loads) return; // a card that has its details still asks for the ones after it
    const settled = setTimeout(() => load(url), SETTLE_MS);
    return () => clearTimeout(settled);
  }, [on, loads, load, url]);
  if (!condition && !loads && !details) return null;
  if (!condition && details === null) return <View ref={ref} />; // AdvertMore says so
  const facts = factsOf(details, condition);
  return (
    <View ref={ref} style={wide ? s.across : s.under} testID="advert-facts">
      <Facts facts={wide ? facts : facts.slice(0, UNDER_PHOTO)} desk={wide} />
    </View>
  );
}

/** What didn't fit under the photo, and the button to read more: the seller's note or the roadworthy issues. */
export function AdvertMore({ details, condition, title, onRetry, onRead, wide }: {
  details: HeldDetails; condition?: ListingCondition | null; title: string; onRetry: () => void; onRead: () => void; wide: boolean;
}) {
  if (details === null && !condition) {
    return (
      <View style={wide && s.failed}>
        <Text style={s.small}>This advert&apos;s details couldn&apos;t be loaded.</Text>
        <Btn kind="link" small label="Try again" onPress={onRetry} testID="advert-details-retry" accessibilityLabel={`Try again: ${title}`} style={s.again} />
      </View>
    );
  }
  const read = condition ? (condition.issues.length ? `Roadworthy issues (${condition.issues.length})` : null) : details?.note ? "Seller’s note" : null;
  const others = wide || !condition ? [] : factsOf(details, condition).slice(UNDER_PHOTO);
  return (
    <>
      {others.length ? <View style={s.under}><Facts facts={others} desk={false} /></View> : null}
      {read ? <Btn small block={!wide} icon={!condition ? "chat" : wide ? "eye" : undefined} label={read} onPress={onRead} accessibilityLabel={`${read}: ${title}`}
        testID={condition ? "advert-issues-open" : "advert-note-open"} /> : null}
    </>
  );
}

/** The popup: the seller's own words, or the roadworthy issues WeBuyCars found. */
export function AdvertSheet({ open, onClose, onOpenAdvert, site, title, line, details, condition }: {
  open: boolean; onClose: () => void; onOpenAdvert: () => void; site: ListingsSite; title: string; line: string;
  details: HeldDetails; condition?: ListingCondition | null;
}) {
  const name = SITE_META[site].label;
  return (
    <Sheet open={open} onClose={onClose} title={condition ? "Roadworthy issues" : "Seller’s note"} accent={C.sky} icon={condition ? "eye" : "chat"} testID="advert-sheet"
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
          <View style={s.box} testID="advert-issues">
            {condition.issues.map((i, n) => (
              <View key={i.name} style={[s.issue, n > 0 && s.issueNext]}>
                <Text style={s.value}>{i.name}</Text>
                {i.note ? <Text style={s.small}>{i.note}</Text> : null}
              </View>
            ))}
          </View>
        ) : <Text style={s.words} selectable>{details?.note}</Text>}
        <Text style={s.small}>{condition ? `From ${name}’ own inspection. TradeApp hasn’t checked it.` : `Written by the seller on ${name}. TradeApp hasn’t checked it.`}</Text>
      </View>
    </Sheet>
  );
}

/** A desktop card's details and button, under its words. */
export const advertRow = { flexDirection: "row", alignItems: "center", gap: 24, borderTopWidth: 1, borderTopColor: C.mist, marginTop: 10, paddingTop: 10 } as const;

/** Amber, over a listing's own spec pill: what its note says happened to the car. */
export const warningPill = { ...body(600), color: C.void, backgroundColor: C.amber, borderColor: C.amber };

const s = StyleSheet.create({
  across: { flexDirection: "row", flexWrap: "wrap", columnGap: 28, rowGap: 8, flex: 1, minWidth: 0 },
  under: { gap: 6 },
  failed: { flexDirection: "row", alignItems: "center", gap: 14 },
  again: { alignSelf: "flex-start" },
  box: { borderWidth: 1, borderColor: C.mist, borderRadius: 12, backgroundColor: C.void, paddingVertical: 12, paddingHorizontal: 14 },
  label: { ...body(400), fontSize: 13, lineHeight: 18, color: C.sand },
  labelPhone: { fontSize: 12, lineHeight: 16 },
  value: { ...body(600), fontSize: 14, lineHeight: 20, color: C.white },
  valuePhone: { fontSize: 13, lineHeight: 17 },
  none: { ...body(400), color: C.sand },
  small: { ...body(400), fontSize: 13, lineHeight: 19, color: C.sand },
  title: { ...heading(600), fontSize: 22, lineHeight: 27, color: C.white },
  line: { ...body(400), fontSize: 14, lineHeight: 21, color: C.sand },
  words: { ...body(400), fontSize: 16, lineHeight: 25, color: C.paper },
  issue: { gap: 2 },
  issueNext: { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: C.mist },
});
