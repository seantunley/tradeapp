/** VIN reports (12, prototype #2b): the dealer's reports beside a "New VIN report" form on the desktop; one column on the phone. */
import React from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { body, heading, mono } from "../fonts";
import { dayMonthYear } from "../format";
import { Box, Select } from "../submit/controls";
import { COLUMN, useTokens } from "../tokens";
import { Btn, Field } from "../ui";
import { useScopeKey } from "../useScopeKey";
import { useVinReports, type Order, type VinReports } from "./useVinReports";
import { withoutSource } from "@/src/utils/dataSources";

const STATUS: Record<string, string> = { completed: "Ready", pending: "Processing", failed: "Failed", expired: "Expired" };

function Row({ o, v, phone }: { o: Order; v: VinReports; phone: boolean }) {
  const t = useTokens();
  const ready = o.status === "completed";
  const info = (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={[heading(600), { fontSize: 17, lineHeight: 20.4, color: t.text }]}>{o.make || "Vehicle"}</Text>
      <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.muted }]}>
        <Text style={mono}>{o.vin}</Text>{` · ${o.report_label || o.report_type} · ${dayMonthYear(o.ordered_at)}`}
      </Text>
      {o.status === "failed" && o.error ? <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.danger }]}>{withoutSource(o.error, "The report couldn't be completed.")}</Text> : null}
    </View>
  );
  const end = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
      <View style={[s.tag, { backgroundColor: ready ? t.accent : "transparent" }]}>
        <Text style={[body(400), s.tagText, { color: ready ? t.onAccent : t.text }]}>{STATUS[o.status ?? ""] ?? o.status}</Text>
      </View>
      {o.status === "failed" ? null : (
        <Btn label={ready ? "Download PDF" : "View"} disabled={!ready} onPress={() => v.download(o)} testID={`vin-pdf-${o.id}`}
          style={phone ? { minHeight: 44 } : null} />
      )}
    </View>
  );
  return (
    <View style={[s.row, { borderColor: t.divider }, phone ? { flexDirection: "column", alignItems: "stretch", gap: 10 } : null]} testID={`vin-order-${o.id}`}>
      {info}
      {end}
    </View>
  );
}

function List({ v, phone }: { v: VinReports; phone: boolean }) {
  const t = useTokens();
  return (
    <View style={{ gap: 12 }}>
      <Text style={[heading(600), phone ? s.h2 : s.h1, { color: t.text }]}>VIN reports</Text>
      <Text style={[body(400), { fontSize: 14, lineHeight: 21.7, color: t.muted }]}>
        {"Accident & claim history, ownership and spec reports, linked to the VIN."}
      </Text>
      {v.orders.map((o) => <Row key={o.id} o={o} v={v} phone={phone} />)}
      {v.refreshError ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }} testID="vin-refresh-error">
          <Text style={[body(400), { flex: 1, fontSize: 13, color: t.muted }]}>{"Couldn't refresh your VIN reports. Showing what loaded before."}</Text>
          <Btn label="Retry" onPress={v.reload} testID="vin-refresh-retry" />
        </View>
      ) : null}
      {v.error ? (
        <View style={{ paddingVertical: 24, alignItems: "center", gap: 10 }}>
          <Text style={[body(400), { fontSize: 14, color: t.muted }]}>{"Couldn't load your VIN reports."}</Text>
          <Btn label="Retry" onPress={v.reload} testID="vin-list-retry" />
        </View>
      ) : !v.loading && !v.orders.length ? (
        <Text style={[body(400), { paddingVertical: 24, textAlign: "center", fontSize: 14, color: t.muted }]}>No reports yet. Order your first one with New VIN report.</Text>
      ) : null}
    </View>
  );
}

function Form({ v, phone }: { v: VinReports; phone: boolean }) {
  const t = useTokens();
  const input = { borderRadius: 8, minHeight: phone ? 44 : 36 };
  return (
    <View style={[s.form, { borderColor: t.divider }, phone ? { padding: 16 } : { width: 400 }]}>
      <Text style={[heading(600), { fontSize: 24, color: t.text }]}>New VIN report</Text>
      {v.done ? (
        <>
          <Text style={[body(400), { fontSize: 15, lineHeight: 23.25, color: t.text }]}>
            {v.done === "pending" ? "Ordered. It appears in the list as Processing and we'll notify you when it's ready." : "Ready. Download it from the list."}
          </Text>
          <Btn label="Order another" onPress={v.again} testID="vin-again" />
        </>
      ) : (
        <>
          <Box label="VIN">
            <Field value={v.vin} onChangeText={(x) => v.setVin(x.toUpperCase())} placeholder="Enter VIN" autoCapitalize="characters" autoCorrect={false}
              maxLength={25} testID="vin-input" style={[mono, input, { minHeight: 44 }]} />
          </Box>
          <Btn label="Scan disc" onPress={v.scan} testID="vin-scan" style={phone ? { minHeight: 44 } : null} />
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Box label="Licence plate" style={{ flex: 1 }}>
              <Field value={v.plate} onChangeText={(x) => v.setPlate(x.toUpperCase())} placeholder="e.g. ML37YVGP" autoCapitalize="characters"
                autoCorrect={false} maxLength={12} testID="vin-plate" style={input} />
            </Box>
            <Box label="Mileage (km)" style={{ flex: 1 }}>
              <Field value={v.km} onChangeText={(x) => v.setKm(x.replace(/\D/g, "").replace(/\B(?=(\d{3})+(?!\d))/g, " "))} placeholder="e.g. 45 000"
                keyboardType="number-pad" maxLength={9} testID="vin-km" style={input} />
            </Box>
          </View>
          <Box label="Make">
            <Select title="Make" value={v.make || null} options={v.makes} onChange={v.setMake} placeholder="Choose a make" testID="vin-make" />
          </Box>
          <Box label="Report">
            <View style={{ gap: 6 }}>
              {v.reports.map((r) => {
                const on = v.pick === r.id;
                return (
                  <Pressable key={r.id} onPress={() => v.setPick(r.id)} testID={`vin-report-${r.id}`} accessibilityRole="button" accessibilityState={{ selected: on }}
                    style={[s.option, { borderColor: on ? t.text : t.divider, backgroundColor: on ? t.selected : "transparent" }, phone && { minHeight: 44 }]}>
                    <Text style={[body(500), { fontSize: 14, color: t.text }]}>{r.label}</Text>
                  </Pressable>
                );
              })}
              {v.reportsFailed ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <Text style={[body(400), { flex: 1, fontSize: 13, color: t.muted }]}>{"Couldn't load the reports for this make."}</Text>
                  <Btn label="Retry" onPress={v.retryReports} testID="vin-reports-retry" />
                </View>
              ) : !v.reports.length ? (
                <Text style={[body(400), { fontSize: 13, color: t.muted }]}>{v.reportsLoading ? "Loading the reports for this make…" : "Choose a make to see the reports for it."}</Text>
              ) : null}
            </View>
          </Box>
          {v.failed ? <Text style={[body(400), { fontSize: 13, lineHeight: 19, color: t.danger }]} testID="vin-failed">{v.failed}</Text> : null}
          {v.unsure ? (
            <View style={{ gap: 10 }} testID="vin-unsure">
              <Text style={[body(400), { fontSize: 13, lineHeight: 19, color: t.text }]}>
                {v.busy ? "Checking whether the order was placed…"
                  : "We couldn't confirm this order yet. Check again, or try again: trying again can't order it twice."}
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <View style={{ flex: 1 }}><Btn label="Check again" onPress={v.checkAgain} disabled={v.busy} style={{ minHeight: 44 }} testID="vin-check-again" /></View>
                <View style={{ flex: 1 }}><Btn label="Try again" onPress={v.tryAgain} disabled={v.busy} style={{ minHeight: 44 }} testID="vin-try-again" /></View>
              </View>
            </View>
          ) : (
            <Btn kind="primary" label={v.busy ? "Ordering…" : "Order report"} disabled={!v.canOrder} onPress={v.order} size={17}
              style={{ minHeight: 48, marginTop: 2 }} testID="vin-order" />
          )}
        </>
      )}
    </View>
  );
}

/** Keyed by user and acting dealership: a change starts afresh (form, pending order, the old list). */
export function VinReportsRedesign() {
  return <Screen key={useScopeKey()} />;
}

function Screen() {
  const v = useVinReports();
  const t = useTokens();
  const { width } = useWindowDimensions();
  if (Platform.OS === "web" && width >= COLUMN.wideFrom) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={s.page}>
        <View style={{ flex: 1, minWidth: 0 }}><List v={v} phone={false} /></View>
        <Form v={v} phone={false} />
      </ScrollView>
    );
  }
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 20 }} keyboardShouldPersistTaps="handled">
        <List v={v} phone />
        <Form v={v} phone />
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flexDirection: "row", alignItems: "flex-start", gap: 32, paddingTop: 36, paddingHorizontal: 40, paddingBottom: 44 },
  h1: { fontSize: 42, lineHeight: 47.04, letterSpacing: -0.63 },
  h2: { fontSize: 32, lineHeight: 35.84, letterSpacing: -0.48 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 14, paddingHorizontal: 16, borderWidth: 1, borderRadius: 10 },
  tag: { borderRadius: 999, paddingVertical: 3, paddingHorizontal: 10 },
  tagText: { fontSize: 11, lineHeight: 17.05, letterSpacing: 0.22 },
  form: { padding: 24, borderWidth: 1, borderRadius: 14, gap: 12 },
  option: { flexDirection: "row", alignItems: "center", paddingVertical: 10, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1 },
});
