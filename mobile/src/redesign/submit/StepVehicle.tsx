/** Step 1 Vehicle (app.js vSubmit step 1): the disc read, identity, specification, mileage, body type and the unseen check. */
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View, type TextInput, type ScrollView } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { PROVINCES } from "@/src/features/dealers/addressLines";
import { COLOURS } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { vehicleErrors } from "@/src/features/submit/vehicleErrors";
import { vinUnknown } from "@/src/utils/vin";
import { body, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { C, useDesk } from "../tokens";
import { Btn, Callout, Field, Labelled, Sec } from "../ui";
import { Box, Check, Grid, Select } from "./controls";
import { BODY_TYPES, blank, CATALOGUE, digits, grouped, monthYear, provinceFor } from "./model";
import type { useCatalogue } from "./useCatalogue";

const TRACKED = { letterSpacing: 1 } as const; // the VIN's `.num` .06em tracking

/** forId: the dealership chosen for this car in a group manager's "all" view (see SubmitDealershipPicker); linked: the
 * dealership a scan link was sent for, which the car goes to. */
export function StepVehicle({ vm, cat, cols, forId, linked, attempt = 0, scroll }: {
  vm: SubmitVehicleVM; cat: ReturnType<typeof useCatalogue>; cols: number; forId: string | null; linked: string | null;
  attempt?: number; scroll?: React.RefObject<ScrollView | null>;
}) {
  const router = useRouter();
  const desk = useDesk();
  const { user } = useAuth();
  const acting = useActingDealership();
  const disc = vm.licenseDiskInfo;
  const errors = attempt ? vehicleErrors(vm) : undefined;
  const problems = Object.entries(errors ?? {}).filter(([, message]) => message);
  const first = React.useRef<TextInput | View | HTMLSelectElement | null>(null);
  const setFirst = React.useCallback((node: TextInput | View | HTMLSelectElement | null) => {
    first.current = node;
  }, []);
  const target = (key: keyof ReturnType<typeof vehicleErrors>) => key === problems[0]?.[0] ? setFirst : undefined;
  // Only move on Continue or Submit. Editing one field must never move focus to another.
  React.useEffect(() => {
    const node = first.current;
    if (!attempt || !node) return;
    node.focus();
    if (Platform.OS === "web") {
      (node as HTMLElement).scrollIntoView?.({ block: "center" });
    } else if (scroll?.current && "measureLayout" in node) {
      node.measureLayout(scroll.current.getInnerViewNode(), (_, y) => scroll.current?.scrollTo({ y: Math.max(0, y - 60) }));
    }
  }, [attempt, scroll]);
  const now = new Date().getFullYear();
  const regYears: number[] = [];
  // While a year is still being typed, avoid mounting thousands of registration options for "2" or "20".
  const firstYear = vm.yearOfProduction && vm.yearOfProduction >= 1000 ? vm.yearOfProduction : now - 40;
  for (let y = now + 1; y >= firstYear; y--) regYears.push(y);
  const title = [vm.yearRegistered, vm.make, vm.model, vm.derivative].filter(Boolean).join(" ") || [disc?.make, disc?.model].filter(Boolean).join(" ");
  // Back to this same form with the disc read (#1499): any other scan starts a form for another car.
  const rescan = () => (Platform.OS === "web" ? vm.handleWebDesktopScan() : router.push("/scan?returnPath=submit" as never));
  const readOnly = (value?: string | null) => <Field value={value ?? ""} editable={false} placeholder="—" />;
  const spec = CATALOGUE.map((f, i) => (
    <Labelled key={f.key} label={`${f.label} *`} error={errors?.[f.key]}>
      {vm.manualEntry ? (
        <Field ref={target(f.key)} value={cat.values[f.key] == null ? "" : String(cat.values[f.key])} testID={`manual-${f.key}`}
          keyboardType={f.key === "year_of_production" ? "number-pad" : "default"} maxLength={f.key === "year_of_production" ? 4 : 80}
          onChangeText={(v) => cat.setters[f.key](f.key === "year_of_production" ? (digits(v) || null) : v)} />
      ) : (
        <Select controlRef={target(f.key)} title={f.label} value={cat.values[f.key]} options={cat.options(i)} onChange={(v) => cat.pick(i, v)} testID={`pick-${f.key}`} />
      )}
    </Labelled>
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
          <Btn small label={vm.webScanning ? "Reading…" : "Re-scan"} disabled={vm.webScanning} testID="rescan" onPress={rescan} style={{ minHeight: 44 }} />
        </Callout>
      ) : null}
      {vm.webScanError ? <Text role="alert" style={[TYPE.textSm, { color: C.red, marginTop: 12 }]}>{vm.webScanError}</Text> : null}
      <Text style={[TYPE.textSm, { color: C.sand, marginTop: 10 }]}>* Required fields</Text>
      {problems.length ? (
        <Text testID={vm.error ? "vehicle-errors" : "submit-error"} style={[TYPE.textSm, { color: C.red, marginTop: 8 }]}>
          {`Check ${problems.length} ${problems.length === 1 ? "field" : "fields"}. ${problems.map(([, message]) => message).join(" ")}`}
        </Text>
      ) : null}
      <View style={{ marginTop: vm.scannedIdentity ? 16 : 10 }}>
        <Grid cols={cols}>
          <Labelled label="Registration" error={errors?.registration}>
            <Field ref={target("registration")} value={vm.manualLicenseNumber} onChangeText={(v) => vm.setManualLicenseNumber(v.toUpperCase())} autoCapitalize="characters" testID="reg" />
          </Labelled>
          <Labelled label="VIN" error={errors?.vin}>
            <View style={{ justifyContent: "center" }}>
              {/* The raw text is kept (#456): the one VIN rule (src/utils/vin) judges it, and only its canonical typedVin()
                  is sent. Upper-casing here would turn "ß" into "SS"; a length cap would cut a pasted, spaced VIN. */}
              <Field ref={target("vin")} value={blank(vm.vin)} onChangeText={(v) => vm.setVin(v || "TBC")} autoCapitalize="characters" autoCorrect={false}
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
          </Labelled>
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
          label={vm.manualEntry ? "Pick from the list" : "Not in the list? Type it in"} style={s.switchEntry} />} />
      <Grid cols={cols}>
        <Labelled label="Year registered *" error={errors?.year_registered}>
          <Select controlRef={target("year_registered")} title="Year registered" value={vm.yearRegistered} options={regYears} onChange={vm.setYearRegistered} testID="pick-year_registered" />
        </Labelled>
        {yop}{make}{model}{derivative}
        <Labelled label={vinUnknown(vm.vin) ? "Colour *" : "Colour"} error={errors?.colour}>
          <Select controlRef={target("colour")} title="Colour" value={vm.colour} options={COLOURS} onChange={vm.setColour} testID="pick-colour" />
        </Labelled>
        {fuel}{trans}
        <Box label="Province">
          <Select title="Province" value={vm.province ?? provinceFor(user, linked ?? acting, forId)} options={[...PROVINCES]} placeholder="Choose a province"
            onChange={vm.setProvince} testID="pick-province" />
        </Box>
      </Grid>
      {cat.missing ? (
        <Callout testID="catalogue-missing" style={{ marginTop: 14 }} lead={`Our list has no ${cat.missing.toLowerCase()} for this car`}>
          <Text style={[TYPE.textSm, { color: C.sand }]}>Type the car in instead. What you have chosen stays filled in.</Text>
          <Btn kind="link" testID="catalogue-missing-type" onPress={switchEntry} label="Type it in" style={s.switchEntry} />
        </Callout>
      ) : null}
      <View style={{ maxWidth: 740, marginTop: 14 }}>
        <Grid cols={cols === 1 ? 1 : 2}>
          <Labelled label="Current mileage (km) *" error={errors?.mileage}>
            <Field ref={target("mileage")} value={grouped(vm.mileage)} onChangeText={(v) => vm.setMileage(digits(v))} keyboardType="number-pad" placeholder="e.g. 86 000" testID="mileage" />
          </Labelled>
          <Labelled label="Body type *" error={errors?.body}>
            <Select controlRef={target("body")} title="Body type" value={vm.bodyType} options={BODY_TYPES} onChange={vm.setBodyType} testID="pick-body" />
          </Labelled>
        </Grid>
      </View>
      <Check on={vm.unseen} onPress={() => vm.setUnseen(!vm.unseen)} testID="unseen"
        label="I haven’t inspected the car. Covers are subject to inspection." />
      {vm.resubmitFromId ? null : (
        <Text testID="location-note" style={[TYPE.textSm, { color: C.sand, marginTop: 14 }]}>
          Your device’s location is saved with this car. Only TradeApp staff can see it.
        </Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  switchEntry: { minHeight: 44, alignSelf: "flex-start", flexShrink: 1 },
  read: { flexDirection: "row", alignItems: "center", gap: 12 },
  inAct: { position: "absolute", right: 6, height: 32, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1 },
});
