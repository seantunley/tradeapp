/**
 * Profile (app.js vProfile, desktop.css `.prof`): on the desktop the person and a section list on the left (each jumps
 * to its section; the rest open their page) beside the sections two across; on the phone the sections one under the
 * other. Editing, deleting the account and sharing the referral code reuse today's Profile (useProfile,
 * ProfileModals). The redesign is dark only (owner's decision): there is no Day/Night control here; the classic
 * Profile keeps its theme setting.
 */
import React, { useRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { useProfile, type ProfileVM } from "@/src/features/profile/useProfile";
import { ProfileModals } from "@/src/features/profile/ProfileModals";
import { useFeatures } from "@/src/utils/features";
import { body, heading, TYPE } from "../fonts";
import { Page } from "../Page";
import { C, LAYOUT, useDesk, useDeskGutter } from "../tokens";
import { Btn, Panel } from "../ui";
import { DetailCard, NotificationsCard, SecurityCard } from "./cards";
import { cards, fullName, initials } from "./model";
import { useDetails } from "./useDetails";

/** The left list: a number jumps to that section; a path opens its page. */
export const SECTIONS: [string, number | string][] = [
  ["Contact", 0], ["Company invoice details", 1], ["Banking", 3], ["Security", 4], ["Notifications", 5], ["Your referral code", 6],
  ["Recon suppliers", "/suppliers"], ["VIN reports", "/vin-reports"], ["Rewards", "/rewards"], ["Support", "/support"], ["Privacy policy", "/privacy"],
];

type V = ProfileVM & ReturnType<typeof useDetails>;

/** The sections in the prototype's order; the last (Danger zone) spans both columns on the desktop. */
function sections(v: V) {
  const c = cards(v.user!, v.dealership);
  // Only after a fresh load for this dealership, and never in a group's "all" view (useDetails).
  const edit = v.canEdit ? [{ label: "Edit", onPress: () => v.setInvoiceOpen(true) }] : [];
  return [
    <DetailCard key="c" title="Contact" rows={c.contact} testID="profile-contact" />,
    <DetailCard key="i" title="Company invoice details" rows={c.invoice} testID="profile-invoice"
      actions={[{ label: v.invoiceDownloading ? "Preparing…" : "PDF", onPress: v.downloadInvoicePdf, disabled: v.invoiceDownloading }, ...edit]} />,
    <DetailCard key="a" title="Business address" rows={c.address} actions={edit} testID="profile-address" />,
    <DetailCard key="b" title="Banking" rows={c.banking} actions={edit} testID="profile-banking" />,
    <SecurityCard key="s" />,
    <NotificationsCard key="n" />,
    <Panel key="r" testID="profile-referral" style={{ flexGrow: 1 }}>
      <View style={s.refer}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text accessibilityRole="header" style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>Your referral code</Text>
          <Text style={[TYPE.textSm, { color: C.sand }]}>
            {"Share "}<Text selectable style={[body(700), { color: C.white, letterSpacing: 0.6 }]}>{v.referralCode ?? "—"}</Text>{" with dealers you know."}
          </Text>
        </View>
        <Btn small label="Share TradeApp" onPress={v.handleShare} disabled={!v.referralCode || v.sharing} testID="profile-share" />
      </View>
    </Panel>,
  ];
}

function Danger({ v }: { v: V }) {
  return (
    <Panel testID="profile-danger">
      <Text accessibilityRole="header" style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.red }]}>Danger zone</Text>
      <Text style={[TYPE.textMd, { color: C.sand }]}>Deleting your account is permanent. You&apos;ll be asked for your password and a reason.</Text>
      <Btn kind="danger" small label="Delete my account" onPress={() => v.setDeleteAccountOpen(true)} style={{ alignSelf: "flex-start", marginBottom: 8 }} testID="profile-delete" />
    </Panel>
  );
}

function Desktop({ v }: { v: V }) {
  const features = useFeatures(); // no Rewards link while the module is off (#440)
  const dg = useDeskGutter(); // the 1600 column (tokens gutterFor)
  const scroll = useRef<ScrollView>(null);
  const at = useRef<number[]>([]);
  const u = v.user!;
  const list = sections(v);
  const go = (to: number | string) => (typeof to === "string" ? v.router.push(to as never)
    : scroll.current?.scrollTo({ y: at.current[Math.floor(to / 2)] ?? 0, animated: true })); // sections sit two to a row
  const rows: React.ReactNode[][] = [];
  for (let i = 0; i < list.length; i += 2) rows.push(list.slice(i, i + 2));
  return (
    <View style={[s.prof, { paddingHorizontal: dg }]}>
      <View style={s.nav} role="navigation" accessibilityLabel="Profile sections">
        <View style={s.who}>
          <View style={s.avatar}><Text style={[body(600), { fontSize: 18, color: C.white }]}>{initials(u)}</Text></View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{fullName(u)}</Text>
            <Text style={[TYPE.textSm, { color: C.sand }]}>{v.dealership?.name || u.dealership?.name || ""}</Text>
          </View>
        </View>
        {SECTIONS.filter(([, to]) => features.rewards || to !== "/rewards").map(([label, to]) => (
          <Pressable key={label} onPress={() => go(to)} testID={`profile-nav-${label}`} accessibilityRole="link"
            style={({ hovered }: any) => [s.navLink, hovered && { backgroundColor: C.ink }]}>
            {({ hovered }: any) => <Text style={[TYPE.textSm, { color: hovered ? C.white : C.sand }]}>{label}</Text>}
          </Pressable>
        ))}
        <Btn block label="Sign out" onPress={v.handleLogout} style={{ marginTop: 12 }} testID="profile-sign-out" />
      </View>
      <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 48 }}>
        <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white, marginBottom: 18 }]}>{fullName(u)}</Text>
        {rows.map((row, r) => (
          <View key={r} style={s.row} onLayout={(e) => { at.current[r] = e.nativeEvent.layout.y; }}>
            {row.map((cell, j) => <View key={j} style={s.cell}>{cell}</View>)}
            {row.length < 2 ? <View style={s.cell} /> : null}
          </View>
        ))}
        <Danger v={v} />
      </ScrollView>
    </View>
  );
}

function Phone({ v }: { v: V }) {
  return (
    <Page testID="profile-phone">
      <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{fullName(v.user!)}</Text>
      {sections(v)}
      <Danger v={v} />
      <Btn block label="Sign out" onPress={v.handleLogout} testID="profile-sign-out" />
    </Page>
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
  const desk = useDesk();
  if (!v.user) return null;
  return (
    <>
      {desk ? <Desktop v={v} /> : <Phone v={v} />}
      <ProfileModals view={v} />
    </>
  );
}

const s = StyleSheet.create({
  prof: { flex: 1, minHeight: 0, flexDirection: "row", gap: 40, paddingTop: LAYOUT.pageTop, paddingHorizontal: LAYOUT.gutterDesk, backgroundColor: C.void },
  nav: { width: 220, gap: 2 },
  who: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 14 },
  avatar: { width: 56, height: 56, borderRadius: 28, borderWidth: 1.5, borderColor: C.mist, alignItems: "center", justifyContent: "center" },
  navLink: { paddingVertical: 8, paddingHorizontal: 10, borderRadius: 8 },
  row: { flexDirection: "row", gap: 40 },
  cell: { flex: 1, flexBasis: 0, minWidth: 0 },
  refer: { flexDirection: "row", alignItems: "center", gap: 12, paddingBottom: 8 },
});
