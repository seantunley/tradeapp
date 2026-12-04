/**
 * Privacy policy (16, prototype #3c): "On this page" on the left, one section at a time on the right (the phone shows
 * them all in turn). The words are the repo's policy (docs/privacy-policy.md, via features/legal/privacyPolicy).
 */
import React, { useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { BLOCKS, type Block, LAST_UPDATED, tokenizeInline } from "@/src/features/legal/privacyPolicy";
import { FontGate, useWide } from "../auth/parts";
import { body, heading, mono } from "../fonts";
import { COLUMN, useTokens } from "../tokens";
import { Label } from "../ui";
import { PublicBar } from "./PublicBar";

type Section = { title: string; blocks: Block[] };

/** The policy cut at its numbered headings ("1. Who we are" → "Who we are"); the opening dates are shown above. */
export const SECTIONS: Section[] = BLOCKS.reduce<Section[]>((out, b) => {
  if (b.kind === "h2") out.push({ title: b.text.replace(/^\d+\.\s*/, ""), blocks: [] });
  else if (out.length) out[out.length - 1].blocks.push(b);
  return out;
}, []);

function Inline({ src, style }: { src: string; style: any }) {
  const t = useTokens();
  return (
    <Text style={style}>
      {src.split("\n").map((line, li) => (
        <React.Fragment key={li}>
          {li ? "\n" : null}
          {tokenizeInline(line.replace(/\s+$/, "")).map((x, i) =>
            x.kind === "bold" ? <Text key={i} style={body(700)}>{x.value}</Text>
            : x.kind === "code" ? <Text key={i} style={mono}>{x.value}</Text>
            : x.kind === "link" ? <Text key={i} style={{ textDecorationLine: "underline", color: t.accentLink }} onPress={() => Linking.openURL(x.value).catch(() => {})}>{x.value}</Text>
            : <Text key={i}>{x.value}</Text>)}
        </React.Fragment>
      ))}
    </Text>
  );
}

function SectionBody({ section }: { section: Section }) {
  const t = useTokens();
  const p = [body(400), { fontSize: 15, lineHeight: 24.75, color: t.text }];
  return (
    <>
      <Text style={[heading(600), { fontSize: 25, lineHeight: 28, letterSpacing: -0.375, marginTop: 14, color: t.text }]}>{section.title}</Text>
      {section.blocks.map((b, i) =>
        b.kind === "h3" ? <Text key={i} style={[heading(600), { fontSize: 18, color: t.text }]}>{b.text}</Text>
        : b.kind === "p" ? <Inline key={i} src={b.text} style={p} />
        : b.kind === "ul" ? (
          <View key={i} style={{ gap: 6 }}>
            {b.items.map((item, j) => (
              <View key={j} style={{ flexDirection: "row", gap: 10 }}>
                <Text style={p}>•</Text>
                <View style={{ flex: 1 }}><Inline src={item} style={p} /></View>
              </View>
            ))}
          </View>
        ) : b.kind === "table" ? (
          <View key={i} style={{ borderWidth: 1, borderColor: t.divider, borderRadius: 10, overflow: "hidden" }}>
            {[b.headers, ...b.rows].map((row, r) => (
              <View key={r} style={{ flexDirection: "row", borderTopWidth: r ? 1 : 0, borderTopColor: t.divider, backgroundColor: r ? "transparent" : t.surface }}>
                {row.map((cell, c) => (
                  <View key={c} style={{ flex: 1, padding: 10 }}><Inline src={cell} style={[body(r ? 400 : 600), { fontSize: 13, lineHeight: 20, color: t.text }]} /></View>
                ))}
              </View>
            ))}
          </View>
        ) : null)}
    </>
  );
}

function Privacy() {
  const t = useTokens();
  const wide = useWide();
  const [cur, setCur] = useState(0);
  const head = (
    <>
      <Text style={[heading(600), { fontSize: 42, lineHeight: 47.04, letterSpacing: -0.63, color: t.text }]}>Privacy policy</Text>
      <Text style={[body(400), { fontSize: 13, color: t.muted }]}>{`Last updated ${LAST_UPDATED} · POPIA compliant`}</Text>
    </>
  );
  return (
    <SafeAreaView edges={wide ? [] : ["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <PublicBar back={{ label: "← Support", to: "/support" }} />
      <ScrollView contentContainerStyle={[s.page, wide ? s.row : { padding: 16, paddingBottom: 32 }]}>
        {wide ? (
          <>
            <View style={{ width: 260, gap: 2 }}>
              <Label style={{ letterSpacing: 1.32, marginBottom: 8 }}>On this page</Label>
              {SECTIONS.map((sec, i) => (
                <Pressable key={sec.title} onPress={() => setCur(i)} testID={`privacy-nav-${i}`} accessibilityRole="button" accessibilityState={{ selected: i === cur }}
                  style={[s.nav, { borderLeftColor: i === cur ? t.accent : "transparent", backgroundColor: i === cur ? t.selected : "transparent" }]}>
                  <Text style={[body(400), { fontSize: 14, lineHeight: 21.7, color: t.text }]}>{sec.title}</Text>
                </Pressable>
              ))}
            </View>
            <View style={{ flex: 1, maxWidth: 680, gap: 14 }}>{head}<SectionBody section={SECTIONS[cur]} /></View>
          </>
        ) : (
          <View style={{ gap: 14 }}>{head}{SECTIONS.map((sec) => <SectionBody key={sec.title} section={sec} />)}</View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

export function PrivacyRedesign() {
  return <FontGate><Privacy /></FontGate>;
}

const s = StyleSheet.create({
  page: { width: "100%", maxWidth: COLUMN.maxWidth, alignSelf: "center" },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 48, padding: 40 },
  nav: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, borderLeftWidth: 2 },
});
