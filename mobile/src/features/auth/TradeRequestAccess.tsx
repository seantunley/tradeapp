/**
 * Request dealer access 1b (docs/design/README.md): the three-step explainer on the left, the form on the right
 * (stacked on a phone). Sending opens WhatsApp to the TradeAPP admin with the details filled in, then says so;
 * there is no access-request store on the server (public sign-up is off by design).
 */
import React, { useState } from "react";
import { Linking, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Pressable } from "@/src/components/HapticButtons";
import { radius, useThemeColors } from "@/src/theme";
import { GhostButton, PrimaryButton, SecondaryButton, TradeInput, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import { PROVINCES, ROLES, missingField, whatsappUrl, type AccessRequest } from "./requestAccess";

const STEPS = [
  ["Tell us about your dealership", "Two minutes. No documents yet."],
  ["We verify you", "Usually within one working day."],
  ["Start trading", "Submit cars and give cover straight away."],
];

export function TradeRequestAccess() {
  const c = useThemeColors();
  const s = useTradeStyles();
  const wide = useWindowDimensions().width >= 1024;
  const router = useRouter();
  const ref = useLocalSearchParams<{ ref?: string }>().ref;
  const [r, setR] = useState<AccessRequest>({
    firstName: "", surname: "", dealership: "", email: "", mobile: "", province: PROVINCES[0], role: ROLES[1],
    referral: (Array.isArray(ref) ? ref[0] : ref) || "",
  });
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const set = (k: keyof AccessRequest) => (v: string) => { setR((x) => ({ ...x, [k]: v })); setError(null); };
  const send = async () => {
    const gap = missingField(r);
    if (gap) { setError(gap); return; }
    try { await Linking.openURL(whatsappUrl(r)); setSent(true); } catch {
      setError("Couldn't open WhatsApp. Message us on +27 84 881 9073.");
    }
  };

  const half = wide ? { flex: 1 } : undefined;
  const form = sent ? (
    <View style={{ gap: 12 }} testID="request-sent">
      <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: c.lime, alignItems: "center", justifyContent: "center" }}>
        <Ionicons name="logo-whatsapp" size={26} color={c.onLime} />
      </View>
      <Text style={{ fontSize: 28, fontWeight: "800", color: c.text }}>Send it on WhatsApp</Text>
      <Text style={s.muted}>{"Your details are in the WhatsApp message. Send it, and we'll verify your dealership and reply within one working day."}</Text>
      <SecondaryButton label="Back to the form" onPress={() => setSent(false)} />
    </View>
  ) : (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: wide ? "row" : "column", gap: 12 }}>
        <TradeInput label="First name" value={r.firstName} onChangeText={set("firstName")} style={half} testID="ra-first" />
        <TradeInput label="Surname" value={r.surname} onChangeText={set("surname")} style={half} testID="ra-surname" />
      </View>
      <TradeInput label="Dealership name" value={r.dealership} onChangeText={set("dealership")} placeholder="As registered" testID="ra-dealership" />
      <View style={{ flexDirection: wide ? "row" : "column", gap: 12 }}>
        <TradeInput label="Work email" value={r.email} onChangeText={set("email")} placeholder="you@dealer.co.za" autoCapitalize="none" keyboardType="email-address" style={half} testID="ra-email" />
        <TradeInput label="Mobile" value={r.mobile} onChangeText={set("mobile")} placeholder="082 000 0000" keyboardType="phone-pad" style={half} testID="ra-mobile" />
      </View>
      <Pills label="Province" options={PROVINCES} value={r.province} onPick={set("province")} />
      <Pills label="Your role" options={ROLES} value={r.role} onPick={set("role")} />
      <TradeInput label="Referral code (optional)" value={r.referral} onChangeText={set("referral")} autoCapitalize="characters" mono testID="ra-referral" />
      {error ? <Text style={{ color: c.tradeDanger }} testID="ra-error">{error}</Text> : null}
      <PrimaryButton label="Request access on WhatsApp" onPress={send} testID="ra-send" />
      <Text style={[s.muted, { fontSize: 12 }]}>
        {"By requesting access you agree to the "}
        <Text style={{ textDecorationLine: "underline", color: c.text }} onPress={() => router.push("/privacy" as never)}>privacy policy</Text>.
      </Text>
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top", "bottom"]} testID="trade-request-access">
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={wide
        ? { flexGrow: 1, flexDirection: "row", gap: 64, paddingVertical: 56, paddingHorizontal: 72 }
        : { padding: 20, gap: 20 }}>
        <View style={[{ gap: 16 }, wide && { flex: 1 }]}>
          <GhostButton label="← Sign in" onPress={() => router.replace("/(auth)/login")} />
          <Text style={{ fontSize: wide ? 52 : 36, lineHeight: wide ? 54 : 38, fontWeight: "800", color: c.text }}>Request dealer access</Text>
          <Text style={[s.muted, { fontSize: 15, maxWidth: 420 }]}>TradeApp is for verified South African dealerships. We check every request before switching on access.</Text>
          <View style={{ borderTopWidth: 1, borderTopColor: c.border }}>
            {STEPS.map(([t, d], i) => (
              <View key={t} style={{ flexDirection: "row", gap: 14, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: c.border }}>
                <View style={{ width: 28, height: 28, borderRadius: 14, borderWidth: 1, borderColor: c.border, alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ fontWeight: "700", color: c.text }}>{i + 1}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 17, fontWeight: "700", color: c.text }}>{t}</Text>
                  <Text style={[s.muted, { fontSize: 13 }]}>{d}</Text>
                </View>
              </View>
            ))}
          </View>
        </View>
        <View style={[s.card, { padding: 28, borderRadius: 14, alignSelf: "flex-start" }, wide ? { width: 560 } : { alignSelf: "stretch" }]}>{form}</View>
      </ScrollView>
    </SafeAreaView>
  );
}

function Pills({ label, options, value, onPick }: { label: string; options: readonly string[]; value: string; onPick: (v: string) => void }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.eyebrow}>{label}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {options.map((o) => {
          const on = o === value;
          return (
            <Pressable key={o} onPress={() => onPick(o)} accessibilityRole="radio" accessibilityState={{ selected: on }}
              style={{ minHeight: 36, paddingHorizontal: 14, justifyContent: "center", borderRadius: radius.pill, borderWidth: 1, borderColor: on ? c.text : c.border, backgroundColor: on ? c.text : "transparent" }}>
              <Text style={{ color: on ? c.bg : c.text, fontSize: 14 }}>{o}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
