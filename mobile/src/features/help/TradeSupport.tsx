/**
 * Support 3b (docs/design/README.md): search, the FAQ accordion, "Talk to us" (WhatsApp, call, email), Send feedback
 * (opens an email with the text filled in; there is no feedback store), and links to Privacy and Why TradeApp. The
 * right column stacks under the FAQ on a phone.
 */
import React, { useState } from "react";
import { Linking, ScrollView, Text, TextInput, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Pressable } from "@/src/components/HapticButtons";
import { radius, useThemeColors } from "@/src/theme";
import { GhostButton, PrimaryButton, SecondaryButton, TradeInput, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import { FAQ, SUPPORT, faqMatches, feedbackMailto } from "./helpModel";
import { HelpBar } from "./HelpBar";

export function TradeSupport() {
  const c = useThemeColors();
  const s = useTradeStyles();
  const router = useRouter();
  const wide = useWindowDimensions().width >= 1024;
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(0);
  const [note, setNote] = useState("");
  const shown = faqMatches(q);
  const go = (url: string) => Linking.openURL(url).catch(() => {});

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top"]} testID="trade-support">
      <HelpBar><GhostButton label="Home" onPress={() => router.push("/" as never)} /></HelpBar>
      <ScrollView contentContainerStyle={{ flexDirection: wide ? "row" : "column", gap: 32, padding: wide ? 40 : 16 }}>
        <View style={{ flex: wide ? 1 : undefined, gap: 12 }}>
          <Text style={[s.h2, { fontSize: wide ? 34 : 28 }]}>Support</Text>
          <TradeInput label="Search help" value={q} onChangeText={setQ} placeholder="Search help" testID="support-search" />
          {shown.map((i) => {
            const on = open === i;
            return (
              <View key={i} style={[s.card, { borderRadius: 10 }]}>
                <Pressable onPress={() => setOpen(on ? -1 : i)} accessibilityRole="button" accessibilityState={{ expanded: on }} testID={`faq-${i}`}
                  style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 16, minHeight: 44 }}>
                  <Text style={{ flex: 1, color: c.text, fontSize: 17, fontWeight: "700" }}>{FAQ[i][0]}</Text>
                  <Text style={{ color: c.text, fontSize: 20 }}>{on ? "−" : "+"}</Text>
                </Pressable>
                {on ? <Text style={[s.muted, { paddingHorizontal: 16, paddingBottom: 14, fontSize: 14 }]} testID={`faq-answer-${i}`}>{FAQ[i][1]}</Text> : null}
              </View>
            );
          })}
          {shown.length ? null : <Text style={s.muted}>No answers match. Talk to us instead.</Text>}
        </View>
        <View style={{ width: wide ? 360 : undefined, gap: 12 }}>
          <View style={[s.card, { padding: 20, gap: 10, borderRadius: 14 }]}>
            <Text style={{ color: c.text, fontSize: 20, fontWeight: "700" }}>Talk to us</Text>
            <Text style={[s.muted, { fontSize: 13 }]}>{SUPPORT.hours}</Text>
            <PrimaryButton label="WhatsApp support" onPress={() => go(`https://wa.me/${SUPPORT.whatsapp}`)} testID="support-whatsapp" />
            <SecondaryButton label={`Call ${SUPPORT.phone}`} onPress={() => go(`tel:${SUPPORT.phone.replace(/\s/g, "")}`)} />
            <SecondaryButton label={SUPPORT.email} onPress={() => go(`mailto:${SUPPORT.email}`)} />
          </View>
          <View style={[s.card, { padding: 20, gap: 10, borderRadius: 14 }]}>
            <Text style={{ color: c.text, fontSize: 20, fontWeight: "700" }}>Send feedback</Text>
            <TextInput value={note} onChangeText={setNote} placeholder="What can we improve?" placeholderTextColor={c.textDisabled} multiline testID="support-feedback"
              style={{ minHeight: 96, borderWidth: 1, borderColor: c.border, borderRadius: radius.sm, padding: 12, color: c.text, textAlignVertical: "top" }} />
            <SecondaryButton label="Send" onPress={() => go(feedbackMailto(note))} disabled={!note.trim()} testID="support-feedback-send" />
          </View>
          <GhostButton label="Privacy policy →" onPress={() => router.push("/privacy" as never)} />
          <GhostButton label="Why TradeApp →" onPress={() => router.push("/why" as never)} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
