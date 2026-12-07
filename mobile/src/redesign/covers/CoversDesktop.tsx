/** Covers received, desktop (#4b): the car, the expiry banner, covers as radio choices, Accept or Decline all. */
import React, { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { ago, expiry, rand } from "../format";
import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { LAYOUT, useTokens } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Tag } from "../ui";
import { coverPlace, expiryBanner, marketLine, titleOf } from "../vehicle/model";
import { call, Radio, Thumb, whatsapp } from "./parts";
import type { CoversScreen } from "./useCoversScreen";

export function CoversDesktop({ x }: { x: CoversScreen }) {
  const t = useTokens();
  const router = useRouter();
  const now = useNow();
  const [confirm, setConfirm] = useState(false);
  const banner = expiryBanner(x.covers, now);
  const n = x.open.length;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={s.page}>
        <Pressable onPress={() => router.navigate("/submit" as never)}><Text style={[s.text13, { color: t.accentLink, textDecorationLine: "underline" }]}>← Get cover</Text></Pressable>
        <View style={[s.car, { borderColor: t.divider }]}>
          <Thumb sub={x.sub} width={120} height={80} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[body(500), s.ref, { color: t.muted }]}>{x.sub?.reference}</Text>
            <Text style={[heading(600), { fontSize: 26, lineHeight: 28.6, color: t.text }]}>{titleOf(x.sub)}</Text>
            <Text style={[s.text13, { color: t.text65 }]}>{marketLine(x.sub)}</Text>
          </View>
          <Btn label="Full vehicle" onPress={() => router.push(`/vehicle/${x.sub?.id}` as never)} />
        </View>
        {x.state === "open" && n > 0 ? (
          <>
            {banner ? (
              <View style={[s.banner, { borderColor: t.warning, backgroundColor: "rgba(226,179,60,0.12)" }]}>
                <View style={{ marginTop: 2 }}><NavIcon name="clock" size={20} color={t.warning} /></View>
                <View style={{ flex: 1 }}>
                  <Text style={[heading(600), { fontSize: 17, color: t.text }]}>{banner.title}</Text>
                  <Text style={[s.text13, { color: t.text70 }]}>{banner.sub}</Text>
                </View>
              </View>
            ) : null}
            <View style={s.headRow}>
              <Text style={[body(600), s.label, { color: t.muted }]}>{`${n} cover${n > 1 ? "s" : ""} from dealers, highest first`}</Text>
              <Text style={[s.text13, { color: t.muted }]}>Covers stay open 14 days</Text>
            </View>
            {x.open.map((c) => {
              const on = c.id === x.pick?.id;
              const exp = expiry(c.expires_at, now);
              return (
                <Pressable key={c.id} onPress={() => x.setPick(c.id)} testID={`cover-${c.id}`}
                  style={[s.row, { borderColor: on ? t.text : t.divider, backgroundColor: on ? t.selected : "transparent" }]}>
                  <Radio on={on} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[heading(600), { fontSize: 20, color: t.text }]}>{c.agent_name}</Text>
                    {/* Inside the prototype's <button>, text keeps the normal line height (buttons don't inherit 1.55). */}
                    <Text style={[body(400), { fontSize: 13, color: t.text65 }]}>
                      {[coverPlace(c), ago(c.updated_at || c.created_at, now)].filter(Boolean).join(" · ")}
                    </Text>
                    <Text style={[exp.warn ? body(700) : body(400), { fontSize: 12, marginTop: 2, color: exp.warn ? t.warning : t.muted }]}>{exp.text}</Text>
                  </View>
                  <Text style={[heading(600), { fontSize: 32, lineHeight: 32, color: t.text, fontVariant: ["tabular-nums"] }]}>{rand(c.price_zar)}</Text>
                </Pressable>
              );
            })}
            {x.canEdit ? (
              <View style={s.actions}>
                {/* Padding-free cells split 2:1 as the prototype's grid does (a padded flex item would not). */}
                <View style={{ flex: 2, flexBasis: 0 }}>
                  <Btn kind="primary" size={18} label={["Accept cover ·", rand(x.pick?.price_zar)]} onPress={() => setConfirm(true)}
                    style={s.big} testID="accept-cover" />
                </View>
                <View style={{ flex: 1, flexBasis: 0 }}>
                  <Btn size={18} label="Decline all" onPress={x.declineAll} disabled={x.saving} style={s.big} testID="decline-all" />
                </View>
              </View>
            ) : null}
            <Text style={[s.text13, { color: t.muted }]}>{"Dealers never see each other's numbers. Accepting confirms the cover with that dealer and closes the others."}</Text>
          </>
        ) : null}
        {x.state === "open" && n === 0 ? (
          <View style={[s.empty, { borderColor: t.divider }]}>
            <Text style={[body(400), { fontSize: 15, lineHeight: 23.25, textAlign: "center", color: t.text65 }]}>{"No covers yet. You'll get a notification the moment one lands."}</Text>
          </View>
        ) : null}
        {x.state === "done" ? (
          <View style={[s.result, { borderColor: t.text, gap: 12 }]}>
            <Tag label="Deal done" />
            <Text style={[heading(600), { fontSize: 32, lineHeight: 32, color: t.text }]}>{x.doneTitle}</Text>
            <Text style={[body(400), { fontSize: 15, lineHeight: 23.25, color: t.text }]}>{x.doneWho}</Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              {x.winner?.agent_phone ? (
                <>
                  <Btn kind="primary" label={["Call", x.winner.agent_phone]} onPress={() => call(x.winner!.agent_phone!)} style={s.mid} />
                  <Btn label="WhatsApp" onPress={() => whatsapp(x.winner!.agent_phone!)} style={s.mid} />
                </>
              ) : null}
              {x.canEdit ? <Btn label="Undo" onPress={x.undo} disabled={x.saving} style={[s.mid, { marginLeft: "auto" }]} testID="undo" /> : null}
            </View>
          </View>
        ) : null}
        {x.state === "nodeal" ? (
          <View style={[s.result, { borderColor: t.divider, flexDirection: "row", alignItems: "center", gap: 12 }]}>
            <View style={{ flex: 1 }}>
              <Text style={[heading(600), { fontSize: 24, color: t.text }]}>{x.declinedAll ? "All covers declined" : "No deal"}</Text>
              <Text style={[body(400), { fontSize: 14, lineHeight: 21.7, color: t.text65 }]}>{x.declinedAll ? "Recorded as no deal." : x.reason}</Text>
            </View>
            {x.canEdit ? <Btn label="Undo" onPress={x.undo} disabled={x.saving} testID="undo" /> : null}
          </View>
        ) : null}
      </ScrollView>
      <Modal visible={confirm} transparent animationType="fade" onRequestClose={() => setConfirm(false)}>
        <Pressable style={s.scrim} onPress={() => setConfirm(false)} />
        <View style={[s.dialog, { backgroundColor: t.bg, borderColor: t.divider }]}>
          <Text style={[heading(600), { fontSize: 24, color: t.text }]}>Accept this cover?</Text>
          <View style={[s.dlgRow, { borderColor: t.divider }]}>
            <View>
              <Text style={[body(600), { fontSize: 15, color: t.text }]}>{x.pick?.agent_name}</Text>
              <Text style={[s.text13, { color: t.text65 }]}>{x.pick?.agent_dealership_name}</Text>
            </View>
            <Text style={[heading(600), { fontSize: 28, color: t.text }]}>{rand(x.pick?.price_zar)}</Text>
          </View>
          <Text style={[s.text13, { color: t.text65 }]}>The dealer is notified straight away and the other covers close. This records the deal as done.</Text>
          <View style={{ flexDirection: "row", gap: 10, justifyContent: "flex-end" }}>
            <Btn label="Cancel" onPress={() => setConfirm(false)} style={{ paddingVertical: 10, paddingHorizontal: 16 }} />
            <Btn kind="primary" label="Confirm cover" disabled={x.saving} testID="confirm-cover"
              onPress={async () => { if (await x.accept()) setConfirm(false); }} style={{ paddingVertical: 10, paddingHorizontal: 18 }} />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  // Left-aligned in the 40px gutter, never a centred column (owner's standing rule); it may stop short of the right.
  page: { width: "100%", maxWidth: 860 + 2 * LAYOUT.gutterDesk, paddingTop: 36, paddingHorizontal: LAYOUT.gutterDesk, paddingBottom: 48, gap: 18 },
  text12: { ...body(400), fontSize: 12, lineHeight: 18.6 },
  text13: { ...body(400), fontSize: 13, lineHeight: 20.15 },
  ref: { fontSize: 11, letterSpacing: 1.32 },
  label: { fontSize: 12, letterSpacing: 1.44, textTransform: "uppercase" },
  car: { flexDirection: "row", alignItems: "center", gap: 18, padding: 18, borderWidth: 1, borderRadius: 8 },
  banner: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 14, paddingHorizontal: 16, borderRadius: 10, borderWidth: 1 },
  headRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  row: { flexDirection: "row", alignItems: "center", gap: 16, paddingVertical: 18, paddingHorizontal: 20, borderRadius: 10, borderWidth: 1 },
  actions: { flexDirection: "row", gap: 12, marginTop: 6 },
  big: { paddingVertical: 15, paddingHorizontal: 15 },
  mid: { paddingVertical: 11, paddingHorizontal: 18 },
  empty: { padding: 28, borderWidth: 1, borderStyle: "dashed", borderRadius: 8 },
  result: { padding: 24, borderWidth: 1, borderRadius: 10 },
  scrim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.6)" },
  dialog: { position: "absolute", top: 180, alignSelf: "center", width: 440, padding: 24, borderRadius: 12, borderWidth: 1, gap: 12,
    shadowColor: "#000", shadowOpacity: 0.22, shadowRadius: 32, shadowOffset: { width: 0, height: 12 } },
  dlgRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", paddingVertical: 12, borderTopWidth: 1, borderBottomWidth: 1 },
});
