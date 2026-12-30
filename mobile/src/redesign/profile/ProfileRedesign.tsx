import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { useProfile, type ProfileVM } from "@/src/features/profile/useProfile";
import { ProfileModals } from "@/src/features/profile/ProfileModals";
import { body, heading, TYPE } from "../fonts";
import { Page, PageHead } from "../Page";
import { C, useDesk } from "../tokens";
import { Btn, Callout, Panel, TabsBar } from "../ui";
import { BillingPanel, HoldBanner } from "../billing/Billing";
import { outstandingStamp, type Account } from "../billing/model";
import { useBillingAccount, useInvoices, type Invoices } from "../billing/useBilling";
import { DetailCard, NotificationsCard, SecurityCard } from "./cards";
import { BY_SUPPORT, cards, fullName, isManager } from "./model";
import { SupportNote } from "./SupportNote";
import { useDetails } from "./useDetails";
import { PhoneProfile } from "./PhoneProfile";
import { ReconPreference } from "../recon/preference";
import { ListingRating } from "./ListingRating";

/** `account`: null for anyone who isn't a manager, and while billing is off (#887). */
export type ProfileView = ProfileVM & ReturnType<typeof useDetails> & { account: Account | null; invoices: Invoices };

/** The sections in the prototype's order; the last (Danger zone) spans both columns on the desktop. */
function sections(v: ProfileView) {
  const c = cards(v.user!, v.dealership);
  // Only after a fresh load for this dealership, and never in a group's "all" view (useDetails).
  const edit = v.canEdit ? [{ label: "Edit", onPress: () => v.setInvoiceOpen(true) }] : [];
  const managed = isManager(v.user) ? edit : []; // nothing on these cards is staff's to change (#1613)
  return [
    <DetailCard key="c" title="Contact" rows={c.contact} note={<SupportNote what={BY_SUPPORT.contact} />} testID="profile-contact" />,
    <DetailCard key="i" title="Company invoice details" rows={c.invoice} note={<SupportNote what={BY_SUPPORT.invoice} />} testID="profile-invoice"
      actions={[{ label: v.invoiceDownloading ? "Preparing…" : "PDF", onPress: v.downloadInvoicePdf, disabled: v.invoiceDownloading }, ...edit]} />,
    <DetailCard key="a" title="Business address" rows={c.address} actions={managed} testID="profile-address" />,
    <DetailCard key="b" title="Banking" rows={c.banking} actions={managed} testID="profile-banking" />,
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

function Danger({ v }: { v: ProfileView }) {
  return (
    <Panel testID="profile-danger">
      <Text accessibilityRole="header" style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.red }]}>Danger zone</Text>
      <Text style={[TYPE.textMd, { color: C.sand }]}>Deleting your account is permanent. You&apos;ll be asked for your password and a reason.</Text>
      <Btn kind="danger" small label="Delete my account" onPress={() => v.setDeleteAccountOpen(true)} style={{ alignSelf: "flex-start", marginBottom: 8 }} testID="profile-delete" />
    </Panel>
  );
}

const PROFILE_TABS = [
  { key: "personal", label: "Personal details" },
  { key: "dealership", label: "Dealership" },
  { key: "preferences", label: "Preferences" },
  { key: "security", label: "Security" },
];

function Desktop({ v, embedded, reporting }: { v: ProfileView; embedded: boolean; reporting: React.ReactNode }) {
  const [tab, setTab] = useState("personal");
  const [contact, invoice, address, banking, security, notifications, referral] = sections(v);
  const identity = [fullName(v.user!), v.dealership?.name || v.user?.dealership?.name].filter(Boolean).join(" · ");
  const tabs = v.account ? [...PROFILE_TABS, { key: "billing", label: "Billing" }] : PROFILE_TABS;
  const contents = (
    <>
      {embedded ? <Text style={[TYPE.textMd, { color: C.sand }]}>{identity}</Text> : (
        <PageHead title="Profile" sub={identity}
        right={<Btn small label="Sign out" onPress={v.handleLogout} testID="profile-sign-out" />} />
      )}
      {reporting}
      {tab === "billing" ? null : <HoldBanner account={v.account} />}
      <TabsBar tabs={tabs} value={tab} onChange={setTab} label="Profile sections" testID="profile-sections" />
      {tab === "billing" && v.account ? <BillingPanel account={v.account} invoices={v.invoices} /> : null}
      {tab === "personal" ? <View style={s.grid}><View style={s.cell}>{contact}</View><View style={s.cell}>{referral}</View></View> : null}
      {tab === "dealership" && v.invoiceLoading ? (
        <Text role="status" style={[TYPE.textMd, { color: C.sand }]}>Loading dealership details…</Text>
      ) : tab === "dealership" && v.loadFailed ? (
        <Callout lead="Couldn’t load dealership details" style={{ alignSelf: "flex-start" }}>
          <Btn small label="Retry" onPress={v.retryDetails} style={{ marginTop: 8, alignSelf: "flex-start" }} testID="profile-details-retry" />
        </Callout>
      ) : tab === "dealership" ? (
        <View style={s.grid}>
          {[invoice, address, banking].map((section, index) => <View key={index} style={s.cell}>{section}</View>)}
        </View>
      ) : null}
      {tab === "preferences" ? <View style={s.single}>
        {v.user?.role === "dealer" ? <><ReconPreference /><ListingRating /></> : null}
        {notifications}
      </View> : null}
      {tab === "security" ? <View style={s.single}>{security}<Danger v={v} /></View> : null}
    </>
  );
  return embedded ? <View style={s.modal} testID="profile-desktop">{contents}</View> : <Page testID="profile-desktop">{contents}</Page>;
}

/** Remounted per user and acting dealership (review of #228): a switch closes the editor and loads afresh. */
/** `onLeave`: closes the dialog it is embedded in, before another page opens. */
export function ProfileRedesign({ embedded = false, onLeave }: { embedded?: boolean; onLeave?: () => void } = {}) {
  const { user } = useAuth();
  const acting = useActingDealership();
  return <Screen key={`${user?.id ?? ""}|${acting ?? ""}`} acting={acting} embedded={embedded} onLeave={onLeave} />;
}

function Screen({ acting, embedded, onLeave }: { acting: string | null; embedded: boolean; onLeave?: () => void }) {
  const { user } = useAuth();
  const account = useBillingAccount().data;
  const invoices = useInvoices(outstandingStamp(account));
  const v: ProfileView = { ...useProfile({ details: false }), ...useDetails(acting, isManager(user)), account, invoices };
  const desk = useDesk();
  const router = useRouter();
  if (!v.user) return null;
  const allowed = v.user.role === "dealer" && v.user.capabilities?.dealer_directory_read;
  const reporting = allowed && <Btn small label="Regional reporting" style={{ alignSelf: "flex-start" }}
    onPress={() => { onLeave?.(); router.push("/regional" as never); }} testID="profile-reporting" />;
  return (
    <>
      {desk || embedded ? <Desktop v={v} embedded={embedded} reporting={reporting} /> : (
        <PhoneProfile v={v} reporting={reporting} danger={<Danger v={v} />} />
      )}
      <ProfileModals view={v} />
    </>
  );
}

const s = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", gap: 14 },
  modal: { gap: 12 },
  cell: { flexGrow: 1, flexBasis: 300, minWidth: 0 },
  single: { maxWidth: 820, gap: 14 },
  refer: { flexDirection: "row", alignItems: "center", gap: 12, paddingBottom: 8 },
});
