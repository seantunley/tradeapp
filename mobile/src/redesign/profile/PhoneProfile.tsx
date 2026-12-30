import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import Building from "lucide-react-native/icons/building-2";
import Landmark from "lucide-react-native/icons/landmark";
import MapPin from "lucide-react-native/icons/map-pin";

import { BillingPanel, HoldBanner } from "../billing/Billing";
import { body, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Page } from "../Page";
import { phone as p, PhoneCard } from "../Phone";
import { C, HOME } from "../tokens";
import { Btn } from "../ui";
import { NotificationsCard, SecurityCard } from "./cards";
import { InspectionAssistantSetting } from "./InspectionAssistantSetting";
import { ReconPreference } from "../recon/preference";
import { ListingRating } from "./ListingRating";
import { BY_SUPPORT, cards, fullName, initials, isManager, NOT_SET, roleLine, type Row } from "./model";
import { SupportNote } from "./SupportNote";
import type { ProfileView } from "./ProfileRedesign";

type Section = {
  title: string; icon: React.ReactNode; summary?: string; id: string;
  children?: React.ReactNode; onAdd?: () => void; last?: boolean;
};

function SectionRow({ title, icon, summary, id, children, onAdd, last }: Section) {
  // Keep a mounted preferences form alive while its last save is pending.
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded === true && !onAdd;
  return (
    <View style={!last && p.edge}>
      <Pressable testID={id} accessibilityRole="button" accessibilityLabel={onAdd ? `Add ${title}` : title}
        accessibilityState={onAdd ? undefined : { expanded: open }}
        onPress={onAdd ?? (() => setExpanded(!open))}
        style={({ pressed }) => [p.row, s.row, pressed && s.pressed]}>
        <View style={s.icon}>{icon}</View>
        <View style={p.grow}>
          <Text style={p.label}>{title}</Text>
          {summary && !open ? <Text numberOfLines={2} style={p.meta}>{summary}</Text> : null}
        </View>
        {onAdd ? <Text style={s.action}>Add</Text> :
          <NavIcon name={open ? "chevUp" : "down"} size={17} color={open ? C.green : HOME.hint} />}
      </Pressable>
      {expanded !== null ? <View style={open ? s.details : s.hidden}>{children}</View> : null}
    </View>
  );
}

function Details({ title, rows, edit }: { title: string; rows: Row[]; edit?: () => void }) {
  return (
    <>
      {rows.map(({ k, v }) => (
        <View key={k} style={p.row}>
          <Text style={[p.meta, { flex: 0.8 }]}>{k}</Text>
          <Text selectable style={[p.small, p.grow, { textAlign: "right", color: v === NOT_SET ? HOME.hint : C.white }]}>{v}</Text>
        </View>
      ))}
      {edit ? <Btn small kind="graphite" icon="edit" label="Edit" accessibilityLabel={`Edit: ${title}`} onPress={edit} /> : null}
    </>
  );
}

export function PhoneProfile({ v, reporting, danger }: { v: ProfileView; reporting: React.ReactNode; danger: React.ReactNode }) {
  const user = v.user!;
  const name = fullName(user);
  const c = cards(user, v.dealership);
  const edit = v.canEdit ? () => v.setInvoiceOpen(true) : undefined;
  const managed = isManager(user) ? edit : undefined; // nothing in these two is staff's to change (#1613)
  const groups = [
    { id: "invoice", title: "Company invoice details", Icon: Building, rows: c.invoice, edit },
    { id: "address", title: "Business address", Icon: MapPin, rows: c.address, edit: managed },
    { id: "banking", title: "Banking", Icon: Landmark, rows: c.banking, edit: managed },
  ];
  return (
    <Page testID="profile-phone" style={p.page}>
      <View style={p.row}>
        <Text accessibilityRole="header" style={[p.title, p.grow]}>Profile</Text>
        <Btn small kind="graphite" label="Sign out" onPress={v.handleLogout} testID="profile-sign-out" />
      </View>
      <HoldBanner account={v.account} />
      <PhoneCard mint>
        <View style={[p.row, s.identity]} testID="profile-contact">
          <View style={s.avatar}>
            {user.profile_pic ? <Image source={{ uri: user.profile_pic }} style={StyleSheet.absoluteFill} />
              : <Text style={s.initials}>{initials(user)}</Text>}
          </View>
          <View style={[p.grow, { gap: 3 }]}>
            <Text accessibilityRole="header" style={p.name}>{name === user.email ? "My account" : name}</Text>
            <Text style={s.role}>{[user.dealer_info?.job_title?.trim(), roleLine(user)].filter(Boolean).join(" · ")}</Text>
          </View>
        </View>
        <View style={p.row}>
          <NavIcon name="mail" color={C.green} size={18} />
          <Text selectable style={[p.small, p.grow, { color: C.white }]}>{user.email}</Text>
        </View>
        {user.dealer_info?.phone?.trim() ? <View style={p.row}>
          <NavIcon name="phone" color={C.green} size={18} />
          <Text selectable style={[p.small, p.grow]}>{user.dealer_info.phone}</Text>
        </View> : null}
        <SupportNote what={BY_SUPPORT.contact} />
      </PhoneCard>
      {reporting}
      <View style={p.row}>
        <Text accessibilityRole="header" style={[p.sub, p.grow]}>Dealership</Text>
        <Btn small icon="download" kind="graphite" iconColor={C.green} label={v.invoiceDownloading ? "Preparing…" : "Details PDF"}
          accessibilityLabel="Download company invoice details as PDF"
          testID="profile-invoice-pdf" onPress={v.downloadInvoicePdf} disabled={v.invoiceDownloading} />
      </View>
      <PhoneCard>
        {v.invoiceLoading ? <Text role="status" style={p.meta}>Loading dealership details…</Text>
          : v.loadFailed ? <View style={p.row}>
            <Text role="alert" style={[p.small, p.grow]}>Couldn’t load dealership details.</Text>
            <Btn small label="Retry" onPress={v.retryDetails} testID="profile-details-retry" />
          </View>
          : groups.map(({ id, title, Icon, rows, edit }) => {
            const empty = rows.every(row => row.v === NOT_SET);
            const summary = id === "banking" ? rows[0].v : rows.find(row => row.v !== NOT_SET)?.v;
            return (
              <SectionRow key={id} id={`profile-${id}`} title={title} icon={<Icon color={C.paper} size={19} />}
                summary={summary === NOT_SET ? undefined : summary} onAdd={empty ? edit : undefined} last={id === "banking"}>
                <Details title={title} rows={rows} edit={edit} />
                {id === "invoice" ? <SupportNote what={BY_SUPPORT.invoice} /> : null}
              </SectionRow>
            );
          })}
      </PhoneCard>
      {v.account ? <BillingPanel account={v.account} invoices={v.invoices} /> : null}
      <Text accessibilityRole="header" style={p.sub}>Account</Text>
      <PhoneCard>
        <SectionRow title="Sign-in security" id="profile-security-toggle" icon={<NavIcon name="lock" color={C.paper} size={19} />}>
          <SecurityCard inline />
        </SectionRow>
        <SectionRow title="Notifications" id="profile-notifications-toggle" icon={<NavIcon name="bell" color={C.paper} size={19} />}>
          <NotificationsCard inline />
        </SectionRow>
        {user.role === "dealer" ? <InspectionAssistantSetting userId={user.id} /> : null}
        {user.role === "dealer" ? <><ReconPreference /><ListingRating /></> : null}
        <View style={[p.row, s.row]} testID="profile-referral">
          <View style={s.icon}><NavIcon name="share" color={C.paper} size={19} /></View>
          <View style={p.grow}>
            <Text style={p.label}>Your referral code</Text>
            <Text selectable style={s.action}>{v.referralCode ?? "—"}</Text>
          </View>
          <Btn small label="Share" accessibilityLabel="Share TradeApp" kind="graphite" onPress={v.handleShare}
            disabled={!v.referralCode || v.sharing} testID="profile-share" />
        </View>
      </PhoneCard>
      {danger}
    </Page>
  );
}

const s = StyleSheet.create({
  identity: { gap: 14, paddingBottom: 14, borderBottomWidth: 1, borderColor: HOME.actions.get.edge },
  avatar: { ...p.icon, width: 60, height: 60, borderRadius: 30, overflow: "hidden", backgroundColor: C.greenTint,
    borderColor: HOME.actions.get.rim, borderWidth: 1 },
  initials: { ...body(700), color: HOME.tiles.get.light, fontSize: 21 },
  role: { ...TYPE.textSm, color: HOME.highlight },
  row: { minHeight: 52, paddingBottom: 9, gap: 12 },
  icon: { ...p.icon, width: 38, height: 38, borderRadius: 11, backgroundColor: HOME.base },
  action: { ...TYPE.textSm, ...body(600), color: HOME.tiles.get.light },
  details: { gap: 10, paddingTop: 4, paddingBottom: 14 },
  pressed: { opacity: 0.65 },
  hidden: { display: "none" },
});
