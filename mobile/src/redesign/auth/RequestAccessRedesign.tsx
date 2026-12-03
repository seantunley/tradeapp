/**
 * Request dealer access (10, prototype #1b): who you are and your dealership; stored and emailed to TradeAPP's support
 * address, and an admin creates the account once the dealership is verified (owner's decision). ?ref=CODE fills the
 * referral code, as today's /register links do.
 */
import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiFetch } from "@/src/api";
import { body, heading, mono } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Select } from "../submit/controls";
import { COLUMN, useTokens } from "../tokens";
import { Btn, Field } from "../ui";
import { FontGate, Labelled, TextLink, useWide } from "./parts";

const PROVINCES = ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "Northern Cape", "North West", "Western Cape"];
const ROLES = ["Dealer principal", "Used car manager", "Sales executive"];
const STEPS: [string, string][] = [
  ["Tell us about your dealership", "Two minutes. No documents yet."],
  ["We verify you", "Usually within one working day."],
  ["Start trading", "Submit cars and give cover straight away."],
];
const R8 = { borderRadius: 8 } as const;

function RequestAccess() {
  const t = useTokens();
  const router = useRouter();
  const wide = useWide();
  const { ref } = useLocalSearchParams<{ ref?: string }>();
  const [f, setF] = useState({ first_name: "", surname: "", dealership: "", email: "", mobile: "", province: "Gauteng",
    role: "Dealer principal", referral_code: (Array.isArray(ref) ? ref[0] : ref ?? "").toUpperCase() });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => { setF((x) => ({ ...x, [k]: v })); setError(null); };
  const send = async () => {
    if (!f.first_name.trim() || !f.surname.trim() || !f.dealership.trim() || !/^\S+@\S+\.\S+$/.test(f.email.trim()) || f.mobile.replace(/\D/g, "").length < 9) {
      return setError("Fill in your name, dealership, a work email and your mobile number.");
    }
    setBusy(true);
    try {
      await apiFetch("/api/access-requests", { method: "POST", body: JSON.stringify({ ...f, referral_code: f.referral_code.trim() || null }) });
      setDone(true);
    } catch (e: any) {
      setError(e?.message || "Couldn't send your request. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  const field = (k: keyof typeof f, label: string, extra: object = {}) => (
    <Labelled label={label}><Field value={f[k]} onChangeText={set(k)} style={R8} testID={`ra-${k}`} {...extra} /></Labelled>
  );
  const pair = (a: React.ReactNode, b: React.ReactNode) => (
    <View style={s.pair}><View style={s.half}>{a}</View><View style={s.half}>{b}</View></View>
  );

  const info = (
    <View style={{ flex: 1, minWidth: 0, gap: 16 }}>
      <TextLink label="← Sign in" onPress={() => router.replace("/(auth)/login")} />
      <Text style={[heading(600), { fontSize: wide ? 52 : 40, lineHeight: wide ? 52 : 40, letterSpacing: wide ? -0.78 : -0.6, color: t.text }]}>Request dealer access</Text>
      <Text style={[body(400), { fontSize: 15, lineHeight: 23.25, maxWidth: 420, color: t.muted }]}>
        TradeApp is for verified South African dealerships. We check every request before switching on access.
      </Text>
      <View style={{ marginTop: 10, borderTopWidth: 1, borderTopColor: t.divider }}>
        {STEPS.map(([title, line], i) => (
          <View key={title} style={[s.step, { borderBottomColor: t.divider }]}>
            <View style={[s.num, { borderColor: t.divider }]}><Text style={[heading(600), { fontSize: 14, color: t.text }]}>{i + 1}</Text></View>
            <View style={{ flex: 1 }}>
              <Text style={[heading(600), { fontSize: 17, color: t.text }]}>{title}</Text>
              <Text style={[body(400), { fontSize: 13, lineHeight: 20.15, color: t.muted }]}>{line}</Text>
            </View>
          </View>
        ))}
      </View>
    </View>
  );
  const card = (
    <View style={[s.card, { borderColor: t.divider }, wide && { width: 560 }]}>
      {done ? (
        <>
          <View style={[s.tick, { backgroundColor: t.accent }]}><NavIcon name="check" size={26} color={t.onAccent} /></View>
          <Text style={[heading(600), { fontSize: 28, color: t.text }]}>Request received</Text>
          <Text style={[body(400), { fontSize: 14, color: t.muted }]}>{"We'll verify your dealership and email you within one working day."}</Text>
          <Btn label="Back to the form" onPress={() => setDone(false)} testID="ra-again" />
        </>
      ) : (
        <>
          <View style={{ gap: 12 }}>
            {pair(field("first_name", "First name", { autoComplete: "given-name" }), field("surname", "Surname", { autoComplete: "family-name" }))}
            {field("dealership", "Dealership name", { placeholder: "As registered" })}
            {pair(field("email", "Work email", { placeholder: "you@dealer.co.za", autoCapitalize: "none", keyboardType: "email-address" }),
              field("mobile", "Mobile", { placeholder: "082 000 0000", keyboardType: "phone-pad" }))}
            {pair(
              <Labelled label="Province"><Select title="Province" value={f.province} options={PROVINCES} onChange={set("province")} testID="ra-province" /></Labelled>,
              <Labelled label="Your role"><Select title="Your role" value={f.role} options={ROLES} onChange={set("role")} testID="ra-role" /></Labelled>,
            )}
            {field("referral_code", "Referral code (optional)", { autoCapitalize: "characters", style: [R8, mono] })}
          </View>
          {error ? <Text style={[body(400), { fontSize: 13, color: t.danger }]} testID="ra-error">{error}</Text> : null}
          <Btn kind="primary" size={17} label={busy ? "Sending…" : "Request access"} onPress={send} disabled={busy} style={{ minHeight: 48 }} testID="ra-send" />
          <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.muted }]}>
            {"By requesting access you agree to the "}
            <Text onPress={() => router.push("/privacy" as never)} style={{ textDecorationLine: "underline" }}>privacy policy</Text>.
          </Text>
        </>
      )}
    </View>
  );
  if (wide) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={s.wide}>
        {info}{card}
      </ScrollView>
    );
  }
  return (
    <SafeAreaView edges={["top", "bottom"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={s.phone} keyboardShouldPersistTaps="handled">{info}{card}</ScrollView>
    </SafeAreaView>
  );
}

export function RequestAccessRedesign() {
  return <FontGate><RequestAccess /></FontGate>;
}

const s = StyleSheet.create({
  wide: { flexGrow: 1, flexDirection: "row", alignItems: "flex-start", gap: 64, paddingVertical: 56, paddingHorizontal: 72, minHeight: 680,
    width: "100%", maxWidth: COLUMN.maxWidth, alignSelf: "center" },
  phone: { padding: 20, paddingBottom: 32, gap: 28 },
  card: { padding: 28, borderWidth: 1, borderRadius: 14, gap: 14 },
  pair: { flexDirection: "row", gap: 12 },
  half: { flex: 1, flexBasis: 0, minWidth: 0 },
  step: { flexDirection: "row", gap: 14, paddingVertical: 14, borderBottomWidth: 1 },
  num: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  tick: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center" },
});
