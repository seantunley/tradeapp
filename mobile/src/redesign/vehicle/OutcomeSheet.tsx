/** Phone "Record outcome" sheet (#1d): How did it end? → Who bought it? → Agreed price, or → What happened?. */
import React, { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { parseRand, rand } from "../format";
import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { Btn, Field } from "../ui";
import { NO_DEAL_REASONS } from "./model";
import type { Outcome } from "./useOutcome";

type Step = "outcome" | "buyer" | "price" | "reason";
const TITLE: Record<Step, string> = { outcome: "How did it end?", buyer: "Who bought it?", price: "Agreed price", reason: "What happened?" };
const COUNT: Record<Step, string> = { outcome: "1 of 3", buyer: "2 of 3", price: "3 of 3", reason: "2 of 2" };

export function OutcomeSheet({ o, visible, onClose }: { o: Outcome; visible: boolean; onClose: () => void }) {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>("outcome");
  const close = () => { setStep("outcome"); onClose(); };
  const save = async () => { if (await o.save()) close(); };
  const choice = (title: string, line: string, onPress: () => void, id: string) => (
    <Pressable onPress={onPress} testID={id} style={[s.choice, { borderColor: t.divider }]}>
      <Text style={[heading(600), { fontSize: 20, color: t.text }]}>{title}</Text>
      <Text style={[s.text13, { color: t.text65 }]}>{line}</Text>
    </Pressable>
  );
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <Pressable style={s.scrim} onPress={close} />
      <View style={[s.sheet, { backgroundColor: t.bg, borderTopColor: t.divider, paddingBottom: 26 + insets.bottom }]}>
        <View style={[s.grab, { backgroundColor: t.divider }]} />
        <View style={s.head}>
          {step !== "outcome" ? <Btn kind="ghost" label="Back" onPress={() => setStep(step === "price" ? "buyer" : "outcome")} /> : null}
          <Text style={[heading(600), { flex: 1, fontSize: 22, color: t.text }]}>{TITLE[step]}</Text>
          <Text style={[s.text12, { color: t.muted }]}>{COUNT[step]}</Text>
        </View>
        {step === "outcome" ? (
          <>
            {choice("Deal done", "Sold to a dealer. Tell us which one.", () => { o.setDraft({ outcome: "done" }); setStep("buyer"); }, "sheet-done")}
            {choice("No deal", "It didn't trade.", () => { o.setDraft({ outcome: "nodeal" }); setStep("reason"); }, "sheet-nodeal")}
          </>
        ) : null}
        {(step === "buyer" || step === "price") && o.stale ? ( // the cover picked closed, changed or expired (#443)
          <Text testID="sheet-buyer-stale" style={[s.text13, { color: t.warning }]}>
            The cover you picked is no longer open or has changed. Choose again.
          </Text>
        ) : null}
        {step === "buyer"
          ? o.options.map((b) => (
            <Pressable key={b.key} testID={`sheet-buyer-${b.key}`} onPress={() => { o.setDraft({ buyer: b.key, final: null }); setStep("price"); }}
              style={[s.buyer, { borderColor: b.key === o.chosen?.key ? t.text : t.divider }]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[heading(600), { fontSize: 15, color: t.text }]}>{b.name}</Text>
                <Text numberOfLines={1} style={[s.text12, { color: t.muted }]}>{b.sub}</Text>
              </View>
              <Text style={[heading(600), { fontSize: 16, color: t.text }]}>{b.price ? rand(b.price) : "Enter price"}</Text>
            </Pressable>
          ))
          : null}
        {step === "price" ? (
          <>
            <Text style={[s.text13, { color: t.text70 }]}>
              Sold to <Text style={body(700)}>{o.chosen?.name}</Text>. Confirm the price you agreed.
            </Text>
            <Field testID="sheet-price" value={o.final ? rand(o.final) : ""} placeholder="R 0" keyboardType="number-pad"
              onChangeText={(v) => o.setDraft({ final: parseRand(v) ?? 0 })} style={[heading(600), { fontSize: 30, minHeight: 58 }]} />
            <Btn kind="primary" size={17} label="Save: deal done" onPress={save} disabled={!o.canSave || o.saving} style={s.save} testID="sheet-save" />
          </>
        ) : null}
        {step === "reason" ? (
          <>
            <View style={{ gap: 6 }}>
              {NO_DEAL_REASONS.map((r) => {
                const on = o.draft.reason === r;
                return (
                  <Pressable key={r} onPress={() => o.setDraft({ reason: r })} testID={`sheet-reason-${r}`}
                    style={[s.reason, { borderColor: on ? t.text : t.divider, backgroundColor: on ? t.selected : "transparent" }]}>
                    <Text style={[body(500), { fontSize: 14, color: t.text }]}>{r}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Btn kind="primary" size={17} label="Save: no deal" onPress={save} disabled={!o.canSave || o.saving} style={s.save} testID="sheet-save" />
          </>
        ) : null}
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  scrim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.5)" },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0, borderTopWidth: 1, paddingTop: 14, paddingHorizontal: 16, gap: 12,
    shadowColor: "#000", shadowOpacity: 0.22, shadowRadius: 32, shadowOffset: { width: 0, height: 12 } },
  grab: { width: 40, height: 3, alignSelf: "center" },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  text12: { ...body(400), fontSize: 12, lineHeight: 18.6 },
  text13: { ...body(400), fontSize: 13, lineHeight: 20.15 },
  choice: { borderWidth: 1, borderRadius: 12, padding: 16, gap: 2 },
  buyer: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1 },
  reason: { minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderWidth: 1 },
  save: { paddingVertical: 14 },
});
