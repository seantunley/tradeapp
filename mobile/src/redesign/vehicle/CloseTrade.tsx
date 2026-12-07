/**
 * "Close the trade" (desktop #1a): Deal done / No deal → who bought it or what happened → agreed price → Save.
 * The agreed-price field is derived (README §5 step 3; the desktop mockup has no price field).
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { parseRand, rand } from "../format";
import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { Btn, Card, Field, Label, Seg } from "../ui";
import { NO_DEAL_REASONS } from "./model";
import type { Outcome } from "./useOutcome";

export function CloseTrade({ o, committed, validLine, canEdit }: {
  o: Outcome; committed: { title: string; sub: string } | null; validLine: string; canEdit: boolean;
}) {
  const t = useTokens();
  const d = o.draft;
  const saveLabel = d.outcome === "done" ? (o.chosen ? `Save: sold to ${o.chosen.name}` : "Choose who bought it")
    : d.outcome === "nodeal" ? "Save: no deal" : "Choose an outcome";
  return (
    <Card style={s.card}>
      <Label accent>Close the trade</Label>
      {committed ? (
        <>
          <Text style={[heading(600), s.title, { color: t.text }]}>{committed.title}</Text>
          <Text style={[s.text14, { color: t.text70 }]}>{committed.sub}</Text>
          {canEdit ? <Btn label="Change outcome" onPress={o.reopen} disabled={o.saving} testID="change-outcome" /> : null}
        </>
      ) : (
        <>
          <Text style={[s.text13, { color: t.text70 }]}>{validLine}</Text>
          {canEdit ? (
            <>
              <Seg
                testID="outcome-seg"
                value={d.outcome}
                onChange={(k) => o.setDraft({ outcome: k as "done" | "nodeal" })}
                options={[{ key: "done", label: "Deal done" }, { key: "nodeal", label: "No deal" }]}
              />
              {d.outcome === "done" ? (
                <>
                  <Label style={{ marginTop: 4 }}>Who bought it?</Label>
                  {o.stale ? ( // the cover picked closed, was declined or expired: chosen again, never swapped (#443)
                    <Text testID="buyer-stale" style={[s.text13, { color: t.warning }]}>The cover you picked is no longer open or has changed. Choose again.</Text>
                  ) : null}
                  {o.options.map((b) => {
                    const on = b.key === o.chosen?.key;
                    return (
                      <Pressable key={b.key} onPress={() => o.setDraft({ buyer: b.key, final: null })} testID={`buyer-${b.key}`}
                        style={[s.buyer, { borderColor: on ? t.text : t.divider }]}>
                        <View style={[s.dot, { borderColor: t.accent, backgroundColor: on ? t.accent : "transparent" }]} />
                        <Text style={[body(500), s.buyerName, { color: t.text }]} numberOfLines={1}>{b.name}</Text>
                        <Text style={[heading(600), { fontSize: 14, color: t.text }]}>{b.price ? rand(b.price) : "Enter price"}</Text>
                      </Pressable>
                    );
                  })}
                  <Label style={{ marginTop: 4 }}>Agreed price</Label>
                  <Field
                    testID="agreed-price"
                    value={o.final ? rand(o.final) : ""}
                    placeholder="R 0"
                    keyboardType="number-pad"
                    onChangeText={(v) => o.setDraft({ final: parseRand(v) ?? 0 })}
                  />
                </>
              ) : null}
              {d.outcome === "nodeal" ? (
                <>
                  <Label style={{ marginTop: 4 }}>What happened?</Label>
                  <View style={s.reasons}>
                    {NO_DEAL_REASONS.map((r) => {
                      const on = d.reason === r;
                      return (
                        <Pressable key={r} onPress={() => o.setDraft({ reason: r })} testID={`reason-${r}`}
                          style={[s.reason, { borderColor: on ? t.text : t.divider, backgroundColor: on ? t.selected : "transparent" }]}>
                          <Text style={[body(400), { fontSize: 12, color: t.text }]}>{r}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              ) : null}
              <Btn kind="primary" size={16} label={saveLabel} onPress={o.save} disabled={!o.canSave || o.saving}
                style={{ paddingVertical: 11, paddingHorizontal: 11 }} testID="save-outcome" />
            </>
          ) : (
            <Text style={[s.text13, { color: t.muted }]}>A manager at your dealership records the outcome.</Text>
          )}
        </>
      )}
    </Card>
  );
}

const s = StyleSheet.create({
  card: { padding: 18, gap: 12 },
  title: { fontSize: 24, lineHeight: 26.4 },
  text14: { ...body(400), fontSize: 14, lineHeight: 21.7 },
  text13: { ...body(400), fontSize: 13, lineHeight: 20.15 },
  buyer: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 9, paddingHorizontal: 10, borderWidth: 1 },
  dot: { width: 12, height: 12, borderWidth: 1.5 },
  buyerName: { flex: 1, minWidth: 0, fontSize: 13 },
  reasons: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  reason: { borderWidth: 1, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 10 },
});
