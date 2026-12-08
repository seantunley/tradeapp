/** Step 2 Service history & plans (app.js vSubmit step 2). */
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";

import MonthYearPicker from "@/src/components/MonthYearPicker";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { TYPE } from "../fonts";
import { C, radius, useDesk } from "../tokens";
import { Field } from "../ui";
import { Box, Grid, Pill, PillRow, Pills } from "./controls";
import { digits, grouped, monthYear, SERVICE } from "./model";

const PLAN = ["Active", "Expired"];
const planPill = (v: string | null) => (v === "active" ? "Active" : v === "expired" ? "Expired" : null);
const planValue = (p: string) => (p === "Active" ? "active" : "expired") as "active" | "expired";

/** app.js unseenNote: a sand line in place of a step the unseen car skips. */
export function UnseenNote({ what }: { what: string }) {
  return <Text style={[TYPE.textMd, { color: C.sand }]}>{`The car is unseen, so ${what} isn't needed. It's valued as if perfect, subject to view.`}</Text>;
}

export function StepService({ vm, cols }: { vm: SubmitVehicleVM; cols: number }) {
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
