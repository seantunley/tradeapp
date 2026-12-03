/**
 * Profile 3a (docs/design/README.md), for dealers: on desktop a 240px left column (identity, section links, Sign
 * out) beside a two-column grid of cards; on a phone one column. The cards are Contact, Company invoice details,
 * Business address and Banking (Edit opens today's invoice editor), Sign-in security and Notifications (today's
 * sections), Appearance (Night / Day), the referral code, and the Danger zone (today's delete-account flow).
 */
import React from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Pressable } from "@/src/components/HapticButtons";
import NotificationPreferencesSection from "@/src/components/profile/NotificationPreferencesSection";
import SecuritySection from "@/src/features/profile/SecuritySection";
import { initials } from "@/src/features/shell/navModel";
import { GhostButton, SecondaryButton, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import { NOT_SET, profileCards } from "./profileCards";
import type { ProfileVM } from "./useProfile";

const LINKS: [string, string][] = [["Billing", "/(app)/billing"], ["VIN reports", "/(app)/vin-reports"], ["Rewards", "/(app)/rewards"], ["Support", "/support"], ["Privacy policy", "/privacy"]];

export function TradeProfile({ view }: { view: ProfileVM }) {
  const { user, colors: c, dealership, mode, toggle, setInvoiceOpen, invoiceLoading, downloadInvoicePdf, invoiceDownloading,
    referralCode, handleShare, sharing, handleLogout, setDeleteAccountOpen, router, tabBarHeight } = view;
  const s = useTradeStyles();
  const wide = useWindowDimensions().width >= 1024;
  if (!user) return null;
  const name = [user.dealer_info?.first_name, user.dealer_info?.last_name].filter(Boolean).join(" ") || user.name || user.email;
  const cards = profileCards(user, dealership);
  const cell = [s.card, styles.card, wide && styles.half];

  const identity = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 12 }}>
      <View style={[styles.avatar, { borderColor: c.border }]}><Text style={{ color: c.text, fontSize: 18, fontWeight: "700" }}>{initials(name)}</Text></View>
      <View style={{ flex: 1 }}>
        <Text style={{ color: c.text, fontSize: 18, fontWeight: "700" }} numberOfLines={1}>{name}</Text>
        <Text style={[s.muted, { fontSize: 12 }]} numberOfLines={1}>{[dealership?.name || user.company_info?.company_name, user.dealer_info?.job_title].filter(Boolean).join(" · ")}</Text>
      </View>
    </View>
  );

  const grid = (
    <View style={styles.grid}>
      {cards.map((card) => (
        <View key={card.id} style={cell} testID={`profile-card-${card.id}`}>
          <View style={styles.head}>
            <Text style={[styles.title, { color: c.text }]}>{card.title}</Text>
            {card.editable ? <GhostButton label="Edit" onPress={() => setInvoiceOpen(true)} testID={`profile-edit-${card.id}`} /> : null}
          </View>
          <View style={styles.rows}>
            {card.rows.map((r) => (
              <View key={r.k} style={{ width: "47%" }}>
                <Text style={[s.eyebrow, { fontSize: 10 }]}>{r.k}</Text>
                <Text style={{ fontSize: 14, color: r.v === NOT_SET ? c.textSecondary : c.text }}>{r.v}</Text>
              </View>
            ))}
          </View>
          {card.id === "company" ? <SecondaryButton label="Download details PDF" onPress={downloadInvoicePdf} disabled={invoiceDownloading || invoiceLoading} testID="profile-download-invoice" style={{ marginTop: 12, alignSelf: "flex-start" }} /> : null}
        </View>
      ))}
      {/* These two sections draw their own card. */}
      <View style={wide ? styles.half : { width: "100%" }}><SecuritySection colors={c} /></View>
      <View style={wide ? styles.half : { width: "100%" }}><NotificationPreferencesSection colors={c} /></View>
      <View style={cell}>
        <Text style={[styles.title, { color: c.text }]}>Appearance</Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
          {(["dark", "light"] as const).map((m) => {
            const on = mode === m;
            return (
              <Pressable key={m} onPress={() => { if (!on) toggle(); }} accessibilityRole="radio" accessibilityState={{ selected: on }} testID={`profile-theme-${m}`}
                style={[styles.pill, { borderColor: c.border, backgroundColor: on ? c.text : "transparent" }]}>
                <Text style={{ color: on ? c.bg : c.text }}>{m === "dark" ? "Night" : "Day"}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {referralCode ? (
        <View style={[cell, { flexDirection: "row", alignItems: "center", gap: 12 }]}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: c.text }]}>Your referral code</Text>
            <Text style={{ color: c.text, fontSize: 18, fontWeight: "700", fontFamily: "monospace", marginTop: 6 }}>{referralCode}</Text>
          </View>
          <SecondaryButton label="Share TradeApp" onPress={handleShare} disabled={sharing} testID="profile-share" />
        </View>
      ) : null}
      <View style={[s.card, styles.card, { width: "100%", flexDirection: "row", alignItems: "center", gap: 16, borderColor: c.tradeDanger }]}>
        <View style={{ flex: 1 }}>
          <Text style={[s.eyebrow, { color: c.tradeDanger }]}>Danger zone</Text>
          <Text style={s.muted}>{"Deleting your account is permanent. You'll be asked for your password and a reason."}</Text>
        </View>
        <Pressable onPress={() => setDeleteAccountOpen(true)} accessibilityRole="button" testID="profile-delete"
          style={[styles.danger, { borderColor: c.tradeDanger }]}>
          <Text style={{ color: c.tradeDanger, fontWeight: "700" }}>Delete my account</Text>
        </Pressable>
      </View>
    </View>
  );

  if (!wide) {
    return (
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: tabBarHeight + 24, gap: 12 }} testID="trade-profile-phone">
        {identity}
        {grid}
        <SecondaryButton label="Sign out" onPress={handleLogout} testID="profile-signout" />
      </ScrollView>
    );
  }
  return (
    <View style={{ flex: 1, flexDirection: "row", gap: 32, paddingHorizontal: 40, paddingTop: 32 }} testID="trade-profile-desktop">
      <View style={{ width: 240, gap: 4 }}>
        {identity}
        {LINKS.map(([label, to]) => (
          <Pressable key={to} onPress={() => router.push(to as never)} style={styles.navItem}><Text style={{ color: c.text, fontSize: 14 }}>{label}</Text></Pressable>
        ))}
        <SecondaryButton label="Sign out" onPress={handleLogout} testID="profile-signout" style={{ marginTop: 16 }} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 44 }}>{grid}</ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  card: { padding: 20, borderRadius: 14, width: "100%" },
  half: { width: "48.5%" },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 10 },
  rows: { flexDirection: "row", flexWrap: "wrap", rowGap: 10, columnGap: 14 },
  title: { fontSize: 19, fontWeight: "700" },
  avatar: { width: 52, height: 52, borderRadius: 26, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  pill: { minHeight: 38, paddingHorizontal: 18, justifyContent: "center", borderRadius: 999, borderWidth: 1 },
  danger: { minHeight: 44, paddingHorizontal: 16, justifyContent: "center", borderRadius: 10, borderWidth: 1 },
  navItem: { paddingVertical: 9, paddingHorizontal: 12, borderRadius: 8 },
});
