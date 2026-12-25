/**
 * Privacy policy (app.js vPrivacy, `.pol`): "On this page" in its own block on the left, the whole policy in an ink
 * block on the right, scrolling on its own (the phone shows the policy as one page). A link in the list jumps to its
 * section. The words are the repo's policy (docs/privacy-policy.md, via features/legal/privacyPolicy).
 */
import React, { useRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { LAST_UPDATED } from "@/src/features/legal/privacyPolicy";
import { FontGate, useWide } from "../auth/parts";
import { TYPE } from "../fonts";
import { DESK_TITLE } from "../Page";
import { C, LAYOUT, radius } from "../tokens";
import { SupportShell } from "./SupportShell";
import { PolicyArticle, SECTIONS } from "./PolicyArticle";
export { SECTIONS } from "./PolicyArticle";

function Privacy() {
  const wide = useWide();
  const article = useRef<ScrollView>(null);
  const at = useRef<number[]>([]);
  const head = (
    <>
      <Text accessibilityRole="header" style={[wide ? DESK_TITLE : TYPE.displayMd, { color: C.white }]}>Privacy policy</Text>
      <Text style={[TYPE.textMd, { color: C.sand, marginTop: 6 }]}>{`Last updated ${LAST_UPDATED} · POPIA compliant`}</Text>
    </>
  );
  const sections = <PolicyArticle onSection={(index, y) => { at.current[index] = y; }} />;
  return (
    <SupportShell>
      {wide ? (
        <View style={s.pol}>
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
    </SupportShell>
  );
}

export function PrivacyRedesign() {
  return <FontGate><Privacy /></FontGate>;
}

const s = StyleSheet.create({
  pol: { flex: 1, minHeight: 0, flexDirection: "row", alignItems: "flex-start", gap: 16, paddingTop: LAYOUT.pageTop, paddingHorizontal: LAYOUT.gutterDesk, paddingBottom: LAYOUT.pageBottom },
  nav: { width: 190, gap: 2, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, paddingVertical: 16, paddingHorizontal: 10 },
  navLink: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8 },
  policy: { flex: 1, alignSelf: "stretch", maxWidth: 920, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block },
});
