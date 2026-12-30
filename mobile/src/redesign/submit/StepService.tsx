/** Step 4 Service history & plans. */
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";

import MonthYearPicker from "@/src/components/MonthYearPicker";
import { INTERVAL_CHOICES, type ServiceInterval } from "@/src/features/submit/serviceIntervals";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { TYPE } from "../fonts";
import { C, radius, useDesk } from "../tokens";
import { Btn, Chip, Field } from "../ui";
import { dueServices, SERVICED_KM_MAX } from "../vehicle/model";
import { Box, Grid, Pill, PillRow, Pills } from "./controls";
import { digits, grouped, monthYear, SERVICE } from "./model";

const PLAN = ["Active", "Expired"];
const planPill = (v: string | null) => (v === "active" ? "Active" : v === "expired" ? "Expired" : null);
const planValue = (p: string) => (p === "Active" ? "active" : "expired") as "active" | "expired";

/** app.js unseenNote: a sand line in place of a step the unseen car skips. */
export function UnseenNote({ what }: { what: string }) {
  return <Text style={[TYPE.textMd, { color: C.sand }]}>{`The car is unseen, so ${what} isn't needed. It's valued as if perfect, subject to view.`}</Text>;
}

/** One block for each service the car should have had by its mileage (#1569). Nothing ticked, or Skip, records nothing.
 *  `known`: how often this car is usually serviced (serviceIntervals.ts). The dealer can change it, and is asked when it
 *  isn't known. What the dealer already recorded stands until the dealer changes it. */
function ServicesDue({ vm, known }: { vm: SubmitVehicleVM; known: ServiceInterval | null }) {
  const [skipped, setSkipped] = useState(false);
  const [changing, setChanging] = useState(false);
  const [chosen, setChosen] = useState<ServiceInterval | null>(null);
  const saved = vm.serviceRecord;
  const usual = !!known && (saved ? saved.interval_km === known.every && saved.first_km === known.first : !chosen);
  const interval = usual ? known : saved ? { every: saved.interval_km, first: saved.first_km } : chosen;
  const km = Number(digits(vm.mileage));
  const due = dueServices(interval?.every, km, interval?.first);
  if (vm.serviceHistory === "No Service History" || km > SERVICED_KM_MAX) return null;
  // Nothing due yet, on this interval or on any the dealer could change it to.
  if (!due.length && km < INTERVAL_CHOICES[0]) return null;
  const label = `Services due by ${grouped(digits(vm.mileage))} km`;
  if (skipped) {
    return <Box label={label}><Btn kind="link" small label="Skipped. Tick the services instead" onPress={() => setSkipped(false)} testID="services-unskip"
      style={{ alignSelf: "flex-start" }} /></Box>;
  }
  const text = (n: number) => `${grouped(String(n))} km`;
  const done = saved ? due.filter((service) => saved.done.includes(service)) : [];
  const record = (to: ServiceInterval, services: number[]) => vm.setServiceRecord(services.length
    ? { interval_km: to.every, ...(to.first ? { first_km: to.first } : {}), done: services } : null);
  const set = (services: number[]) => { if (!interval) return; if (!usual) setChosen(interval); record(interval, services); };
  const change = (every: number) => {
    const to = known?.every === every ? known : { every };
    setChosen(to === known ? null : to);
    setChanging(false);
    record(to, done.filter((service) => dueServices(to.every, km, to.first).includes(service))); // a tick that no longer falls on it goes
  };
  const every = interval && `${usual && interval.about ? "about " : ""}every ${text(interval.every)}`;
  const choices = [...new Set([...INTERVAL_CHOICES, ...(known ? [known.every] : []), ...(interval ? [interval.every] : [])])].sort((a, b) => a - b);
  return (
    <Box label={label}>
      <View style={{ gap: 12 }} testID="services-due">
        {interval ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12 }}>
            <Text style={[TYPE.textMd, { color: C.white }]}>
              {`This car is ${usual ? "usually " : ""}serviced ${interval.first ? `at ${text(interval.first)}, then ${every}` : every}.`}
            </Text>
            <Btn kind="link" small label="Change" accessibilityLabel="Change how often this car is serviced" expanded={changing}
              onPress={() => setChanging(!changing)} testID="services-change" />
          </View>
        ) : <Text style={[TYPE.textMd, { color: C.white }]}>How often is this car serviced?</Text>}
        {changing || !interval ? (
          <PillRow label="Serviced every">
            {choices.map((n) => <Pill key={n} label={text(n)} on={interval?.every === n} onPress={() => change(n)} testID={`every-${n}`} />)}
          </PillRow>
        ) : null}
        {interval ? <Text style={[TYPE.textMd, { color: C.white }]}>
          {!due.length ? "No service is due yet." : `Tick ${due.length === 1 ? "it if it is" : "the ones"} in the service book.`}
        </Text> : null}
        {due.length ? (
          <PillRow label={label}>
            {due.map((service) => {
              const on = done.includes(service);
              return <Chip key={service} label={text(service)} icon={on ? "check" : undefined} on={on} style={{ minWidth: 112, paddingHorizontal: 8 }}
                onPress={() => set(on ? done.filter((k) => k !== service) : [...done, service].sort((a, b) => a - b))} testID={`service-${service}`} />;
            })}
          </PillRow>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
          {due.length > 1 ? <Btn small label={`All ${due.length} done`} onPress={() => set(due)} disabled={done.length === due.length} testID="services-all" /> : null}
          {due.length || !interval ? <Btn kind="link" small label="Skip" accessibilityLabel="Skip the services"
            onPress={() => { set([]); setSkipped(true); }} testID="services-skip" /> : null}
        </View>
      </View>
    </Box>
  );
}

export function StepService({ vm, cols, interval }: { vm: SubmitVehicleVM; cols: number; interval: ServiceInterval | null }) {
  const desk = useDesk();
  const [picking, setPicking] = useState(false);
  if (vm.unseen) return <UnseenNote what="the service history" />;
  const plans: [string, string | null, (v: "active" | "expired" | null) => void, string][] = [
    ["Factory warranty", vm.factoryWarrantyStatus, vm.setFactoryWarrantyStatus, "warranty"],
    ["Maintenance plan", vm.maintenancePlanStatus, vm.setMaintenancePlanStatus, "maintenance"],
    ["Service plan", vm.servicePlanStatus, vm.setServicePlanStatus, "service-plan"],
  ];
  return (
    <View style={{ gap: 16 }}>
      <Box label="Service history">
        <PillRow label="Service history">
          {SERVICE.map(([value, label]) => (
            <Pill key={value} label={label} on={vm.serviceHistory === value} onPress={() => vm.setServiceHistory(value as any)} testID={`svc-${label}`} />
          ))}
        </PillRow>
      </Box>
      <ServicesDue vm={vm} known={interval} />
      <Grid cols={cols === 1 ? 1 : 2}>
        <Box label="Last service date">
          <Pressable onPress={() => setPicking(true)} testID="last-service-date" accessibilityRole="button"
            accessibilityLabel={`Last service date${vm.lastServiceDate ? `, ${monthYear(vm.lastServiceDate)}` : ""}`}
            style={{ minHeight: desk ? 44 : 52, borderWidth: 1.5, borderRadius: desk ? 10 : radius.field, borderColor: C.mist,
              backgroundColor: C.ink, paddingHorizontal: 14, justifyContent: "center" }}>
            <Text style={[TYPE.textMd, { color: vm.lastServiceDate ? C.white : C.dusk }]}>{monthYear(vm.lastServiceDate) || "MM / YYYY"}</Text>
          </Pressable>
        </Box>
        <Box label="Last service mileage">
          <Field value={grouped(vm.lastServiceMileage)} onChangeText={(v) => vm.setLastServiceMileage(digits(v))} keyboardType="number-pad"
            testID="last-service-km" />
        </Box>
      </Grid>
      <Grid cols={cols}>
        {plans.map(([label, value, set, id]) => (
          <Box key={id} label={label}>
            <Pills label={label} options={PLAN} value={planPill(value)} testID={id}
              onChange={(p) => set(planValue(p) === value ? null : planValue(p))} />
          </Box>
        ))}
      </Grid>
      <MonthYearPicker visible={picking} value={vm.lastServiceDate || null} onSelect={(iso) => vm.setLastServiceDate(iso)} onClose={() => setPicking(false)} />
    </View>
  );
}
