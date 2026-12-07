/**
 * Profile (14, prototype #3a): identity and a section list on the left, the account's cards two across on the right.
 * The phone stacks the same cards in one column. Editing, deleting the account, sharing the referral code and the
 * theme reuse today's Profile (useProfile, ProfileModals).
 */
import React, { useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { useProfile, type ProfileVM } from "@/src/features/profile/useProfile";
import { ProfileModals } from "@/src/features/profile/ProfileModals";
import { body, heading, mono } from "../fonts";
import { COLUMN, useTokens } from "../tokens";
import { Btn } from "../ui";
import { Box, DetailCard, NotificationsCard, SecurityCard, Title } from "./cards";
import { cards, fullName, initials, roleLine } from "./model";
import { useDetails } from "./useDetails";
import { useFeatures } from "@/src/utils/features";

/** The left list: the first five scroll to their card (row of the grid), the rest open their page. */
const SECTIONS: [string, number | string][] = [
  ["Contact", 0], ["Company invoice details", 0], ["Banking", 1], ["Security", 2], ["Notifications", 2],
  ["VIN reports", "/vin-reports"], ["Rewards", "/rewards"], ["Support", "/support"], ["Privacy policy", "/privacy"],
];

type V = ProfileVM & ReturnType<typeof useDetails>;

function Cards({ v, wide, onRow }: { v: V; wide: boolean; onRow?: (i: number, y: number) => void }) {
  const t = useTokens();
  const c = cards(v.user!, v.dealership);
  // Only after a fresh load for this dealership, and never in a group's "all" view (useDetails).
  const edit = v.canEdit ? [{ label: "Edit", onPress: () => v.setInvoiceOpen(true) }] : [];
  const pill = (dark: boolean) => {
    const on = (v.mode === "dark") === dark;
    return (
      <Pressable key={String(dark)} onPress={() => { if (!on) v.toggle(); }} testID={`profile-theme-${dark ? "night" : "day"}`}
        accessibilityRole="button" accessibilityState={{ selected: on }}
        style={[s.pill, { borderColor: t.divider, backgroundColor: on ? t.text : "transparent" }]}>
        <Text style={[body(500), s.val, { color: on ? t.bg : t.text }]}>{dark ? "Night" : "Day"}</Text>
      </Pressable>
    );
  };
  const grid = [
    [<DetailCard key="c" title="Contact" rows={c.contact} testID="profile-contact" />,
      <DetailCard key="i" title="Company invoice details" rows={c.invoice} testID="profile-invoice"
        actions={[{ label: v.invoiceDownloading ? "Preparing…" : "PDF", onPress: v.downloadInvoicePdf, disabled: v.invoiceDownloading }, ...edit]} />],
    [<DetailCard key="a" title="Business address" rows={c.address} actions={edit} testID="profile-address" />,
      <DetailCard key="b" title="Banking" rows={c.banking} actions={edit} testID="profile-banking" />],
    [<SecurityCard key="s" />, <NotificationsCard key="n" />],
    [<Box key="ap" testID="profile-appearance">
      <Title>Appearance</Title>
      <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>{[true, false].map(pill)}</View>
    </Box>,
    <Box key="r" style={s.refer} testID="profile-referral">
      <View style={{ flex: 1 }}>
        <Title>Your referral code</Title>
        <Text selectable style={[mono, s.code, { color: t.text }]}>{v.referralCode ?? "—"}</Text>
      </View>
      <Btn label="Share TradeApp" onPress={v.handleShare} disabled={!v.referralCode || v.sharing} testID="profile-share" />
    </Box>],
  ];
  return (
    <View style={[{ minWidth: 0, gap: wide ? 16 : 12 }, wide && { flex: 1 }]}>
      {grid.map((row, i) => wide ? (
        <View key={i} style={s.row} onLayout={(e) => onRow?.(i, e.nativeEvent.layout.y)}>
          {row.map((cell, j) => <View key={j} style={s.cell}>{cell}</View>)}
        </View>
      ) : row)}
      <Box style={[s.danger, !wide && s.dangerPhone]} testID="profile-danger">
        <View style={{ flex: wide ? 1 : undefined }}>
          <Text style={[body(600), s.dangerKey]}>Danger zone</Text>
          <Text style={[body(400), s.val, { color: t.muted }]}>Deleting your account is permanent. You&apos;ll be asked for your password and a reason.</Text>
        </View>
        <Btn label="Delete my account" onPress={() => v.setDeleteAccountOpen(true)} style={{ borderColor: t.danger }}
          textStyle={{ color: t.danger }} testID="profile-delete" />
      </Box>
    </View>
  );
}

function Identity({ v, big }: { v: V; big?: boolean }) {
  const t = useTokens();
  const u = v.user!;
  const company = v.dealership?.name || u.dealership?.name;
  return (
    <View style={s.identity}>
      <View style={[s.avatar, { borderColor: t.divider }]}>
        <Text style={[heading(600), { fontSize: 18, color: t.text }]}>{initials(u)}</Text>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[heading(600), { fontSize: big ? 22 : 18, lineHeight: big ? 25 : 20.7, color: t.text }]}>{fullName(u)}</Text>
        <Text style={[body(400), s.sub, { color: t.muted }]}>{[company, roleLine(u).split(" · ")[0]].filter(Boolean).join(" · ")}</Text>
      </View>
    </View>
  );
}

function Desktop({ v }: { v: V }) {
  const t = useTokens();
  const features = useFeatures(); // no Rewards link while the module is off (#440)
  const scroll = useRef<ScrollView>(null);
  const rows = useRef<number[]>([]);
  const [active, setActive] = useState("Contact");
  const go = (label: string, to: number | string) => {
    if (typeof to === "string") return v.router.push(to as never);
    setActive(label);
    scroll.current?.scrollTo({ y: rows.current[to] ?? 0, animated: true });
  };
  return (
    <ScrollView ref={scroll} style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={s.page}>
      <View style={s.side}>
        <Identity v={v} />
        {SECTIONS.filter(([, to]) => features.rewards || to !== "/rewards").map(([label, to]) => (
          <Pressable key={label} onPress={() => go(label, to)} testID={`profile-nav-${label}`}
            style={[s.nav, { backgroundColor: active === label ? t.selected : "transparent" }]}>
            <Text style={[body(400), s.val, { color: t.text }]}>{label}</Text>
          </Pressable>
        ))}
        <Btn label="Sign out" onPress={v.handleLogout} style={{ marginTop: 16 }} testID="profile-sign-out" />
      </View>
      <Cards v={v} wide onRow={(i, y) => { rows.current[i] = y; }} />
    </ScrollView>
  );
}

function Phone({ v }: { v: V }) {
  const t = useTokens();
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <Text style={[heading(600), s.h2, { color: t.text }]}>Profile</Text>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24, gap: 12 }}>
        <Identity v={v} big />
        <Cards v={v} wide={false} />
        <Btn label="Sign out" onPress={v.handleLogout} style={{ minHeight: 44 }} testID="profile-sign-out" />
      </ScrollView>
    </SafeAreaView>
  );
}

/** Remounted per user and acting dealership (review of #228): a switch closes the editor and loads afresh. */
export function ProfileRedesign() {
  const { user } = useAuth();
  const acting = useActingDealership();
  return <Screen key={`${user?.id ?? ""}|${acting ?? ""}`} acting={acting} />;
}

function Screen({ acting }: { acting: string | null }) {
  const v: V = { ...useProfile({ details: false }), ...useDetails(acting) };
  const { width } = useWindowDimensions();
  if (!v.user) return null;
  return (
    <>
      {Platform.OS === "web" && width >= COLUMN.wideFrom ? <Desktop v={v} /> : <Phone v={v} />}
      <ProfileModals view={v} />
    </>
  );
}

const s = StyleSheet.create({
  page: { flexDirection: "row", gap: 32, paddingTop: 32, paddingHorizontal: 40, paddingBottom: 44, alignItems: "flex-start" },
  side: { width: 240, gap: 4 },
  identity: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 16 },
  avatar: { width: 52, height: 52, borderRadius: 26, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  nav: { paddingVertical: 9, paddingHorizontal: 12, borderRadius: 8 },
  row: { flexDirection: "row", gap: 16 },
  cell: { flex: 1, flexBasis: 0, minWidth: 0 },
  pill: { paddingVertical: 8, paddingHorizontal: 18, borderRadius: 999, borderWidth: 1 },
  val: { fontSize: 14, lineHeight: 21.7 },
  sub: { fontSize: 12, lineHeight: 18.6 },
  code: { fontSize: 18, fontWeight: "600", marginTop: 6 },
  refer: { flexDirection: "row", alignItems: "center", gap: 12 },
  danger: { flexDirection: "row", alignItems: "center", gap: 16, borderColor: "#E04A5F" },
  dangerPhone: { flexDirection: "column", alignItems: "stretch", gap: 12 },
  dangerKey: { fontSize: 11, lineHeight: 13.2, letterSpacing: 1.32, textTransform: "uppercase", color: "#E04A5F" },
  h2: { fontSize: 32, lineHeight: 36, letterSpacing: -0.48, paddingTop: 8, paddingHorizontal: 16, paddingBottom: 12 },
});
