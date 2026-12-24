/** Covers received, phone: cover selection, acceptance and recording no deal. */
import React, { useRef } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { carValues } from "@/src/features/vehicle/tuAnswer";
import { SUBMISSION_STATUS } from "../carStatus";
import { rand } from "../format";
import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { Btn, Tag } from "../ui";
import { titleOf } from "../vehicle/model";
import { call, Radio, Thumb } from "./parts";
import type { CoversScreen } from "./useCoversScreen";

export function CoversMobile({ x, deskBack }: { x: CoversScreen; deskBack?: () => void }) {
  const t = useTokens();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const scroll = useRef<ScrollView>(null);
  const scrolled = useRef(false);
  const n = x.open.length;
  const tv = carValues(x.sub); // TransUnion's trade, or the estimate, said as one (#704)
  const trade = tv.trade;
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={[s.head, { borderBottomColor: t.divider }]}>
        <Pressable onPress={deskBack ?? (() => router.back())} accessibilityLabel={deskBack ? "Back to Trading desk" : "Back"} style={[s.back, { borderColor: t.divider }]}>
          <NavIcon name="back" size={18} color={t.text} />
        </Pressable>
        <Text style={[heading(600), { flex: 1, fontSize: 20, color: t.text }]}>Get cover</Text>
      </View>
      <ScrollView ref={scroll} contentContainerStyle={s.body}>
        <Pressable onPress={() => router.push(`/vehicle/${x.sub?.id}` as never)} style={[s.car, { borderColor: t.divider }]}>
          <Thumb sub={x.sub} width={72} height={52} />
          <View style={{ minWidth: 0, flex: 1 }}>
            <Text style={[heading(600), { fontSize: 17, lineHeight: 18.7, color: t.text }]}>{titleOf(x.sub)}</Text>
            <Text style={[s.text12, { color: t.muted }]}>{typeof trade === "number" ? `${rand(trade)} ${tv.estimate ? "estimated trade" : "trade"}` : x.sub?.reference}</Text>
          </View>
        </Pressable>
        {x.focusMissing ? <Text role="status" style={[s.text12, { color: t.warning }]}>The cover from Trading desk is no longer available. You’re viewing the current covers for this valuation.</Text> : null}
        {x.state === "open" && n > 0 ? (
          <>
            <Text style={[body(600), s.label, { color: t.muted }]}>{`${n} cover${n > 1 ? "s" : ""} from dealers, highest first`}</Text>
            {x.open.map((c) => {
              const on = c.id === x.pick?.id;
              return (
                <Pressable key={c.id} onPress={() => x.setPick(c.id)} testID={`cover-${c.id}`}
                  accessibilityState={{ selected: on }}
                  onLayout={c.id === x.focusedCover ? event => {
                    if (scrolled.current) return;
                    scrolled.current = true;
                    const { y } = event.nativeEvent.layout;
                    requestAnimationFrame(() => scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: false }));
                  } : undefined}
                  style={[s.row, { borderColor: on ? t.text : t.divider, backgroundColor: on ? t.selected : "transparent" }]}>
                  <Radio on={on} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[heading(600), { fontSize: 16, color: t.text }]}>{c.agent_name}</Text>
                    <Text numberOfLines={1} style={[body(400), { fontSize: 12, color: t.muted }]}>{c.agent_dealership_name}</Text>
                  </View>
                  <Text style={[heading(600), { fontSize: 22, color: t.text }]}>{rand(c.price_zar)}</Text>
                </Pressable>
              );
            })}
            <Text style={[s.text12, { color: t.muted }]}>{"Dealers never see each other's numbers."}</Text>
          </>
        ) : null}
        {x.state === "open" && n === 0 ? (
          <View style={[s.box, { borderColor: t.divider, borderStyle: "dashed", padding: 20 }]}>
            <Text style={[body(400), { fontSize: 14, lineHeight: 21.7, textAlign: "center", color: t.text }]}>{"No covers yet. We'll notify you."}</Text>
          </View>
        ) : null}
        {x.state === "done" ? (
          <View style={[s.box, { borderColor: t.text, padding: 18, gap: 8 }]}>
            <Tag {...SUBMISSION_STATUS.done} />
            <Text style={[heading(600), { fontSize: 24, lineHeight: 24, color: t.text }]}>{x.doneTitle}</Text>
            <Text style={[body(400), { fontSize: 14, lineHeight: 21.7, color: t.text }]}>{x.doneWho}</Text>
            {x.winner?.agent_phone ? <Btn kind="primary" label={["Call", x.winner.agent_phone]} onPress={() => call(x.winner!.agent_phone!)} style={{ minHeight: 48 }} /> : null}
            {x.canEdit ? <Btn label="Undo" onPress={x.undo} disabled={x.saving} testID="undo" /> : null}
          </View>
        ) : null}
        {x.state === "nodeal" ? (
          <View style={[s.box, { borderColor: t.divider, padding: 18 }]}>
            <Text style={[heading(600), { fontSize: 20, color: t.text }]}>{SUBMISSION_STATUS.nodeal.label}</Text>
            {x.canEdit ? <Btn label="Undo" onPress={x.undo} disabled={x.saving} style={{ marginTop: 8, alignSelf: "flex-start" }} testID="undo" /> : null}
          </View>
        ) : null}
      </ScrollView>
      {x.state === "open" && n > 0 && x.canEdit ? (
        <View style={[s.bar, { borderTopColor: t.divider, paddingBottom: 24 + insets.bottom }]}>
          <Btn kind="primary" size={17} label={x.pick ? ["Accept ·", rand(x.pick.price_zar)] : "Choose a cover"} onPress={() => x.setConfirm(true)}
            disabled={!x.pick || x.saving} style={{ flex: 1, minHeight: 52 }} testID="accept-cover" />
          <Btn label="Record no deal" onPress={x.sheet.noDeal} disabled={x.saving} style={{ width: 110, minHeight: 52 }} testID="record-no-deal" />
        </View>
      ) : null}
      <Modal visible={x.confirm} transparent animationType="slide" onRequestClose={() => x.setConfirm(false)}>
        <Pressable style={s.scrim} onPress={() => x.setConfirm(false)} />
        <View style={[s.sheet, { backgroundColor: t.bg, borderTopColor: t.divider, paddingBottom: 28 + insets.bottom }]}>
          <View style={[s.grab, { backgroundColor: t.divider }]} />
          <Text style={[heading(600), { fontSize: 22, color: t.text }]}>Accept this cover?</Text>
          <View style={s.sheetRow}>
            <View>
              <Text style={[body(600), { fontSize: 15, color: t.text }]}>{x.pick?.agent_name}</Text>
              <Text style={[s.text12, { color: t.text65 }]}>{x.pick?.agent_dealership_name}</Text>
            </View>
            <Text style={[heading(600), { fontSize: 26, color: t.text }]}>{rand(x.pick?.price_zar)}</Text>
          </View>
          <Text style={[body(400), { fontSize: 13, lineHeight: 20.15, color: t.text65 }]}>The dealer is notified and the other covers close.</Text>
          <Btn kind="primary" size={17} label="Confirm cover" disabled={x.saving} testID="confirm-cover"
            onPress={async () => { if (await x.accept()) x.setConfirm(false); }} style={{ minHeight: 52 }} />
          <Btn label="Cancel" onPress={() => x.setConfirm(false)} style={{ minHeight: 44 }} />
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 6, paddingHorizontal: 14, paddingBottom: 10, borderBottomWidth: 1 },
  back: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  body: { padding: 16, gap: 12 },
  text12: { ...body(400), fontSize: 12, lineHeight: 18.6 },
  label: { fontSize: 11, letterSpacing: 1.32, textTransform: "uppercase" },
  car: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderWidth: 1, borderRadius: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1 },
  box: { borderWidth: 1, borderRadius: 10 },
  bar: { flexDirection: "row", gap: 10, paddingTop: 12, paddingHorizontal: 16, borderTopWidth: 1 },
  scrim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.6)" },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: 18, paddingHorizontal: 16, gap: 12, borderTopLeftRadius: 16, borderTopRightRadius: 16, borderTopWidth: 1 },
  grab: { width: 40, height: 4, borderRadius: 2, alignSelf: "center" },
  sheetRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
});
