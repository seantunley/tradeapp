/** Step 1 Vehicle (#5a-1): the decoded disc, identity, specification, mileage, body type and the unseen switch. */
import React from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { COLOURS } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body, heading, mono } from "../fonts";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { Btn, Field, Label } from "../ui";
import { Box, Check, Grid, Select } from "./controls";
import { BODY_TYPES, blank, CATALOGUE, digits, grouped, monthYear, provinceFor } from "./model";
import type { useCatalogue } from "./useCatalogue";

const ROUND = { borderRadius: 8 } as const;

/** forId: the dealership chosen for this car in a group manager's "all" view (see SubmitDealershipPicker); linked: the
 * dealership a scan link was sent for, which the car goes to. */
export function StepVehicle({ vm, cat, cols, forId, linked }: {
  vm: SubmitVehicleVM; cat: ReturnType<typeof useCatalogue>; cols: number; forId: string | null; linked: string | null;
}) {
  const t = useTokens();
  const router = useRouter();
  const { user } = useAuth();
  const acting = useActingDealership();
  const disc = vm.licenseDiskInfo;
  const now = new Date().getFullYear();
  const regYears: number[] = [];
  for (let y = now + 1; y >= (vm.yearOfProduction ?? now - 40); y--) regYears.push(y);
  const title = [vm.yearRegistered, vm.make, vm.model, vm.derivative].filter(Boolean).join(" ") || [disc?.make, disc?.model].filter(Boolean).join(" ");
  const readOnly = (value?: string | null, isMono = true) => (
    <Field value={value ?? ""} editable={false} placeholder="—" style={[ROUND, isMono && mono]} />
  );
  const spec = CATALOGUE.map((f, i) => (
    <Box key={f.key} label={f.label}>
      {vm.manualEntry ? (
        <Field value={cat.values[f.key] == null ? "" : String(cat.values[f.key])} style={ROUND} testID={`manual-${f.key}`}
          keyboardType={f.key === "year_of_production" ? "number-pad" : "default"} maxLength={f.key === "year_of_production" ? 4 : 80}
          onChangeText={(v) => cat.setters[f.key](f.key === "year_of_production" ? (digits(v) || null) : v)} />
      ) : (
        <Select title={f.label} value={cat.values[f.key]} options={cat.options(i)} onChange={(v) => cat.pick(i, v)} testID={`pick-${f.key}`} />
      )}
    </Box>
  ));
  const [yop, make, model, derivative, fuel, trans] = spec;
  return (
    <>
      {vm.scannedIdentity ? (
        <View style={[s.banner, { borderColor: t.accent, backgroundColor: t.accentWash }]}>
          <NavIcon name="check" size={22} color={t.text} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[heading(600), { fontSize: 17, color: t.text }]}>Licence disc decoded</Text>
            <Text style={[body(400), { fontSize: 13, lineHeight: 20.15, color: t.text70 }]}>{`${title || "Your vehicle"} · check the details below`}</Text>
          </View>
          <Btn label={vm.webScanning ? "Reading…" : "Re-scan"} disabled={vm.webScanning} testID="rescan"
            onPress={() => (Platform.OS === "web" ? vm.handleWebDesktopScan() : router.push("/scan" as never))} />
        </View>
      ) : null}
      {vm.webScanError ? <Text style={[body(400), { fontSize: 13, color: t.danger }]}>{vm.webScanError}</Text> : null}
      <Grid cols={cols}>
        <Box label="Registration">
          <Field value={vm.manualLicenseNumber} onChangeText={(v) => vm.setManualLicenseNumber(v.toUpperCase())} placeholder="e.g. CA 482-913" style={[ROUND, mono]} testID="reg" />
        </Box>
        <Box label="VIN">
          <Field value={blank(vm.vin)} onChangeText={(v) => vm.setVin(v.toUpperCase() || "TBC")} placeholder="17 characters" maxLength={17} style={[ROUND, mono]} testID="vin" />
        </Box>
        <Box label="Engine number">
          <Field value={blank(vm.engineNo)} onChangeText={(v) => vm.setEngineNo(v.toUpperCase() || "TBC")} style={[ROUND, mono]} testID="engine" />
        </Box>
        <Box label="Register / control no.">{readOnly(disc?.registerNumber || disc?.vehicleRegisterNo || disc?.registration)}</Box>
        <Box label="Licence disc expiry">{readOnly(monthYear(disc?.expiryDate), false)}</Box>
        <Box label="M&M code">{readOnly(vm.manualEntry ? "Typed in" : vm.derivativeMmCode ?? cat.mmCode)}</Box>
      </Grid>
      <View style={s.specHead}>
        <Label>Specification</Label>
        <Btn kind="ghost" size={13} testID="manual-toggle" onPress={() => { cat.invalidate(); vm.setManualEntry(!vm.manualEntry); }}
          label={vm.manualEntry ? "Pick from the list" : "Not in the list? Type it in"} />
      </View>
      <Grid cols={cols}>
        <Box label="Year registered">
          <Select title="Year registered" value={vm.yearRegistered} options={regYears} onChange={vm.setYearRegistered} testID="pick-year_registered" />
        </Box>
        {yop}{make}{model}{derivative}
        <Box label="Colour"><Select title="Colour" value={vm.colour} options={COLOURS} onChange={vm.setColour} testID="pick-colour" /></Box>
        {fuel}{trans}
        <Box label="Province">{readOnly(provinceFor(user, linked ?? acting, forId), false)}</Box>
      </Grid>
      <View style={{ flexDirection: "row", gap: 14 }}>
        <Box label="Current mileage (km)" style={{ flex: 1, maxWidth: 300 }}>
          <Field value={grouped(vm.mileage)} onChangeText={(v) => vm.setMileage(digits(v))} keyboardType="number-pad" placeholder="0" testID="mileage"
            style={[ROUND, heading(600), { fontSize: 20 }]} />
        </Box>
        <Box label="Body type" style={{ flex: 1, maxWidth: 300 }}>
          <Select title="Body type" value={vm.bodyType} options={BODY_TYPES} onChange={vm.setBodyType} testID="pick-body" />
        </Box>
      </View>
      <Check on={vm.unseen} onPress={() => vm.setUnseen(!vm.unseen)} testID="unseen"
        label="I haven't seen the car: value it as if perfect, subject to view and less to spend" />
    </>
  );
}

const s = StyleSheet.create({
  banner: { flexDirection: "row", alignItems: "center", gap: 16, padding: 16, borderWidth: 1, borderRadius: 10 },
  specHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
});
