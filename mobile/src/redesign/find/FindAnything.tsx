/**
 * Find anything (owner, 25 Dec 2026, #1546): one search box, opened from any page with Ctrl+K or from the menu, that
 * jumps to a car, a VIN, a dealer or a page. Up and Down choose a result, Enter opens it. Photos are left out, so an
 * answer stays small.
 */
import React, { useEffect, useId, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { useChooseDealership } from "@/src/features/groups/useChooseDealership";
import { useFeatures } from "@/src/utils/features";
import { SUBMISSION_STATUS, submissionStatusOf } from "../carStatus";
import type { DealerDialog } from "../dealerDialogContext";
import { body } from "../fonts";
import { NavIcon, type IconName } from "../NavIcon";
import { dealerTools, MENU, MORE_LIST, shownWith } from "../nav";
import { Sheet } from "../Sheet";
import { SIDES, sideOf, type Side } from "../side";
import { useSearchTerm } from "../submissions/useListPages";
import { C, CONTROL, radius } from "../tokens";
import { useTradingDeskAccess } from "../trading-desk/access";
import { Btn, Field, Tag } from "../ui";
import { VehicleListName } from "../VehicleListName";
import { MIN_LETTERS, useFind, type FoundCar } from "./useFind";

type Result = { key: string; name: React.ReactNode; label: string; detail?: string; icon?: IconName; end?: React.ReactNode; side?: Side; open: () => void };
type Section = { title: string; side?: Side; rows: Result[]; more?: boolean };

const starts = (label: string, term: string) => label.toLowerCase().split(" ").some((_, i, words) => words.slice(i).join(" ").startsWith(term));

export function FindAnything({ onClose, show }: { onClose: () => void; show: (dialog: DealerDialog) => void }) {
  const router = useRouter();
  const listId = useId();
  const { user } = useAuth();
  const features = useFeatures();
  const desk = useTradingDeskAccess();
  const acting = useActingDealership();
  const choose = useChooseDealership();
  const { q, setQ, term } = useSearchTerm();
  const typed = q.trim();
  const { found, loading, error, retry } = useFind(typed ? term : "");
  const go = (to: Href) => () => { onClose(); router.push(to); };
  const words = typed.toLowerCase();

  const car = (kind: string, side: Side, path: "/vehicle/" | "/cover/", status?: boolean) => (c: FoundCar): Result => ({
    key: `${kind}-${c.id}`, side, label: [c.year_registered ?? c.year, c.make_name, c.model_name, c.reference].filter(Boolean).join(" "),
    name: <VehicleListName small vehicle={c} fallback={c.reference ?? undefined} />,
    detail: [c.reference, c.license_number, c.vin].filter(Boolean).join(" · "),
    end: status ? <Tag {...SUBMISSION_STATUS[submissionStatusOf(c)]} /> : null, open: go(`${path}${encodeURIComponent(c.id)}` as Href),
  });
  const page = (key: string, label: string, icon: IconName, open: () => void, side?: Side): Result => ({ key, label, name: label, icon, side, open });
  const pages = [
    ...shownWith(MENU, { ...features, tradingDesk: desk.receiving || desk.giving, covers: !!(user?.is_cover_agent ?? user?.is_pricing_agent) })
      .map(item => page(`page-${item.key}`, item.label, item.icon, go(item.to as Href), sideOf(item.key))),
    ...dealerTools(MORE_LIST.filter(item => item.to === "/suppliers"), user).map(item => page(`page-${item.to.slice(1)}`, item.label, item.icon, go(item.to as Href))),
    page("page-profile", "Profile", "user", () => show("profile")),
    page("page-help", "Help & support", "help", () => show("help")),
  ].filter(row => !words || starts(row.label, words));
  const dealerships = words ? (user?.dealer_group?.dealerships ?? []).filter(d => d.id !== acting && d.name.toLowerCase().includes(words))
    .map(d => page(`dealership-${d.id}`, d.name, "user", () => { onClose(); choose(d.id); })) : [];

  const sections: Section[] = [
    { title: "Your cars", side: "getting" as const, rows: (found?.cars.rows ?? []).map(car("car", "getting", "/vehicle/", true)), more: found?.cars.more },
    { title: "Waiting for your cover", side: "giving" as const, rows: (found?.waiting.rows ?? []).map(car("waiting", "giving", "/cover/")), more: found?.waiting.more },
    { title: "Cars you covered", side: "giving" as const, rows: (found?.given.rows ?? []).map(car("given", "giving", "/cover/")), more: found?.given.more },
    { title: "External dealers", rows: (found?.dealers.rows ?? []).map(d => page(`dealer-${d.id}`, d.name, "user",
      go({ pathname: "/external-dealers", params: { dealer: d.id, name: d.name } } as unknown as Href))), more: found?.dealers.more },
    { title: "Work in another dealership", rows: dealerships },
    { title: words ? "Pages" : "Go to", rows: pages },
  ].filter(section => section.rows.length);
  const rows = sections.flatMap(section => section.rows);
  const [picked, pick] = useState<string>();
  const at = Math.max(0, rows.findIndex(row => row.key === picked));
  const current = rows[at];

  const elements = useRef(new Map<string, unknown>());
  useEffect(() => {
    if (picked) (elements.current.get(picked) as { scrollIntoView?: (o: object) => void } | undefined)?.scrollIntoView?.({ block: "nearest" });
  }, [picked]);
  const waiting = loading || (words.length >= MIN_LETTERS && term !== typed);
  const onKeyPress = (e: { nativeEvent: { key: string }; preventDefault: () => void }) => {
    const { key } = e.nativeEvent;
    if (key === "ArrowDown" || key === "ArrowUp") {
      e.preventDefault();
      pick(rows[(at + (key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length]?.key);
    } else if (key === "Enter") {
      e.preventDefault();
      // While the search is still running, only a row the person chose may open.
      if (current && (!waiting || picked === current.key)) current.open();
    }
  };

  const id = (row: Result) => `${listId}-${row.key}`;
  return (
    <Sheet open onClose={onClose} title="Find anything" width={720} icon="search" accent={C.fog} testID="find-anything" headerControl={
      <View style={s.search}>
        <Field autoFocus value={q} maxLength={80} onChangeText={value => { setQ(value); pick(undefined); }} onKeyPress={onKeyPress as never}
          placeholder="Car, VIN, plate, reference, dealer or page" accessibilityLabel="Find a car, VIN, plate, reference, dealer or page"
          autoCorrect={false} spellCheck={false} testID="find-input"
          {...({ role: "combobox", "aria-expanded": true, "aria-controls": listId, "aria-activedescendant": current && id(current) } as object)} />
      </View>}>
      <View nativeID={listId} {...({ role: "listbox" } as object)} accessibilityLabel="Results" style={s.list} testID="find-results">
        {sections.map(section => (
          <View key={section.title} role="group" accessibilityLabel={section.title}>
            <View style={s.heading}>
              {section.side ? <View style={[s.dot, { backgroundColor: SIDES[section.side].accent }]} /> : null}
              <Text style={s.title}>{section.title}</Text>
              {section.more ? <Text style={s.more}>More match. Keep typing to narrow it down.</Text> : null}
            </View>
            {section.rows.map(row => {
              const on = row === current;
              const accent = row.side ? SIDES[row.side].accent : C.paper;
              return (
                <Pressable key={row.key} nativeID={id(row)} role="option" aria-selected={on} accessibilityLabel={[row.label, row.detail].filter(Boolean).join(", ")}
                  ref={el => { if (el) elements.current.set(row.key, el); else elements.current.delete(row.key); }}
                  {...({ tabIndex: -1 } as object)} onPointerMove={() => { if (!on) pick(row.key); }} onPress={row.open} testID={`find-${row.key}`}
                  style={[s.row, on && { backgroundColor: CONTROL.hover, borderLeftColor: accent }]}>
                  {row.icon ? <NavIcon name={row.icon} size={18} color={accent} /> : null}
                  <View style={s.name}>
                    {typeof row.name === "string" ? <Text style={s.text}>{row.name}</Text> : row.name}
                    {row.detail ? <Text style={s.detail}>{row.detail}</Text> : null}
                  </View>
                  {row.end}
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
      <View style={s.foot} accessibilityLiveRegion="polite">
        {error ? <><Text style={s.more}>Couldn’t search the cars and dealers.</Text><Btn small label="Try again" onPress={retry} testID="find-retry" /></> :
          <Text style={s.more}>{waiting ? "Searching…" : !words ? "Type at least two letters or numbers to find a car or a dealer."
            : !rows.length ? `Nothing found for “${typed}”.` : "Up and Down to choose, Enter to open, Esc to close."}</Text>}
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  search: { paddingTop: 14 },
  list: { gap: 14 },
  heading: { flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  title: { ...body(700), fontSize: 13, lineHeight: 18, color: C.paper },
  more: { ...body(400), fontSize: 13, lineHeight: 18, color: C.sand },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 40, paddingVertical: 7, paddingHorizontal: 12, borderRadius: radius.nav,
    borderLeftWidth: 3, borderLeftColor: "transparent" },
  name: { flex: 1, minWidth: 0, gap: 3 },
  text: { ...body(600), fontSize: 14, lineHeight: 20, color: C.white },
  detail: { ...body(400), fontSize: 13, lineHeight: 18, color: C.sand },
  foot: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, minHeight: 32 },
});
