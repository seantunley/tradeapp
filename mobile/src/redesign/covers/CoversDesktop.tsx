/** Covers received, desktop (#4b): the car, the live-feed banner (#454), covers as radio choices, Accept or Record no deal. */
import React, { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { SUBMISSION_STATUS } from "../carStatus";
import { ago, rand, signed } from "../format";
import { body, heading } from "../fonts";
import { carValues } from "@/src/features/vehicle/tuAnswer";
import { Page, PageControls, PageHead } from "../Page";
import { DTable, sortDate, type Col } from "../Table";
import { LAYOUT, useTokens } from "../tokens";
import { useNow } from "../useNow";
import { Back, Btn, Panel, Tag } from "../ui";
import { coverPlace, feedBanner, titleOf, type Cover } from "../vehicle/model";
import { call, Radio, whatsapp } from "./parts";
import type { CoversScreen } from "./useCoversScreen";

export function CoversDesktop({ x, deskBack }: { x: CoversScreen; deskBack?: () => void }) {
  const t = useTokens();
  const router = useRouter();
  const now = useNow();
  const [confirm, setConfirm] = useState(false);
  const banner = feedBanner(x.sub?.feed_until, now);
  const n = x.open.length;
  const values = carValues(x.sub);
  const low = x.open.at(-1)?.price_zar;
  const high = x.open[0]?.price_zar;
  const columns: Col<Cover>[] = [
    { key: "dealer", label: "Dealer", flex: 1.5, sortValue: c => c.agent_dealership_name || c.agent_name, render: c => (
      <View style={s.dealer}>
        {x.canEdit ? <Radio on={c.id === x.pick?.id} /> : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[s.text13, { color: t.text }]}>{c.agent_dealership_name || c.agent_name || "Dealer"}</Text>
          <Text style={[s.text13, { color: t.muted }]}>{coverPlace(c)}</Text>
        </View>
      </View>
    ) },
    { key: "amount", label: "Cover amount", align: "right", sortValue: c => c.price_zar, render: c => rand(c.price_zar) },
    { key: "difference", label: values.estimate ? "vs estimated trade" : "vs trade", align: "right", sortValue: c => values.trade == null ? null : c.price_zar - values.trade, render: c => {
      if (values.trade == null) return "—";
      const delta = c.price_zar - values.trade;
      return <Text style={[s.text13, { color: delta >= 0 ? t.green : t.amber }]}>{signed(delta)}</Text>;
    } },
    { key: "updated", label: "Updated", sortValue: c => sortDate(c.updated_at || c.created_at), render: c => ago(c.updated_at || c.created_at, now) || "—" },
  ];
  return (
    <Page fit style={s.page}>
      <PageControls gap={18}>
        <Back label={deskBack ? "Back to Trading desk" : "Get cover"} onPress={deskBack ?? (() => router.navigate("/get-cover"))} />
        <PageHead title="Covers received" sub={[titleOf(x.sub), x.sub?.reference].filter(Boolean).join(" · ")}
          right={<Btn small label="Full vehicle" onPress={() => router.push(`/vehicle/${x.sub?.id}` as never)} />} />
        {x.focusMissing ? <Text role="status" style={[s.text13, { color: t.warning }]}>The cover from Trading desk is no longer available. You’re viewing the current covers for this valuation.</Text> : null}
        {x.state === "open" && n > 0 ? (
          <>
            <Panel title={`${n} cover${n === 1 ? "" : "s"} received`} right={x.canEdit ? (
              <View style={s.actions}>
                <Btn small kind="primary" label={`Accept cover · ${rand(x.pick?.price_zar)}`} onPress={() => setConfirm(true)}
                  disabled={x.saving} testID="accept-cover" />
                <Btn small label="Record no deal" onPress={x.sheet.noDeal} disabled={x.saving} testID="record-no-deal" />
              </View>
            ) : null}>
              <Text style={[heading(700), { fontSize: 29, lineHeight: 34, color: t.text }]}>
                {low === high ? rand(high) : `${rand(low)} – ${rand(high)}`}
              </Text>
              <Text style={[s.text13, { color: t.muted }]}>
                {`${values.estimate ? "Estimated trade" : "Trade"} ${rand(values.trade)} · Retail ${rand(values.retail)}`}
              </Text>
              {banner ? <Text style={[s.text13, { color: t.warning }]}>{banner.title} · {banner.sub}</Text> : null}
            </Panel>
          </>
        ) : null}
        {x.state === "open" && n === 0 ? (
          <View style={[s.empty, { borderColor: t.divider }]}>
            <Text style={[body(400), { fontSize: 15, lineHeight: 23.25, textAlign: "center", color: t.text65 }]}>{"No covers yet. You'll get a notification the moment one lands."}</Text>
          </View>
        ) : null}
        {x.state === "done" ? (
          <View style={[s.result, { borderColor: t.text, gap: 12 }]}>
            <Tag {...SUBMISSION_STATUS.done} />
            <Text style={[heading(600), { fontSize: 32, lineHeight: 32, color: t.text }]}>{x.doneTitle}</Text>
            <Text style={[body(400), { fontSize: 15, lineHeight: 23.25, color: t.text }]}>{x.doneWho}</Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              {x.winner?.agent_phone ? (
                <>
                  <Btn kind="primary" label={`Call ${x.winner.agent_phone}`} onPress={() => call(x.winner!.agent_phone!)} style={s.mid} />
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
              <Text style={[heading(600), { fontSize: 24, color: t.text }]}>{SUBMISSION_STATUS.nodeal.label}</Text>
              <Text style={[body(400), { fontSize: 14, lineHeight: 21.7, color: t.text65 }]}>{x.reason}</Text>
            </View>
            {x.canEdit ? <Btn label="Undo" onPress={x.undo} disabled={x.saving} testID="undo" /> : null}
          </View>
        ) : null}
      </PageControls>
      {x.state === "open" && n > 0 ? (
        <DTable label="Cover comparison" defaultSort={{ key: "amount", dir: -1 }} columns={columns} rows={x.open} rowKey={c => c.id}
          initialFocusId={x.focusedCover ?? undefined} onOpen={x.canEdit ? c => x.setPick(c.id) : undefined} testID="covers-received-table" />
      ) : null}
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
    </Page>
  );
}

const s = StyleSheet.create({
  dealer: { flexDirection: "row", alignItems: "center", gap: 8, width: "100%" },
  // Left-aligned in the 40px gutter, never a centred column (owner's standing rule); it may stop short of the right.
  page: { width: "100%", maxWidth: 860 + 2 * LAYOUT.gutterDesk, paddingTop: 24, paddingHorizontal: LAYOUT.gutterDesk, gap: 18 },
  text12: { ...body(400), fontSize: 12, lineHeight: 18.6 },
  text13: { ...body(400), fontSize: 13, lineHeight: 20.15 },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 },
  mid: { paddingVertical: 11, paddingHorizontal: 18 },
  empty: { padding: 28, borderWidth: 1, borderStyle: "dashed", borderRadius: 8 },
  result: { padding: 24, borderWidth: 1, borderRadius: 10 },
  scrim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.6)" },
  dialog: { position: "absolute", top: 180, alignSelf: "center", width: 440, padding: 24, borderRadius: 12, borderWidth: 1, gap: 12,
    shadowColor: "#000", shadowOpacity: 0.22, shadowRadius: 32, shadowOffset: { width: 0, height: 12 } },
  dlgRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", paddingVertical: 12, borderTopWidth: 1, borderBottomWidth: 1 },
});
