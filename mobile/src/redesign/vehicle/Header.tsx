/** Vehicle detail header (desktop #1a): stage tag, reference, title, meta, and the 4-step status track. */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { Tag } from "../ui";

export function Header({ stage, reference, title, meta, track }: {
  stage: string; reference: string; title: string; meta: string;
  track: { label: string; sub: string; on: boolean }[];
}) {
  const t = useTokens();
  return (
    <View style={s.row}>
      <View style={{ minWidth: 0, flexShrink: 1 }}>
        <View style={s.tags}>
          <Tag label={stage} />
          <Text style={[s.ref, { color: t.muted }]}>{reference}</Text>
        </View>
        <Text style={[s.title, { color: t.text }]}>{title}</Text>
        <Text style={[s.meta, { color: t.text65 }]}>{meta}</Text>
      </View>
      <View style={s.track}>
        {track.map((st) => (
          <View key={st.label} style={s.step}>
            <View style={s.stepLine}>
              <View style={[s.dot, { borderColor: t.accent, backgroundColor: st.on ? t.accent : "transparent" }]} />
              <View style={[s.line, { backgroundColor: t.divider }]} />
            </View>
            <Text style={[heading(600), { fontSize: 14, color: t.text }]}>{st.label}</Text>
            <Text style={[s.stepSub, { color: t.muted }]}>{st.sub}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 24, paddingTop: 24, paddingHorizontal: 28 },
  tags: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 8 },
  ref: { ...body(500), fontSize: 11, letterSpacing: 1.32 },
  title: { ...heading(600), fontSize: 32, lineHeight: 35.84, letterSpacing: -0.48 },
  meta: { ...body(400), fontSize: 14, lineHeight: 21.7, marginTop: 4 },
  track: { flexDirection: "row" },
  step: { width: 118, gap: 6 },
  stepLine: { flexDirection: "row", alignItems: "center" },
  dot: { width: 11, height: 11, borderWidth: 1.5 },
  line: { height: 1, flex: 1 },
  stepSub: { ...body(400), fontSize: 12, lineHeight: 18.6 },
});
