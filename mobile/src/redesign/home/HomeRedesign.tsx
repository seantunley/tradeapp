/** Home (01): the two doors and two counters on the desktop (#3a), three big buttons on the phone (#3c). */
import React, { useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { HeaderActions, Logo } from "../TopBar";
import { COLUMN, useTokens } from "../tokens";
import { Btn, Label } from "../ui";
import { stageOf } from "../vehicle/model";

const plural = (n: number) => (n > 1 ? "s" : "");

function useCounts() {
  const { user } = useAuth();
  const [need, setNeed] = useState<number | null>(null);
  const [waiting, setWaiting] = useState<number | null>(null);
  const agent = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  useEffect(() => {
    let live = true;
    apiFetch("/api/submissions/my")
      .then((r: any) => live && setNeed((Array.isArray(r) ? r : r?.submissions ?? []).filter((s: any) => !s.retracted && stageOf(s) === "decide").length))
      .catch(() => live && setNeed(0));
    if (agent) apiFetch("/api/cover/submissions").then((r: any) => live && setWaiting((r?.submissions ?? []).length)).catch(() => live && setWaiting(0));
    return () => { live = false; };
  }, [agent]);
  const n = need ?? 0, w = waiting ?? 0;
  return {
    dealership: user?.dealership?.name || user?.company_info?.company_name || "",
    need: n, waiting: w, agent,
    decideLine: n ? `${n} car${plural(n)} need${n > 1 ? "" : "s"} an outcome` : "No outcomes outstanding",
    giveLine: w ? `${w} car${plural(w)} waiting for your cover` : "No cars waiting for cover",
  };
}

function Desktop() {
  const t = useTokens();
  const router = useRouter();
  const c = useCounts();
  const door = (icon: "up" | "downArrow", title: string, line: string, action: React.ReactNode, to: string) => (
    <Pressable onPress={() => router.push(to as never)} style={({ hovered }: any) => [s.door, { borderColor: hovered ? t.text : t.divider }]}>
      <View style={[s.icon, { borderColor: t.divider }]}><NavIcon name={icon} size={20} color={t.text} /></View>
      <Text style={[heading(600), { fontSize: 40, lineHeight: 40, color: t.text }]}>{title}</Text>
      <Text style={[body(400), { fontSize: 15, lineHeight: 23.25, color: t.text70 }]}>{line}</Text>
      <View style={{ marginTop: "auto" }}>{action}</View>
    </Pressable>
  );
  const counter = (n: number, line: string, to: string, last?: boolean) => (
    <Pressable onPress={() => router.push(to as never)} style={[s.counter, !last && { borderRightWidth: 1, borderRightColor: t.divider }]}>
      <Text style={[heading(600), { fontSize: 36, lineHeight: 36, minWidth: 36, color: t.text }]}>{n}</Text>
      <Text style={[body(400), { flex: 1, fontSize: 15, color: t.text }]}>{line}</Text>
      <NavIcon name="chevron" size={16} color={t.text} />
    </Pressable>
  );
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={s.page}>
      <View>
        <Label style={{ letterSpacing: 1.54 }}>{c.dealership}</Label>
        <Text style={[heading(600), { fontSize: 64, lineHeight: 64, marginTop: 8, letterSpacing: -0.96, color: t.text }]}>Get cover. Give cover.</Text>
      </View>
      <View style={{ flexDirection: "row", gap: 24 }}>
        {door("up", "Get cover", "Scan the licence disc. TradeAPP values the car and dealers place blind covers.",
          <Btn kind="primary" size={18} label="Scan licence disc" onPress={() => router.push("/get-cover" as never)} style={{ paddingVertical: 14, paddingHorizontal: 14 }} />, "/get-cover")}
        {door("downArrow", "Give cover", "See cars waiting for cover and place your blind number.",
          <Btn size={18} label="Open cover queue" onPress={() => router.push("/cover" as never)} style={{ paddingVertical: 14, paddingHorizontal: 14 }} />, "/cover")}
      </View>
      <View style={[s.counters, { borderColor: t.divider }]}>
        {counter(c.need, c.decideLine, "/submissions")}
        {counter(c.waiting, c.giveLine, "/cover", true)}
      </View>
    </ScrollView>
  );
}

function Mobile() {
  const t = useTokens();
  const router = useRouter();
  const c = useCounts();
  const big = (title: string, line: string, right: React.ReactNode, to: string, primary?: boolean) => (
    <Pressable onPress={() => router.push(to as never)} testID={`home-${to.slice(1)}`}
      style={[s.big, primary ? { backgroundColor: t.accent, borderColor: t.accent } : { borderColor: t.divider }]}>
      <View style={{ gap: 2 }}>
        <Text style={[heading(600), { fontSize: 24, color: primary ? t.onAccent : t.text }]}>{title}</Text>
        <Text style={[body(500), { fontSize: 13, color: primary ? t.onAccent : t.text65 }]}>{line}</Text>
      </View>
      {right}
    </Pressable>
  );
  const n = (v: number) => <Text style={[heading(600), { fontSize: 32, color: t.text }]}>{v}</Text>;
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={s.mhead}><Logo height={22} /><HeaderActions /></View>
      <ScrollView contentContainerStyle={s.mbody}>
        <View>
          <Label size={10} style={{ letterSpacing: 1.4 }}>{c.dealership}</Label>
          <Text style={[heading(600), { fontSize: 38, lineHeight: 38, marginTop: 4, letterSpacing: -0.57, color: t.text }]}>{"Get cover.\nGive cover."}</Text>
        </View>
        {big("Get cover", "Scan the licence disc", <NavIcon name="getCover" size={26} color={t.onAccent} />, "/scan", true)}
        {big("Give cover", c.giveLine, n(c.waiting), "/cover")}
        {big("My submissions", c.decideLine, n(c.need), "/submissions")}
      </ScrollView>
    </SafeAreaView>
  );
}

export function HomeRedesign() {
  const { width } = useWindowDimensions();
  return Platform.OS === "web" && width >= COLUMN.wideFrom ? <Desktop /> : <Mobile />;
}

const s = StyleSheet.create({
  page: { paddingTop: 56, paddingHorizontal: 64, paddingBottom: 64, gap: 28 },
  door: { flex: 1, padding: 32, gap: 12, minHeight: 240, borderWidth: 1, borderRadius: 12 },
  icon: { width: 44, height: 44, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  counters: { flexDirection: "row", borderWidth: 1 },
  counter: { flex: 1, flexDirection: "row", alignItems: "center", gap: 16, paddingVertical: 18, paddingHorizontal: 22 },
  mhead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 8, paddingHorizontal: 16, paddingBottom: 12 },
  mbody: { paddingTop: 12, paddingHorizontal: 16, paddingBottom: 20, gap: 14 },
  big: { minHeight: 96, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, borderWidth: 1, borderRadius: 10 },
});
