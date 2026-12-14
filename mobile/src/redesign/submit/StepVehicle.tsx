/** Step 1 Vehicle (app.js vSubmit step 1): the disc read, identity, specification, mileage, body type and the unseen check. */
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { COLOURS, EXTRAS, EXTRAS_OTHER_MAX } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { C, useDesk } from "../tokens";
import { Btn, Callout, Field, Sec } from "../ui";
import { Box, Check, Grid, Pill, PillRow, Select } from "./controls";
import { BODY_TYPES, blank, CATALOGUE, digits, grouped, monthYear, provinceFor } from "./model";
import type { useCatalogue } from "./useCatalogue";

const TRACKED = { letterSpacing: 1 } as const; // the VIN's `.num` .06em tracking

/** forId: the dealership chosen for this car in a group manager's "all" view (see SubmitDealershipPicker); linked: the
 * dealership a scan link was sent for, which the car goes to. */
export function StepVehicle({ vm, cat, cols, forId, linked }: {
  vm: SubmitVehicleVM; cat: ReturnType<typeof useCatalogue>; cols: number; forId: string | null; linked: string | null;
}) {
  const router = useRouter();
  const desk = useDesk();
  const { user } = useAuth();
  const acting = useActingDealership();
  const disc = vm.licenseDiskInfo;
  const now = new Date().getFullYear();
  const regYears: number[] = [];
  for (let y = now + 1; y >= (vm.yearOfProduction ?? now - 40); y--) regYears.push(y);
  const title = [vm.yearRegistered, vm.make, vm.model, vm.derivative].filter(Boolean).join(" ") || [disc?.make, disc?.model].filter(Boolean).join(" ");
  const rescan = () => (Platform.OS === "web" ? vm.handleWebDesktopScan() : router.push("/scan" as never));
  const readOnly = (value?: string | null) => <Field value={value ?? ""} editable={false} placeholder="—" />;
  const spec = CATALOGUE.map((f, i) => (
    <Box key={f.key} label={f.label}>
      {vm.manualEntry ? (
        <Field value={cat.values[f.key] == null ? "" : String(cat.values[f.key])} testID={`manual-${f.key}`}
          keyboardType={f.key === "year_of_production" ? "number-pad" : "default"} maxLength={f.key === "year_of_production" ? 4 : 80}
          onChangeText={(v) => cat.setters[f.key](f.key === "year_of_production" ? (digits(v) || null) : v)} />
      ) : (
        <Select title={f.label} value={cat.values[f.key]} options={cat.options(i)} onChange={(v) => cat.pick(i, v)} testID={`pick-${f.key}`} />
      )}
    </Box>
  ));
  const [yop, make, model, derivative, fuel, trans] = spec;
  const switchEntry = () => { cat.invalidate(); vm.setManualEntry(!vm.manualEntry); };
  return (
    <View>
      {vm.scannedIdentity ? (
        <Callout tone="ok" style={s.read}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.green }]}>Licence disc read</Text>
            <Text style={[TYPE.textSm, { color: C.sand }]}>{`${title || "Your vehicle"} · check the details below`}</Text>
          </View>
          <Btn small label={vm.webScanning ? "Reading…" : "Re-scan"} disabled={vm.webScanning} testID="rescan" onPress={rescan} />
        </Callout>
      ) : null}
      {vm.webScanError ? <Text role="alert" style={[TYPE.textSm, { color: C.red, marginTop: 12 }]}>{vm.webScanError}</Text> : null}
      <View style={{ marginTop: vm.scannedIdentity ? 16 : 10 }}>
        <Grid cols={cols}>
          <Box label="Registration">
            <Field value={vm.manualLicenseNumber} onChangeText={(v) => vm.setManualLicenseNumber(v.toUpperCase())} autoCapitalize="characters" testID="reg" />
          </Box>
          <Box label="VIN">
            <View style={{ justifyContent: "center" }}>
              {/* The raw text is kept (#456): the one VIN rule (src/utils/vin) judges it, and only its canonical typedVin()
                  is sent. Upper-casing here would turn "ß" into "SS"; a length cap would cut a pasted, spaced VIN. */}
              <Field value={blank(vm.vin)} onChangeText={(v) => vm.setVin(v || "TBC")} autoCapitalize="characters" autoCorrect={false}
                style={[TRACKED, desk && { paddingRight: 96 }]} testID="vin" />
              {desk ? (
                <Pressable onPress={rescan} disabled={vm.webScanning} accessibilityRole="button" accessibilityLabel="Scan the licence disc"
                  testID="vin-scan" style={({ hovered }: any) => [s.inAct, { borderColor: hovered ? C.sand : C.mist }]}>
                  {({ hovered }: any) => (
                    <>
                      <NavIcon name="barcode" size={16} color={hovered ? C.white : C.sand} />
                      <Text style={[body(600), { fontSize: 14, color: hovered ? C.white : C.sand }]}>Scan</Text>
                    </>
                  )}
                </Pressable>
              ) : null}
            </View>
          </Box>
          <Box label="Engine number">
            <Field value={blank(vm.engineNo)} onChangeText={(v) => vm.setEngineNo(v.toUpperCase() || "TBC")} autoCapitalize="characters" testID="engine" />
          </Box>
          <Box label="Register / control no.">{readOnly(disc?.registerNumber || disc?.vehicleRegisterNo || disc?.registration)}</Box>
          <Box label="Licence disc expiry">{readOnly(monthYear(disc?.expiryDate))}</Box>
          <Box label="M&M code">{readOnly(vm.manualEntry ? "Typed in" : cat.mmCode)}</Box>
        </Grid>
      </View>
      <Sec title="Specification" style={{ marginTop: 26 }}
        right={<Btn kind="link" testID="manual-toggle" onPress={switchEntry}
          label={vm.manualEntry ? "Pick from the list" : "Not in the list? Type it in"} style={{ paddingVertical: 0 }} />} />
      <Grid cols={cols}>
        <Box label="Year registered">
          <Select title="Year registered" value={vm.yearRegistered} options={regYears} onChange={vm.setYearRegistered} testID="pick-year_registered" />
        </Box>
        {yop}{make}{model}{derivative}
        <Box label="Colour"><Select title="Colour" value={vm.colour} options={COLOURS} onChange={vm.setColour} testID="pick-colour" /></Box>
        {fuel}{trans}
        <Box label="Province">{readOnly(provinceFor(user, linked ?? acting, forId))}</Box>
      </Grid>
      {cat.missing ? (
        <Callout testID="catalogue-missing" style={{ marginTop: 14 }} lead={`Our list has no ${cat.missing.toLowerCase()} for this car`}>
          <Text style={[TYPE.textSm, { color: C.sand }]}>Type the car in instead. What you have chosen stays filled in.</Text>
          <Btn kind="link" testID="catalogue-missing-type" onPress={switchEntry} label="Type it in" style={{ alignSelf: "flex-start" }} />
        </Callout>
      ) : null}
      <View style={{ maxWidth: 740, marginTop: 14 }}>
        <Grid cols={cols === 1 ? 1 : 2}>
          <Box label="Current mileage (km)">
            <Field value={grouped(vm.mileage)} onChangeText={(v) => vm.setMileage(digits(v))} keyboardType="number-pad" placeholder="e.g. 86 000" testID="mileage" />
          </Box>
          <Box label="Body type">
            <Select title="Body type" value={vm.bodyType} options={BODY_TYPES} onChange={vm.setBodyType} testID="pick-body" />
          </Box>
        </Grid>
      </View>
      <Check on={vm.unseen} onPress={() => vm.setUnseen(!vm.unseen)} testID="unseen"
        label="I haven’t inspected the car. Covers are subject to inspection." />
      <Extras vm={vm} />
    </View>
  );
}

/** Extras fitted (#631, app.js vSubmit step 1, desktop and phone): a chip for each extra, and other extras typed. */
export function Extras({ vm }: { vm: SubmitVehicleVM }) {
  const toggle = (x: string) => vm.setExtrasFitted(vm.extrasFitted.includes(x) ? vm.extrasFitted.filter((y) => y !== x) : [...vm.extrasFitted, x]);
  return (
    <>
      <Sec title="Extras fitted" style={{ marginTop: 26 }}
        right={<Text style={[TYPE.textSm, { color: C.sand }]}>Pick all that apply. Covering dealers ask about these.</Text>} />
      <PillRow label="Extras fitted">
        {EXTRAS.map((x) => <Pill key={x} label={x} on={vm.extrasFitted.includes(x)} onPress={() => toggle(x)} testID={`extra-${x}`} />)}
      </PillRow>
      <Box label="Other extras (optional)" style={{ maxWidth: 363, marginTop: 14 }}>
        <Field value={vm.extrasOther} onChangeText={vm.setExtrasOther} maxLength={EXTRAS_OTHER_MAX} placeholder="e.g. Spotlights" testID="extras-other" />
      </Box>
    </>
  );
}

const s = StyleSheet.create({
  read: { flexDirection: "row", alignItems: "center", gap: 12 },
  inAct: { position: "absolute", right: 6, height: 32, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1 },
});
