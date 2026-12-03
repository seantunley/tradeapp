/**
 * Home, desktop 3a (two doors + two counters) and phone 3c (three tall buttons), docs/design/README.md. It reuses the
 * current home's guard (a suspended account can't submit or cover; useHomeScreen.handleGuardedNavigate) and its
 * waiting-for-cover count, which is only fetched for cover dealers. Fills the width (this repo's rule).
 */
import React, { useCallback, useState } from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { Pressable } from "@/src/components/HapticButtons";
import { radius, useThemeColors } from "@/src/theme";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { useGuardedNavigate } from "@/src/features/home/useGuardedNavigate";
import { useBoard } from "@/src/features/board/useBoard";
import { boardStage } from "@/src/features/board/boardModel";
import { PrimaryButton, SecondaryButton, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";

const GET = "/(app)/submit?intent=cover", GIVE = "/(app)/cover", BOARD = "/(app)/submissions";

export function TradeHome() {
  const board = useBoard();
  const { user } = useAuth();
  const router = useRouter();
  const go = useGuardedNavigate();
  const s = useTradeStyles();
  const c = useThemeColors();
  const wide = useWindowDimensions().width >= 1024;
  const canCover = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  const [waiting, setWaiting] = useState<number | null>(null);
  const waitingRequest = useCallback(async () => {
    if (!canCover) return null;
    const r = await apiFetch("/api/cover/submissions");
    return ((r?.submissions as any[]) || []).filter((x) => !x.my_cover).length;
  }, [canCover]);
  useLoadOnOpen(waitingRequest, { apply: setWaiting, fail: () => setWaiting(null) });
  const outcomes = board.subs.filter((x) => boardStage(x) === "decide").length;
  const dealership = user?.dealership?.name || user?.company_info?.company_name || "";

  if (!wide) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top", "left", "right"]} testID="trade-home-phone">
        <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
          {dealership ? <Text style={s.eyebrow}>{dealership}</Text> : null}
          <Text style={[s.h2, { marginBottom: 8 }]}>Get cover. Give cover.</Text>
          <BigButton icon="scan-outline" label="Get cover" detail="Scan the licence disc" primary onPress={() => go(GET, "Get Cover")} testID="home-get" />
          {canCover ? <BigButton icon="swap-horizontal-outline" label="Give cover" detail={waiting != null ? `${waiting} waiting for your cover` : "Cars waiting for your cover"} onPress={() => go(GIVE, "Give Cover")} testID="home-give" /> : null}
          <BigButton icon="albums-outline" label="My submissions" detail={`${outcomes} need${outcomes === 1 ? "s" : ""} an outcome`} onPress={() => router.push(BOARD as never)} testID="home-board" />
        </ScrollView>
      </SafeAreaView>
    );
  }
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top"]} testID="trade-home-desktop">
      <ScrollView contentContainerStyle={{ paddingHorizontal: 40, paddingVertical: 32, gap: 20 }}>
        {dealership ? <Text style={s.eyebrow}>{dealership}</Text> : null}
        <Text style={{ fontSize: 40, fontWeight: "800", color: c.text }}>Get cover. Give cover.</Text>
        <View style={{ flexDirection: "row", gap: 20 }}>
          <Door title="Get cover" body="Scan the licence disc. TradeAPP values the car and dealers place blind covers."
            action={<PrimaryButton label="Scan licence disc" onPress={() => go(GET, "Get Cover")} testID="home-get" />} />
          {canCover ? (
            <Door title="Give cover" body="See cars waiting for cover and place your blind number."
              action={<SecondaryButton label="Open cover queue" onPress={() => go(GIVE, "Give Cover")} testID="home-give" />} />
          ) : null}
        </View>
        <View style={[styles.strip, { borderColor: c.border }]}>
          <Counter n={outcomes} text={`car${outcomes === 1 ? "" : "s"} need${outcomes === 1 ? "s" : ""} an outcome`} onPress={() => router.push(BOARD as never)} testID="home-count-outcomes" />
          {canCover && waiting != null ? (
            <Counter n={waiting} text={`car${waiting === 1 ? "" : "s"} waiting for your cover`} onPress={() => go(GIVE, "Give Cover")} divider testID="home-count-waiting" />
          ) : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function Door({ title, body, action }: { title: string; body: string; action: React.ReactNode }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <View style={[s.card, { flex: 1, padding: 32, minHeight: 240, justifyContent: "space-between", gap: 16 }]}>
      <View style={{ gap: 8 }}>
        <Text style={{ fontSize: 28, fontWeight: "800", color: c.text }}>{title}</Text>
        <Text style={[s.muted, { fontSize: 16, lineHeight: 23 }]}>{body}</Text>
      </View>
      <View style={{ alignSelf: "flex-start" }}>{action}</View>
    </View>
  );
}

function Counter({ n, text, onPress, divider, testID }: { n: number; text: string; onPress: () => void; divider?: boolean; testID: string }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="link" testID={testID}
      style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 14, padding: 20, borderLeftWidth: divider ? 1 : 0, borderLeftColor: c.border }}>
      <Text style={[s.money, { fontSize: 44 }]}>{n}</Text>
      <Text style={{ flex: 1, fontSize: 16, color: c.text }}>{text}</Text>
      <Ionicons name="chevron-forward" size={20} color={c.textSecondary} />
    </Pressable>
  );
}

function BigButton({ icon, label, detail, onPress, primary, testID }: {
  icon: keyof typeof Ionicons.glyphMap; label: string; detail: string; onPress: () => void; primary?: boolean; testID: string;
}) {
  const c = useThemeColors();
  const fg = primary ? c.onLime : c.text;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}. ${detail}`} testID={testID}
      style={({ pressed }) => [styles.big, { backgroundColor: primary ? (pressed ? c.limePressed : c.lime) : c.card, borderColor: primary ? c.lime : c.border }]}>
      <Ionicons name={icon} size={28} color={fg} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 20, fontWeight: "800", color: fg }}>{label}</Text>
        <Text style={{ fontSize: 13, color: primary ? c.onLime : c.textSecondary }}>{detail}</Text>
      </View>
      <Ionicons name="chevron-forward" size={20} color={fg} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  strip: { flexDirection: "row", borderWidth: 1, borderRadius: radius.md },
  big: { minHeight: 96, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 18, borderRadius: radius.md, borderWidth: 1 },
});
