/** Edit locally. Closing the sheet discards every edit, including reset and applied search presets. */
import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Sheet } from "../Sheet";
import { NavIcon } from "../NavIcon";
import { phone as p, Disclosure } from "../Phone";
import { C, CONTROL, HOME } from "../tokens";
import { Btn, Chip, Chips, Field, Toggle } from "../ui";
import {
  BAND_LABELS,
  BODY_TYPES,
  CONDITIONS,
  FUELS,
  NO_FILTERS,
  TRANSMISSIONS,
  matches,
  type Filters,
} from "./filters";
import type { Give } from "./useGiveCover";

const change = <T,>(values: T[], value: T) =>
  values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
const reportChoices = [
  ["Any", null],
  ["With", "with"],
  ["Without", "without"],
] as const;

function labels(f: Filters) {
  const all: [string, Partial<Filters>][] = [];
  if (f.q.trim()) all.push([f.q.trim(), { q: "" }]);
  if (f.reports)
    all.push([f.reports === "with" ? "With Trust Report" : "Without Trust Report", { reports: null }]);
  if (f.newOnly) all.push(["New since last visit", { newOnly: false }]);
  for (const k of ["prov", "body", "fuel", "trans", "cond"] as const) if (f[k]) all.push([f[k], { [k]: null }]);
  for (const m of f.make) all.push([m, { make: change(f.make, m) }]);
  for (const b of f.mil) all.push([BAND_LABELS[b] + " mileage", { mil: change(f.mil, b) }]);
  if (f.y0 != null) all.push(["From " + f.y0, { y0: null }]);
  if (f.y1 != null) all.push(["To " + f.y1, { y1: null }]);
  return all;
}

type FilterProps = { g: Give; apply: (filters: Filters) => void };

export function AppliedFilters({ g, apply }: FilterProps) {
  if (!g.on) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0 }}
      contentContainerStyle={{ gap: 8 }}
    >
      {labels(g.f).map(([text, patch], i) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"Remove " + text}
          key={i}
          style={[p.row, { minHeight: 44 }]}
          onPress={() => apply({ ...g.f, ...patch })}
        >
          <View
            style={[
              p.row,
              {
                paddingVertical: 6,
                paddingHorizontal: 10,
                borderRadius: 10,
                backgroundColor: HOME.actions.give.surface[0],
              },
            ]}
          >
            <Text numberOfLines={1} style={[p.small, { color: C.sky, maxWidth: 190 }]}>
              {text}
            </Text>
            <NavIcon name="x" size={14} color={C.sky} />
          </View>
        </Pressable>
      ))}
    </ScrollView>
  );
}

export function AppFilters({ g, apply, close }: FilterProps & { close: () => void }) {
  const [f, edit] = useState(g.f);
  const set = (patch: Partial<Filters>) => edit((old) => ({ ...old, ...patch }));
  // A draft hasn't been applied to the full list. Never advertise a page-only count as the total.
  const n = g.remote ? (f === g.f ? g.total : null) : g.cars.reduce(
    (total, c) => total + Number((!g.savedOnly || g.savedCars.has(c.id)) && matches(c, f, g.lastVisit)),
    0,
  );
  const makes = useMemo(
    () => g.remote ? g.makes.map(item => item.make) : [...new Set(g.cars.map((c) => c.make_name).filter((m): m is string => !!m))].sort(),
    [g.remote, g.makes, g.cars],
  );
  const choice = (key: "prov" | "body" | "trans" | "fuel" | "cond", title: string, values: string[]) => (
    <Disclosure title={title} summary={f[key] || "Any"}>
      <Chips>
        {values.map((v) => (
          <Chip key={v} label={v} on={f[key] === v} onPress={() => set({ [key]: v === f[key] ? null : v })} />
        ))}
      </Chips>
      {!values.length ? <Text style={p.meta}>No options in this list.</Text> : null}
    </Disclosure>
  );
  return (
    <Sheet
      open
      onClose={close}
      title="Filters"
      testID="give-filters"
      actions={
        <View style={p.row}>
          <Btn
            kind="link"
            label="Reset"
            onPress={() => edit(NO_FILTERS)}
            testID="reset-filters"
            style={{ minHeight: 48 }}
          />
          <Btn
            label={g.hasData && n !== null ? `Show ${n} car${n === 1 ? "" : "s"}` : "Apply filters"}
            kind="primary"
            style={[p.grow, p.btn, p.primary]}
            onPress={() => {
              apply(f);
              close();
            }}
            testID="apply-filters"
          />
        </View>
      }
    >
      <View style={{ gap: 10 }}>
        <Field
          value={f.q}
          onChangeText={(q) => set({ q })}
          placeholder="Make, model or reference"
          accessibilityLabel="Search vehicles"
          autoCorrect={false}
          testID="filter-search"
        />
        <Text style={p.label}>Trust Report</Text>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Trust Report filter"
          style={[p.row, { gap: 2, borderWidth: 1, borderColor: HOME.edge, borderRadius: 10, padding: 3 }]}
        >
          {reportChoices.map(([label, v]) => (
            <Pressable
              key={label}
              accessibilityRole="radio"
              accessibilityState={{ checked: f.reports === v }}
              testID={`give-reports-${v ?? "all"}`}
              onPress={() => set({ reports: v })}
              style={[
                p.grow,
                { minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: CONTROL.radius, backgroundColor: CONTROL.surface, borderWidth: 1, borderColor: CONTROL.edge },
                f.reports === v && { backgroundColor: CONTROL.selected, borderColor: CONTROL.selected },
              ]}
            >
              <Text style={[p.small, { color: f.reports === v ? CONTROL.selectedText : CONTROL.text, textAlign: "center" }]}>{label}</Text>
            </Pressable>
          ))}
        </View>
        <View style={[p.row, p.edge, { minHeight: 46 }]}>
          <Text style={[p.label, p.grow]}>New since last visit</Text>
          <Toggle
            value={f.newOnly}
            onChange={() => set({ newOnly: !f.newOnly })}
            label="New since last visit"
            disabled={!g.lastVisit && !f.newOnly}
          />
        </View>
      </View>
      {choice("prov", "Province", g.provinces)}
      <Disclosure title="Make" summary={f.make.join(", ") || "Any"}>
        <Chips>
          {makes.map((v) => (
            <Chip key={v} label={v} on={f.make.includes(v)} onPress={() => set({ make: change(f.make, v) })} />
          ))}
        </Chips>
        {!makes.length ? <Text style={p.meta}>No makes in this list.</Text> : null}
      </Disclosure>
      <Disclosure title="Year" summary={f.y0 || f.y1 ? `${f.y0 ?? "Any"} – ${f.y1 ?? "Any"}` : "Any"}>
        {(["y0", "y1"] as const).map((k) => (
          <View key={k} style={{ gap: 6 }}>
            <Text style={p.meta}>{k === "y0" ? "From" : "To"}</Text>
            <Chips>
              {g.years.map((y) => (
                <Chip
                  key={y}
                  label={String(y)}
                  on={y === f[k]}
                  onPress={() => {
                    const v = f[k] === y ? null : y;
                    set(
                      k === "y0"
                        ? { y0: v, y1: v && f.y1 && v > f.y1 ? null : f.y1 }
                        : { y1: v, y0: v && f.y0 && v < f.y0 ? null : f.y0 },
                    );
                  }}
                />
              ))}
            </Chips>
          </View>
        ))}
      </Disclosure>
      <Disclosure title="Mileage for age" summary={f.mil.map((b) => BAND_LABELS[b]).join(", ") || "Any"}>
        <Chips>
          {BAND_LABELS.map((label, i) => (
            <Chip
              key={label}
              label={label}
              on={f.mil.includes(i)}
              onPress={() => set({ mil: change(f.mil, i) })}
            />
          ))}
        </Chips>
      </Disclosure>
      {choice("trans", "Gearbox", TRANSMISSIONS)}
      {choice("body", "Body type", BODY_TYPES)}
      {choice("fuel", "Fuel", FUELS)}
      {choice("cond", "Condition", CONDITIONS)}
      {g.saved.rows.length ? (
        <Disclosure title="Saved searches" summary={String(g.saved.rows.length)}>
          {g.saved.rows.map((row) => (
            <Btn
              key={row.id}
              kind="graphite"
              small
              label={row.name}
              onPress={() => edit({ ...NO_FILTERS, ...row.filters })}
            />
          ))}
        </Disclosure>
      ) : null}
    </Sheet>
  );
}
