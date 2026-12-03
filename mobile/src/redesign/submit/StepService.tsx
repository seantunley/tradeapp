/** Step 2 Service history & plans (#5a-2). */
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";

import MonthYearPicker from "@/src/components/MonthYearPicker";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body } from "../fonts";
import { useTokens } from "../tokens";
import { Field } from "../ui";
import { Box, Grid, Pill, Pills } from "./controls";
import { digits, grouped, monthYear, SERVICE } from "./model";

const PLAN = ["Active", "Expired"];
const planPill = (v: string | null) => (v === "active" ? "Active" : v === "expired" ? "Expired" : null);
const planValue = (p: string) => (p === "Active" ? "active" : "expired") as "active" | "expired";

export function UnseenNote({ what }: { what: string }) {
  const t = useTokens();
  return <Text style={[body(400), { fontSize: 14, color: t.text70 }]}>{`The car is unseen, so ${what} isn't needed. It's valued as if perfect, subject to view.`}</Text>;
}

export function StepService({ vm, cols }: { vm: SubmitVehicleVM; cols: number }) {
  const t = useTokens();
  const [picking, setPicking] = useState(false);
  if (vm.unseen) return <UnseenNote what="the service history" />;
  return (
    <>
      <Box label="Service history">
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {SERVICE.map(([value, label]) => (
            <Pill key={value} label={label} tall on={vm.serviceHistory === value} onPress={() => vm.setServiceHistory(value as any)} testID={`svc-${label}`} />
          ))}
        </View>
      </Box>
      <Grid cols={Math.min(cols, 2)}>
        <Box label="Last service date">
          <Pressable onPress={() => setPicking(true)} testID="last-service-date"
            style={{ height: 36, borderWidth: 1, borderRadius: 8, borderColor: t.divider, backgroundColor: t.surface, paddingHorizontal: 10, justifyContent: "center" }}>
            <Text style={[body(400), { fontSize: 14, color: vm.lastServiceDate ? t.text : t.muted }]}>{monthYear(vm.lastServiceDate) || "MM / YYYY"}</Text>
          </Pressable>
        </Box>
        <Box label="Last service mileage">
          <Field value={grouped(vm.lastServiceMileage)} onChangeText={(v) => vm.setLastServiceMileage(digits(v))} keyboardType="number-pad"
            placeholder="km" style={{ borderRadius: 8 }} testID="last-service-km" />
        </Box>
      </Grid>
      <Grid cols={cols}>
        <Box label="Factory warranty">
          <Pills tall options={PLAN} value={planPill(vm.factoryWarrantyStatus)} onChange={(p) => vm.setFactoryWarrantyStatus(planValue(p))} testID="warranty" />
        </Box>
        <Box label="Maintenance plan">
          <Pills tall options={PLAN} value={planPill(vm.maintenancePlanStatus)} onChange={(p) => vm.setMaintenancePlanStatus(planValue(p))} testID="maintenance" />
        </Box>
        <Box label="Service plan">
          <Pills tall options={PLAN} value={planPill(vm.servicePlanStatus)} onChange={(p) => vm.setServicePlanStatus(planValue(p))} testID="service-plan" />
        </Box>
      </Grid>
      <MonthYearPicker visible={picking} value={vm.lastServiceDate || null} onSelect={(iso) => vm.setLastServiceDate(iso)} onClose={() => setPicking(false)} />
    </>
  );
}
