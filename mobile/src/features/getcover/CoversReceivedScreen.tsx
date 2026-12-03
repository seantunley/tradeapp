/**
 * Get cover 4b (desktop) and 4c (phone), docs/design/README.md: the car, its covers highest first as radio rows, then
 * "Accept cover · R x" and "Decline all"; accepting asks to confirm (a dialog on desktop, a sheet on the phone), then
 * shows "Deal done" with Call, WhatsApp and Undo; declining shows "All covers declined" with Undo. Covers don't
 * expire (owner's decision), so there is no expiry banner. Fills the width (this repo's rule).
 */
import React from "react";
import { ActivityIndicator, Image, Linking, Modal, Pressable as RNPressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { Pressable } from "@/src/components/HapticButtons";
import { radius, shadows, useThemeColors } from "@/src/theme";
import { useAuth } from "@/src/context/AuthContext";
import { formatZAR } from "@/src/utils/format";
import { buildWhatsappUrl } from "@/src/utils/whatsapp";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { ago, rangeLine, titleOf } from "@/src/features/vehicle/trade/tradeModel";
import { PrimaryButton, SecondaryButton, Tag, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import type { CoversReceived } from "@/src/features/getcover/useCoversReceived";

export function CoversReceivedScreen({ g, id }: { g: CoversReceived; id: string }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  const router = useRouter();
  const { user } = useAuth();
  const wide = useWindowDimensions().width >= 1024;
  const canRecord = !!(user?.is_manager ?? user?.is_pricing_agent); // the server's rule: managers record outcomes
  const back = () => router.replace(`/vehicle/${id}` as never);

  if (!g.sub) {
    return (
      <SafeAreaView style={[styles.center, { backgroundColor: c.bg }]}>
        {g.loadError ? <Text style={{ color: c.text }}>{g.loadError}</Text> : <ActivityIndicator color={c.text} />}
      </SafeAreaView>
    );
  }
  const n = g.covers.length;
  const photo = g.sub.thumbnail || resolvePhoto(g.sub.photos, "front_quarter") || resolvePhoto(g.sub.photos, "front");
  const whatsapp = (phone: string) => Linking.openURL(buildWhatsappUrl(phone, `Hi, about your cover on ${g.sub.reference || "my vehicle"}`));

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top", "bottom"]} testID="get-cover-received">
      {!wide ? (
        <View style={[styles.phoneHeader, { borderBottomColor: c.border }]}>
          <Pressable onPress={back} accessibilityRole="button" accessibilityLabel="Back to the vehicle" style={[styles.iconBtn, { borderColor: c.border }]}>
            <Ionicons name="chevron-back" size={18} color={c.text} />
          </Pressable>
          <Text style={{ flex: 1, fontSize: 20, fontWeight: "800", color: c.text }}>Get cover</Text>
        </View>
      ) : null}
      <ScrollView contentContainerStyle={{ padding: wide ? 32 : 16, gap: 14 }}>
        {wide ? (
          <Pressable onPress={back} accessibilityRole="link" style={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 32 }}>
            <Ionicons name="chevron-back" size={16} color={c.textSecondary} />
            <Text style={[s.muted, { fontSize: 13 }]}>Full vehicle</Text>
          </Pressable>
        ) : null}
        <View style={[s.card, { flexDirection: "row", gap: wide ? 18 : 12, alignItems: "center", padding: wide ? 18 : 12 }]}>
          {photo ? <Image source={{ uri: photo }} style={{ width: wide ? 120 : 72, height: wide ? 80 : 52, borderRadius: 4 }} /> : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            {g.sub.reference ? <Text style={s.eyebrow}>{g.sub.reference}</Text> : null}
            <Text style={{ fontSize: wide ? 26 : 17, fontWeight: "800", color: c.text }} numberOfLines={2}>{titleOf(g.sub)}</Text>
            <Text style={[s.muted, { fontSize: 13 }]}>{rangeLine(g.sub)}</Text>
          </View>
        </View>

        {g.state === "open" ? (
          <>
            <Text style={s.eyebrow}>{`${n} cover${n > 1 ? "s" : ""} from dealers, highest first`}</Text>
            {g.covers.map((cv) => {
              const on = cv.id === g.picked;
              return (
                <Pressable key={cv.id} onPress={() => g.setPicked(cv.id)} accessibilityRole="radio" accessibilityState={{ selected: on }}
                  testID={`get-cover-row-${cv.id}`}
                  style={[styles.row, { borderColor: on ? c.text : c.border, backgroundColor: on ? c.limeTint : "transparent", minHeight: wide ? 72 : 64 }]}>
                  <View style={[styles.radio, { borderColor: c.text }]}>{on ? <View style={[styles.radioDot, { backgroundColor: c.text }]} /> : null}</View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontSize: wide ? 20 : 16, fontWeight: "700", color: c.text }}>{cv.agent_name || "Cover dealer"}</Text>
                    <Text style={[s.muted, { fontSize: wide ? 13 : 12 }]} numberOfLines={1}>
                      {(wide ? [cv.agent_dealership_name, "Subject to view", ago(cv.created_at)] : [cv.agent_dealership_name]).filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                  <Text style={[s.money, { fontSize: wide ? 32 : 22 }]}>{formatZAR(cv.price_zar)}</Text>
                </Pressable>
              );
            })}
            {wide && canRecord ? (
              <View style={{ flexDirection: "row", gap: 12, marginTop: 6 }}>
                <PrimaryButton label={`Accept cover · ${formatZAR(g.chosen?.price_zar)}`} onPress={g.confirm.show} style={{ flex: 2 }} testID="get-cover-accept" />
                <SecondaryButton label={g.busy === "decline" ? "Declining" : "Decline all"} onPress={g.declineAll} disabled={!!g.busy} style={{ flex: 1 }} testID="get-cover-decline" />
              </View>
            ) : null}
            <Text style={[s.muted, { fontSize: wide ? 13 : 12 }]}>
              {wide ? "Dealers never see each other's numbers. Accepting confirms the cover with that dealer and closes the others." : "Dealers never see each other's numbers."}
              {canRecord ? "" : " A manager on your dealership accepts covers."}
            </Text>
          </>
        ) : null}

        {g.state === "empty" ? (
          <View style={[styles.empty, { borderColor: c.border }]}>
            <Text style={[s.muted, { fontSize: 15, textAlign: "center" }]}>{"No covers yet. You'll get a notification the moment one lands."}</Text>
          </View>
        ) : null}

        {g.state === "accepted" ? (
          <View style={[styles.result, { borderColor: c.text }]} testID="get-cover-accepted">
            <View style={{ alignSelf: "flex-start" }}><Tag label="Deal done" accent /></View>
            <Text style={[s.money, { fontSize: wide ? 32 : 24 }]}>{formatZAR(g.sub.deal?.final_price_zar)}</Text>
            <Text style={{ fontSize: 15, color: c.text }}>
              {[g.sub.deal?.buyer?.name, g.sub.deal?.buyer?.dealership].filter(Boolean).join(" · ") || "Cover dealer"}
            </Text>
            <View style={{ flexDirection: wide ? "row" : "column", gap: 10 }}>
              {g.accepted?.agent_phone ? (
                <>
                  <PrimaryButton label={`Call ${g.accepted.agent_phone}`} onPress={() => Linking.openURL(`tel:${g.accepted!.agent_phone}`)} />
                  <SecondaryButton label="WhatsApp" onPress={() => whatsapp(g.accepted!.agent_phone!)} />
                </>
              ) : null}
              {canRecord ? <SecondaryButton label={g.busy === "undo" ? "Undoing" : "Undo"} onPress={g.undo} disabled={!!g.busy} testID="get-cover-undo" style={wide ? { marginLeft: "auto" } : null} /> : null}
            </View>
          </View>
        ) : null}

        {g.state === "declined" ? (
          <View style={[styles.result, { borderColor: c.border, flexDirection: wide ? "row" : "column", alignItems: wide ? "center" : "stretch" }]} testID="get-cover-declined">
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: wide ? 24 : 20, fontWeight: "800", color: c.text }}>All covers declined</Text>
              <Text style={[s.muted, { fontSize: 14 }]}>Recorded as no deal.</Text>
            </View>
            {canRecord ? <SecondaryButton label={g.busy === "undo" ? "Undoing" : "Undo"} onPress={g.undo} disabled={!!g.busy} testID="get-cover-undo" /> : null}
          </View>
        ) : null}
      </ScrollView>

      {!wide && g.state === "open" && canRecord ? (
        <View style={[styles.sticky, { borderTopColor: c.border, backgroundColor: c.bg }]}>
          <PrimaryButton label={`Accept · ${formatZAR(g.chosen?.price_zar)}`} onPress={g.confirm.show} style={{ flex: 1, minHeight: 52 }} testID="get-cover-accept" />
          <SecondaryButton label="Decline all" onPress={g.declineAll} disabled={!!g.busy} style={{ width: 110, minHeight: 52 }} testID="get-cover-decline" />
        </View>
      ) : null}

      <Modal visible={g.confirm.open} transparent animationType={wide ? "fade" : "slide"} onRequestClose={g.confirm.close}>
        <View style={{ flex: 1, justifyContent: wide ? "center" : "flex-end", alignItems: wide ? "center" : "stretch" }}>
          <RNPressable style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(0,0,0,0.6)" }]} onPress={g.confirm.close} accessibilityLabel="Cancel" />
          <View style={[wide ? styles.dialog : styles.sheet, shadows.soft, { backgroundColor: c.bg, borderColor: c.border }]} testID="get-cover-confirm">
            {!wide ? <View style={[styles.grabber, { backgroundColor: c.border }]} /> : null}
            <Text style={{ fontSize: wide ? 24 : 22, fontWeight: "800", color: c.text }}>Accept this cover?</Text>
            <View style={[styles.confirmRow, wide ? { borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.border, paddingVertical: 12 } : null]}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: "700", color: c.text }}>{g.chosen?.agent_name || "Cover dealer"}</Text>
                <Text style={[s.muted, { fontSize: 13 }]}>{g.chosen?.agent_dealership_name || ""}</Text>
              </View>
              <Text style={[s.money, { fontSize: wide ? 28 : 26 }]}>{formatZAR(g.chosen?.price_zar)}</Text>
            </View>
            <Text style={[s.muted, { fontSize: 13 }]}>
              {wide ? "The dealer is notified straight away and the other covers close. This records the deal as done." : "The dealer is notified and the other covers close."}
            </Text>
            <View style={{ flexDirection: wide ? "row" : "column-reverse", gap: 10, justifyContent: "flex-end" }}>
              <SecondaryButton label="Cancel" onPress={g.confirm.close} />
              <PrimaryButton label="Confirm cover" onPress={g.accept} loading={g.busy === "accept"} testID="get-cover-confirm-btn" style={!wide ? { minHeight: 52 } : null} />
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  phoneHeader: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  iconBtn: { width: 44, height: 44, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 12, borderWidth: 1, borderRadius: radius.md },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  radioDot: { width: 10, height: 10, borderRadius: 5 },
  empty: { padding: 28, borderWidth: 1, borderStyle: "dashed", borderRadius: radius.md },
  result: { padding: 20, borderWidth: 1, borderRadius: radius.md, gap: 12 },
  sticky: { flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, borderTopWidth: StyleSheet.hairlineWidth },
  dialog: { width: 440, maxWidth: "92%", padding: 24, borderRadius: 12, borderWidth: 1, gap: 12 },
  sheet: { padding: 16, paddingBottom: 28, borderTopLeftRadius: 16, borderTopRightRadius: 16, borderTopWidth: 1, gap: 12 },
  grabber: { width: 40, height: 4, borderRadius: 2, alignSelf: "center" },
  confirmRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
});
