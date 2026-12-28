/**
 * A dealership's cars for a regional manager, view only (#1054): the cars behind the Overview's numbers for the same
 * period, and the chosen car beside them (over the list on the phone): photos, TransUnion trade, outcome, covers and
 * condition. There is nothing to press that changes a car; the server refuses it as well (routes/regional_cars).
 */
import React, { useEffect, useState } from "react";
import { BackHandler, Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { carValues, valueLabel, valueSource } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag } from "../InfoTip";
import { dayMonth, dayMonthYear, km, rand, reconRand } from "../format";
import { conditionRows } from "../give/DetailSections";
import { fuelOf, transOf } from "../give/filters";
import { carTitle, Gallery } from "../give/OpenCar";
import { reconTotal } from "../give/view";
import { Hatch } from "../Hatch";
import { ListPhoto, listPicture } from "../ListPhoto";
import { PageHead } from "../Page";
import { ReconSection, reconSections } from "../ReconSections";
import { ScrollRegion } from "../ScrollRegion";
import { Sheet } from "../Sheet";
import { type Col, DTable } from "../Table";
import { C, radius, useDesk } from "../tokens";
import { Back, Btn, Chip, Chips, Empty, Tag, type TagTone } from "../ui";
import { conditionLabel } from "../vehicle/model";
import { VehicleListName } from "../VehicleListName";
import { count, Panel, RegionalPage, s } from "./parts";
import { type Car, type Cover, type Days, type Outcome, type Recorded, type Site, useCar, useCars } from "./useRegional";

const KINDS: { key: Outcome; label: string; of: (d: Site) => number }[] = [
  { key: "all", label: "All", of: (d) => d.submissions }, { key: "deal", label: "Deals done", of: (d) => d.deals_done },
  { key: "none", label: "No deal", of: (d) => d.no_deal }, { key: "open", label: "No outcome yet", of: (d) => d.unanswered }];
const BUYER = { cover: "Sold for a cover", outside: "Sold outside TradeApp", stock: "Kept for stock" };
const COVER: Record<string, { label: string; tone: TagTone }> = { active: { label: "Active", tone: "line" }, accepted: { label: "Accepted", tone: "green" },
  declined: { label: "Declined", tone: "dim" }, cancelled: { label: "Cancelled", tone: "dim" }, expired: { label: "Expired", tone: "dim" } };

const outcomeTag = (o: Recorded) => (o?.kind === "deal" ? <Tag label="Deal done" tone="green" /> : o ? <Tag label="No deal" tone="amber" /> : <Tag label="No outcome yet" tone="line" />);
const outcomeText = (o: Recorded) => (o?.kind === "deal" ? [o.buyer && BUYER[o.buyer], o.sale_price_zar != null && rand(o.sale_price_zar)].filter(Boolean).join(" · ")
  : o ? o.reason : "The dealership has not recorded an outcome.");
const highest = (c: Car) => (c.covers ? rand(c.highest_cover_zar) : "None");

function Photo({ car }: { car: Car }) {
  return <View style={own.photo}><ListPhoto photo={listPicture(car)}>
    {uri => uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors aria-hidden /> : <Hatch />}
  </ListPhoto></View>;
}

const COLUMNS: Col<Car>[] = [
  { key: "car", label: "Car", flex: 1, render: (c) => <View style={s.row}><Photo car={c} /><View style={s.fill}><VehicleListName small badge={false} vehicle={c} /></View></View> },
  { key: "loaded", label: "Loaded", width: 52, render: (c) => dayMonth(c.created_at) },
  { key: "trade", label: "Trade value", width: 112, align: "right", render: (c) => {
    const v = carValues(c), source = valueSource(v);
    return <View style={{ alignItems: "flex-end" }}><Text style={s.label}>{rand(v.trade)}</Text>{source ? <Text style={s.note}>{source}</Text> : null}</View>;
  } },
  { key: "covers", label: "Highest cover", width: 92, align: "right",
    render: (c) => <View style={{ alignItems: "flex-end" }}><Text style={s.label}>{highest(c)}</Text>{c.covers ? <Text style={s.note}>{count(c.covers, "cover")}</Text> : null}</View> },
  { key: "outcome", label: "Outcome", width: 118, render: (c) => outcomeTag(c.outcome) },
];

function Rows({ rows }: { rows: (string | undefined)[][] }) {
  return <>{rows.map(([label, text], i) => (
    <View key={i} style={[s.line, i > 0 && s.rule]}><Text style={[s.note, own.name]}>{label}</Text><Text selectable style={[s.label, own.value]}>{text}</Text></View>))}</>;
}

function Covers({ covers }: { covers: Cover[] }) {
  return (
    <Panel title="Covers">
      {covers.length ? covers.map((c, i) => {
        const state = COVER[c.status] ?? { label: "Closed", tone: "dim" as const };
        return (
          <View key={i} style={[s.line, i > 0 && s.rule]}>
            <View style={s.fill}><Text style={s.label}>{c.dealership}</Text><Text style={s.note}>{dayMonthYear(c.placed_at)}</Text></View>
            <Tag label={c.bought ? "Bought the car" : state.label} tone={c.bought ? "green" : state.tone} style={own.tag} />
            <Text style={[s.number, { minWidth: 92, textAlign: "right" }]}>{rand(c.price_zar)}</Text>
          </View>);
      }) : <Text style={[s.note, { paddingVertical: 10 }]}>No covers on this car.</Text>}
    </Panel>
  );
}

/** Everything a regional manager sees of one car. */
function CarView({ id, title: known }: { id: string; title: string }) {
  const desk = useDesk();
  const [zoom, setZoom] = useState(false);
  const { data, error, reload } = useCar(id);
  if (error) return <Empty text={error}><Btn small label="Retry" onPress={reload} testID="regional-car-retry" /></Empty>;
  if (!data) return <Empty text="Loading the car…" />;
  const { car, covers } = data;
  const title = known || carTitle(car as never);
  const v = carValues(car);
  const facts = [["Mileage", km(car.mileage)], ["Colour", car.colour], ["Gearbox and fuel", [transOf(car), fuelOf(car)].filter(Boolean).join(", ")], ["Body type", car.body_type],
    ["VIN", car.vin], ["Loaded", [dayMonthYear(car.created_at), car.submitted_by_name].filter(Boolean).join(" by ")]].filter(([, text]) => text);
  const scores = [["Cosmetic", car.cosmetic_condition], ["Interior", car.interior_condition], ["Mechanical", car.mechanical_condition], ["General", car.history_condition]]
    .filter(([, score]) => score != null).map(([label, score]) => [label, `${score}/10`]);
  const recon: any[] = car.reconditioning_items ?? [];
  return (
    <View style={{ gap: 10 }} testID="regional-car">
      {desk ? <Text accessibilityRole="header" style={s.title}>{title}</Text> : null}
      {Object.keys(car.photos).length ? <Gallery sub={car} title={title} aspectRatio={desk ? 1.9 : 1.5} preview={{ open: zoom, setOpen: setZoom, arrowsOnPhoto: true }} />
        : <View style={own.none}><Text style={s.note}>No photos of this car</Text></View>}
      <View style={s.wrap}>
        {([[valueLabel("trade", v.estimate), v.trade], [valueLabel("retail", v.estimate), v.retail]] as const).map(([label, amount]) => (
          <Panel key={label} title={label} style={{ flexGrow: 1, flexBasis: 140 }}><Text style={[s.figure, { fontSize: 24 }]}>{rand(amount)}</Text></Panel>))}
      </View>
      {v.estimate ? <EstimateTag answered={v.answered} /> : null}
      <Panel title="Outcome"><View style={[s.line, { flexWrap: "wrap" }]}>{outcomeTag(car.outcome)}<Text style={[s.label, { flexShrink: 1 }]}>{outcomeText(car.outcome)}</Text></View></Panel>
      <Covers covers={covers} />
      <Panel title="Vehicle details">
        <Rows rows={facts} />
      </Panel>
      <Panel title="Condition & service" sub={conditionLabel(car) ?? undefined}><Rows rows={[...conditionRows(car, true), ...scores]} /></Panel>
      <Panel title="Reconditioning" sub={recon.length ? reconRand(reconTotal(car)) : undefined}>
        {recon.length ? reconSections(recon).map((section, i) => <View key={section.name} style={i > 0 && s.rule}><ReconSection section={section} compact /></View>)
          : <Text style={[s.note, { paddingVertical: 10 }]}>No items listed.</Text>}
      </Panel>
    </View>
  );
}

export function RegionalCars({ site, days, picked, pick, onBack }: {
  site: Site; days: Days; picked: string | null; pick: (id: string | null) => void; onBack: () => void;
}) {
  const desk = useDesk();
  const { width } = useWindowDimensions();
  const [kind, setKind] = useState<Outcome>("all");
  const { cars, loaded, error, reload, more, moreError, loadMore } = useCars(site.id, days, kind);
  useEffect(() => { // the phone's own Back returns to the Overview; an open car closes first (Sheet)
    const back = BackHandler.addEventListener("hardwareBackPress", () => { onBack(); return true; });
    return () => back.remove();
  }, [onBack]);

  // A car opened from its address may be on a page not loaded yet: it is read by its id all the same.
  const chosen = picked ?? (desk ? cars[0]?.id : undefined);
  const listed = cars.find((c) => c.id === chosen);
  const chosenTitle = listed ? carTitle(listed as never) : "";
  const empty = error ? <Empty text={error}><Btn small label="Retry" onPress={reload} testID="regional-cars-retry" /></Empty>
    : <Empty text={loaded ? "No cars with this outcome." : "Loading…"} />;
  const rest = more ? <View style={{ alignItems: "center", gap: 6, paddingVertical: 10 }}>
    {moreError ? <Text role="alert" style={s.note}>{moreError}</Text> : null}
    <Btn small label="Load more" onPress={() => { void loadMore(); }} testID="regional-cars-more" />
  </View> : null;
  const head = (
    <View style={{ gap: 4 }}>
      <Back compact label="Back to Overview" onPress={onBack} testID="regional-cars-back" />
      <PageHead title={site.name} sub={[site.province, count(site.submissions, "valuation"), `last ${days} days`, "view only"].filter(Boolean).join(" · ")} />
    </View>
  );
  const chips = <View role="group" accessibilityLabel="Outcome"><Chips>{KINDS.map(({ key, label, of }) =>
    <Chip key={key} label={`${label} ${of(site)}`} on={kind === key} onPress={() => { setKind(key); pick(null); }} testID={`regional-cars-${key}`} />)}</Chips></View>;

  if (desk) return (
    <RegionalPage fit testID="regional-cars">
      <View style={[s.row, { justifyContent: "space-between", alignItems: "flex-end" }]}>{head}{chips}</View>
      <View style={[s.columns, s.fill]}>
        <Panel title="Cars" sub={loaded ? `${cars.length} of ${KINDS.find((k) => k.key === kind)!.of(site)}` : undefined} style={[s.fill, { paddingBottom: 0 }]}>
          <DTable flat label={`Cars at ${site.name}`} columns={COLUMNS} rows={cars} rowKey={(c) => c.id} onOpen={(c) => pick(c.id)} selected={chosen}
            onEnd={moreError ? undefined : () => { void loadMore(); }} empty={empty} testID="regional-cars-table" />
          {rest}
        </Panel>
        {chosen ? (
          <View style={{ width: Math.max(320, Math.min(620, width * 0.27)) }}>
            <ScrollRegion key={chosen} style={s.fill}><CarView id={chosen} title={chosenTitle} /></ScrollRegion>
          </View>
        ) : null}
      </View>
    </RegionalPage>
  );
  return (
    <RegionalPage testID="regional-cars">
      {head}{chips}
      <Panel title="Cars" sub={loaded ? `${cars.length} of ${KINDS.find((k) => k.key === kind)!.of(site)}` : undefined}>
        {cars.map((c, i) => (
          <Pressable key={c.id} accessibilityRole="button" accessibilityLabel={carTitle(c as never)} onPress={() => pick(c.id)} testID={`regional-car-${c.id}`}
            style={({ pressed }) => [s.line, { alignItems: "flex-start", gap: 12, paddingVertical: 11 }, i > 0 && s.rule, pressed && { opacity: 0.8 }]}>
            <Photo car={c} />
            <View style={[s.fill, { gap: 5 }]}>
              <VehicleListName small vehicle={c} />
              <Text style={s.note}>{[`${valueLabel("trade", carValues(c).estimate)} ${rand(carValues(c).trade)}`, count(c.covers, "cover"), dayMonth(c.created_at)].join(" · ")}</Text>
              {outcomeTag(c.outcome)}
            </View>
          </Pressable>))}
        {cars.length ? rest : empty}
      </Panel>
      {chosen ? <Sheet open title={chosenTitle || "Car"} onClose={() => pick(null)} testID="regional-car-sheet"><CarView id={chosen} title={chosenTitle} /></Sheet> : null}
    </RegionalPage>
  );
}

const own = StyleSheet.create({
  photo: { width: 72, height: 50, flexShrink: 0, borderRadius: radius.thumb, backgroundColor: C.slate, overflow: "hidden" },
  none: { height: 120, alignItems: "center", justifyContent: "center", borderRadius: radius.block, backgroundColor: C.slate },
  name: { flexGrow: 1, flexShrink: 0 },
  value: { flexShrink: 1, textAlign: "right" },
  tag: { alignSelf: "center" },
});
