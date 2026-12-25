/** The Trading desk's board on a computer (#1544): one row for each car, in columns that line up down the page. The columns
 *  share the width in the same proportions on every screen. The phone keeps its own rows (TradingDesk.tsx). */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { parseTime } from "@/src/utils/sast";
import { km, rand } from "../format";
import { DEALER_SIDEBAR_WIDTH } from "../DealerSidebar";
import { body, heading } from "../fonts";
import { timeLeft } from "../give/filters";
import { InfoTip } from "../InfoTip";
import { C } from "../tokens";
import { offerAge } from "../vehicle/coverActivity";
import { BAND_COLOR, pricePosition } from "../vehicle/desktopModel";
import { givingValues, type DeskCar, type DeskEvent, type Pane } from "./model";
import { ValueLine } from "./ValueLine";

const DAY = 86_400_000;
const epoch = (value?: string | null) => parseTime(value)?.getTime();
const verbs = { placed: "New", raised: "Raised", reduced: "Reduced" };

/** "Raised R 10 000", or "New R 425 000". */
export function changeText({ kind, amount, previous }: DeskEvent) {
  const by = kind === "placed" ? amount : amount != null && previous != null ? Math.abs(amount - previous) : null;
  return by == null ? verbs[kind] : `${verbs[kind]} ${rand(by)}`;
}

/** "4 min ago", "2h ago", "3d ago": the largest part only, so a row stays short. */
const age = (at: number, now: number) => offerAge(at, now).replace(/^(\d+[dh]) \d+[hm]/, "$1");
const signed = (percent: number) => `${percent > 0 ? "+" : percent < 0 ? "−" : ""}${Math.abs(percent).toFixed(1)}%`;

function Closes({ car, now }: { car: DeskCar; now: number }) {
  const text = timeLeft(car, now);
  const left = (epoch(car.open_until) ?? Infinity) - now;
  const short = text === "Covers closed" ? "Closed" : text === "Deadline unavailable" ? "Not known" : text.replace(" left", "");
  return <Text style={[s.value, s.closes, left > 0 && left <= DAY && { color: C.amber }]} accessibilityLabel={text}>{short}</Text>;
}

function Name({ car, details }: { car: DeskCar; details: (string | null | undefined | false)[] }) {
  return <View style={s.name}>
    <Text style={s.carName}>{[car.year_registered ?? car.year_of_production ?? car.year, car.make_name, car.model_name].filter(Boolean).join(" ") || "Vehicle"}</Text>
    {car.derivative_name ? <Text style={[s.caption, { color: C.paper }]}>{car.derivative_name}</Text> : null}
    <Text style={s.caption}>{details.filter(Boolean).map(detail => String(detail).replace(/ /g, "\u00a0")).join(" · ")}</Text>
  </View>;
}

export function ReceivingCells({ car, now }: { car: DeskCar; now: number }) {
  const { trade, retail, estimate } = carValues(car);
  const count = car.open_cover_count ?? 0;
  const against = pricePosition(car.top?.amount, trade);
  const change = car.latest;
  const at = epoch(change?.at);
  return <>
    <Name car={car} details={[car.reference, car.mileage != null && km(car.mileage)]} />
    <View style={s.line}>
      {trade ? <ValueLine amounts={car.open_amounts ?? []} trade={trade} retail={retail} estimate={estimate} /> : null}
      <View style={s.under}>
        <Text style={s.caption}>{`${count} ${count === 1 ? "cover" : "covers"}`}</Text>
        {against ? <Text style={[s.caption, s.strong, { color: BAND_COLOR[against.side] }]}>{signed(against.percent)}</Text>
          : !trade ? <Text style={s.caption}>No trade value</Text> : null}
      </View>
      {trade && estimate ? <Text style={s.caption}>{valueLabel("trade", true)}</Text> : null}
    </View>
    <View style={s.top}>
      <Text style={car.top ? s.amount : s.caption}>{car.top ? rand(car.top.amount) : "—"}</Text>
      {car.top ? <Text style={s.caption}>{car.top.dealer || car.top.agent}</Text> : null}
    </View>
    <View style={s.change}>
      {change ? <>
        <Text style={[s.value, at != null && now - at < 3_600_000 && { color: C.green }]}>{changeText(change)}</Text>
        <Text style={s.caption}>{[at != null && age(at, now), change.dealer || change.agent].filter(Boolean).join(" · ")}</Text>
      </> : <Text style={s.caption}>{epoch(car.listed_at) != null ? `Listed ${age(epoch(car.listed_at)!, now)}` : "Listing time unavailable"}</Text>}
      {car.activity_complete === false ? <Text style={s.caption}>Earlier activity unavailable</Text> : null}
    </View>
    <Closes car={car} now={now} />
  </>;
}

export function GivingCells({ car, now }: { car: DeskCar; now: number }) {
  const v = givingValues(car, now);
  const own = car.my_cover;
  const event = own?.latest_revision ?? own?.placement;
  const at = epoch(event?.at);
  const against = v.amount != null ? pricePosition(v.amount, v.trade) : null;
  return <>
    <Name car={car} details={[car.reference, car.mileage != null && km(car.mileage), car.dealership_province,
      car.has_trust_report === true && "Trust Report available"]} />
    <View style={s.trade}>
      <Text style={v.trade != null ? s.amount : s.caption}>{v.trade != null ? rand(v.trade) : "—"}</Text>
      {v.trade != null && v.label !== valueLabel("trade", false) ? <Text style={s.caption}>Estimated</Text> : null}
    </View>
    <View style={s.yours}>
      {v.amount != null ? <>
        <Text style={[s.amount, { color: C.sky }]}>{rand(v.amount)}</Text>
        {against ? <Text accessibilityLabel={v.difference ?? undefined} style={[s.caption, s.strong, { color: BAND_COLOR[against.side] }]}>{signed(against.percent)}</Text> : null}
        {event && at != null ? <Text style={s.caption}>{`${event.kind === "placed" ? "Placed" : verbs[event.kind]} ${age(at, now)}`}</Text> : null}
      </> : own?.status === "declined" ? <Text style={s.value}>Cover declined</Text>
        : v.group === "ended" ? <Text style={s.caption}>No cover placed</Text>
        : <View style={s.pill}><Text style={s.pillText}>Give cover</Text></View>}
    </View>
    <Closes car={car} now={now} />
  </>;
}

/** The column headings, above the rows and outside their scroll area. */
export function BoardHead({ pane }: { pane: Pane }) {
  const cell = (style: object, text: string) => <Text style={[s.th, style]}>{text}</Text>;
  return <View style={s.head} testID={`desk-head-${pane}`}>
    <View style={s.photo} />
    {cell(s.name, "Car")}
    {pane === "receiving" ? <>
      <View style={[s.line, s.lineHead]}>
        <Text style={s.th}>Against trade</Text>
        <InfoTip below label="How to read this line" testID="value-line-info"
          text="Each dot is an open cover. The long mark is the trade value, the shaded part is 5% either side of it, and the short mark is retail. A dot is red below that part, green inside it and amber above it. A number above a dot is how many covers share that price." />
      </View>
      {cell(s.top, "Highest cover")}{cell(s.change, "Last change")}
    </> : <>{cell(s.trade, "Trade")}{cell(s.yours, "Your cover")}</>}
    {cell(s.closes, "Closes")}
  </View>;
}

/** A column's least width; what is left over goes mostly to the car's name. */
const column = (basis: number, grow = 0.16) => ({ flexGrow: grow, flexShrink: 0, flexBasis: basis, minWidth: 0 });
/** The rows are drawn for a 1440 window. A smaller one shrinks them a little, so a row keeps its shape; a larger one shows more cars. */
export const boardScale = (windowWidth: number) => Math.min(1, Math.max(0.9, (windowWidth - DEALER_SIDEBAR_WIDTH) / (1440 - DEALER_SIDEBAR_WIDTH)));
export const BOARD_PHOTO = { width: 48, height: 36 } as const;
export const boardRow = { minHeight: 66, gap: 8, paddingVertical: 7, paddingHorizontal: 12 } as const;
const s = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: boardRow.gap, paddingHorizontal: boardRow.paddingHorizontal, minHeight: 30, zIndex: 2,
    borderBottomWidth: 1, borderColor: C.mist },
  th: { ...body(600), fontSize: 12, lineHeight: 16, color: C.sand },
  photo: { width: BOARD_PHOTO.width },
  name: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
  carName: { ...body(700), fontSize: 14, lineHeight: 18, color: C.white },
  line: column(92),
  lineHead: { flexDirection: "row", alignItems: "center", zIndex: 2 },
  under: { flexDirection: "row", justifyContent: "space-between", columnGap: 6 },
  top: column(84),
  change: column(96),
  trade: column(72),
  yours: column(84),
  closes: { ...column(46, 0), textAlign: "right" },
  caption: { ...body(400), fontSize: 12, lineHeight: 16, color: C.sand, flexShrink: 1 },
  strong: { ...body(700), flexShrink: 0 },
  value: { ...body(700), fontSize: 13, lineHeight: 18, color: C.white },
  amount: { ...heading(700), fontSize: 19, lineHeight: 22, color: C.white },
  pill: { alignSelf: "flex-start", backgroundColor: C.sky, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  pillText: { ...body(700), fontSize: 12.5, lineHeight: 16, color: C.void },
});
