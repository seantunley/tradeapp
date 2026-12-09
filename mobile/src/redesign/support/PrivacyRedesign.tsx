/**
 * Privacy policy (app.js vPrivacy, `.pol`): "On this page" in its own block on the left, the whole policy in an ink
 * block on the right, scrolling on its own (the phone shows the policy as one page). A link in the list jumps to its
 * section. The words are the repo's policy (docs/privacy-policy.md, via features/legal/privacyPolicy).
 */
import React, { useRef } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { BLOCKS, type Block, LAST_UPDATED, tokenizeInline } from "@/src/features/legal/privacyPolicy";
import { FontGate, useWide } from "../auth/parts";
import { body, heading, TYPE } from "../fonts";
import { C, LAYOUT, radius, useDeskGutter } from "../tokens";
import { PublicBar } from "./PublicBar";

type Section = { title: string; blocks: Block[] };

/** The policy cut at its numbered headings ("1. Who we are" → "Who we are"); the opening dates are shown above. */
export const SECTIONS: Section[] = BLOCKS.reduce<Section[]>((out, b) => {
  if (b.kind === "h2") out.push({ title: b.text.replace(/^\d+\.\s*/, ""), blocks: [] });
  else if (out.length) out[out.length - 1].blocks.push(b);
  return out;
}, []);

/** What comes before the first numbered heading (the effective and updated dates). */
const OPENING: Section = { title: "", blocks: BLOCKS.slice(0, Math.max(0, BLOCKS.findIndex((b) => b.kind === "h2"))) };

const P = [TYPE.textMd, { color: C.paper, maxWidth: 680 }];

function Inline({ src, style }: { src: string; style: any }) {
  return (
    <Text style={style}>
      {src.split("\n").map((line, li) => (
        <React.Fragment key={li}>
          {li ? "\n" : null}
          {tokenizeInline(line.replace(/\s+$/, "")).map((x, i) =>
            x.kind === "bold" ? <Text key={i} style={body(700)}>{x.value}</Text>
            : x.kind === "code" ? <Text key={i} style={{ fontFamily: heading(400).fontFamily, letterSpacing: 0.6 }}>{x.value}</Text>
            : x.kind === "link" ? (
              <Text key={i} accessibilityRole="link" style={{ color: C.white, textDecorationLine: "underline", textDecorationColor: C.fog }}
                onPress={() => Linking.openURL(x.value).catch(() => {})}>{x.value}</Text>
            ) : <Text key={i}>{x.value}</Text>)}
        </React.Fragment>
      ))}
    </Text>
  );
}

function SectionBody({ section, onLayout }: { section: Section; onLayout?: (y: number) => void }) {
  return (
    <View onLayout={(e) => onLayout?.(e.nativeEvent.layout.y)} style={{ gap: 8 }}>
      {section.title ? <Text accessibilityRole="header" style={[TYPE.displaySm, { color: C.white, marginTop: 24, marginBottom: 2 }]}>{section.title}</Text> : <View style={{ height: 6 }} />}
      {section.blocks.map((b, i) =>
        b.kind === "h3" ? <Text key={i} style={[TYPE.displaySm, { color: C.white, marginTop: 8 }]}>{b.text}</Text>
        : b.kind === "p" ? <Inline key={i} src={b.text} style={P} />
        : b.kind === "ul" ? (
          <View key={i} style={{ gap: 4, paddingLeft: 4 }}>
            {b.items.map((item, j) => (
              <View key={j} style={{ flexDirection: "row", gap: 10 }}>
                <Text style={P}>•</Text>
                <View style={{ flex: 1 }}><Inline src={item} style={P} /></View>
              </View>
            ))}
          </View>
        ) : b.kind === "table" ? (
          <View key={i} style={{ marginVertical: 4 }}>
            {[b.headers, ...b.rows].map((row, r) => (
              <View key={r} style={s.tr}>
                {row.map((cell, c) => (
                  <View key={c} style={{ flex: 1, padding: 10 }}>
                    <Inline src={cell} style={[r ? TYPE.textSm : [body(600), { fontSize: 14, lineHeight: 21 }], { color: r ? C.paper : C.sand }]} />
                  </View>
                ))}
              </View>
            ))}
          </View>
        ) : null)}
    </View>
  );
}

function Privacy() {
  const wide = useWide();
  const dg = useDeskGutter(); // the 1600 column (tokens gutterFor)
  const article = useRef<ScrollView>(null);
  const at = useRef<number[]>([]);
  const head = (
    <>
      <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Privacy policy</Text>
      <Text style={[TYPE.textMd, { color: C.sand, marginTop: 6 }]}>{`Last updated ${LAST_UPDATED} · POPIA compliant`}</Text>
      <SectionBody section={OPENING} />
    </>
  );
  const sections = SECTIONS.map((sec, i) => <SectionBody key={sec.title} section={sec} onLayout={(y) => { at.current[i] = y; }} />);
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}>
      <PublicBar />
      {wide ? (
        <View style={[s.pol, { paddingHorizontal: dg }]}>
          <View style={s.nav} role="navigation" accessibilityLabel="On this page">
            <Text style={[TYPE.textSm, { color: C.sand, marginHorizontal: 12, marginBottom: 8 }]}>On this page</Text>
            {SECTIONS.map((sec, i) => (
              <Pressable key={sec.title} onPress={() => article.current?.scrollTo({ y: Math.max(0, (at.current[i] ?? 0) - 8), animated: false })}
                testID={`privacy-nav-${i}`} accessibilityRole="link"
                style={({ hovered }: any) => [s.navLink, hovered && { backgroundColor: C.slate }]}>
                {({ hovered }: any) => <Text style={[TYPE.textSm, { color: hovered ? C.white : C.sand }]}>{sec.title}</Text>}
              </Pressable>
            ))}
          </View>
          <ScrollView ref={article} style={s.policy} contentContainerStyle={{ paddingVertical: 28, paddingHorizontal: 32 }}>
            {head}{sections}
          </ScrollView>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ paddingHorizontal: LAYOUT.gutter, paddingTop: 20, paddingBottom: 40 }}>{head}{sections}</ScrollView>
      )}
    </SafeAreaView>
  );
}

export function PrivacyRedesign() {
  return <FontGate><Privacy /></FontGate>;
}

const s = StyleSheet.create({
  pol: { flex: 1, minHeight: 0, flexDirection: "row", alignItems: "flex-start", gap: 48, paddingTop: LAYOUT.pageTop, paddingHorizontal: LAYOUT.gutterDesk, paddingBottom: LAYOUT.pageBottom },
  nav: { width: 240, gap: 2, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, paddingVertical: 16, paddingHorizontal: 10 },
  navLink: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8 },
  policy: { flex: 1, alignSelf: "stretch", maxWidth: 920, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block },
  tr: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: C.mist },
});
