/** Step 4 Service history & plans. */
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";

import MonthYearPicker from "@/src/components/MonthYearPicker";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { TYPE } from "../fonts";
import { C, radius, useDesk } from "../tokens";
import { Btn, Chip, Field } from "../ui";
import { dueServices } from "../vehicle/model";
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
 *  `interval`: useServiceInterval's answer. */
function ServicesDue({ vm, interval }: { vm: SubmitVehicleVM; interval: number | null | undefined }) {
  const [skipped, setSkipped] = useState(false);
  const every = interval ?? vm.serviceRecord?.interval_km; // a saved draft's own, while it is looked up again or not found
  const due = dueServices(every, Number(digits(vm.mileage)));
  if (vm.serviceHistory === "No Service History") return null;
  if (!every || !due.length) {
    return interval === undefined ? <Text role="status" style={[TYPE.textSm, { color: C.sand }]}>Looking up how often this car is serviced…</Text> : null;
  }
  const done = vm.serviceRecord?.interval_km === every ? due.filter((km) => vm.serviceRecord!.done.includes(km)) : [];
  const set = (services: number[]) => vm.setServiceRecord(services.length ? { interval_km: every, done: services } : null);
  const label = `Services due by ${grouped(digits(vm.mileage))} km`;
  if (skipped) {
    return <Box label={label}><Btn kind="link" small label="Skipped. Tick the services instead" onPress={() => setSkipped(false)} testID="services-unskip"
      style={{ alignSelf: "flex-start" }} /></Box>;
  }
  return (
    <Box label={label}>
      <View style={{ gap: 12 }} testID="services-due">
        <Text style={[TYPE.textMd, { color: C.white }]}>
          {`This car is serviced every ${grouped(String(every))} km. ${due.length === 1 ? "Tick it if it is" : "Tick the ones"} in the service book.`}
        </Text>
        <PillRow label={label}>
          {due.map((km) => {
            const on = done.includes(km);
            return <Chip key={km} label={`${grouped(String(km))} km`} icon={on ? "check" : undefined} on={on} style={{ minWidth: 112, paddingHorizontal: 8 }}
              onPress={() => set(on ? done.filter((k) => k !== km) : [...done, km].sort((a, b) => a - b))} testID={`service-${km}`} />;
          })}
        </PillRow>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
          {due.length > 1 ? <Btn small label={`All ${due.length} done`} onPress={() => set(due)} disabled={done.length === due.length} testID="services-all" /> : null}
          <Btn kind="link" small label="Skip" accessibilityLabel="Skip the services" onPress={() => { set([]); setSkipped(true); }} testID="services-skip" />
        </View>
      </View>
    </Box>
  );
}

export function StepService({ vm, cols, interval }: { vm: SubmitVehicleVM; cols: number; interval?: number | null }) {
  const desk = useDesk();
  const [picking, setPicking] = useState(false);
  if (vm.unseen) return <UnseenNote what="the service history" />;
  const plans: [string, string | null, (v: "active" | "expired") => void, string][] = [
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
      <ServicesDue vm={vm} interval={interval} />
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
            <Pills label={label} options={PLAN} value={planPill(value)} onChange={(p) => set(planValue(p))} testID={id} />
          </Box>
        ))}
      </Grid>
      <MonthYearPicker visible={picking} value={vm.lastServiceDate || null} onSelect={(iso) => vm.setLastServiceDate(iso)} onClose={() => setPicking(false)} />
    </View>
  );
}
