/**
 * The phone's "More" tab (app.js vMore, `.menu`): the logo bar, the title and a list of rows on hairlines, each with its
 * icon and a chevron, then Sign out. On the desktop the same list sits in its own ink block.
 */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { TYPE } from "@/src/redesign/fonts";
import { NavIcon, type IconName } from "@/src/redesign/NavIcon";
import { Page } from "@/src/redesign/Page";
import { MORE_LIST, shownWith } from "@/src/redesign/nav";
import { C, radius, useDesk } from "@/src/redesign/tokens";
import { useFeatures } from "@/src/utils/features";

function Item({ icon, label, onPress, chevron, desk, testID }: { icon: IconName; label: string; onPress: () => void; chevron?: boolean; desk: boolean; testID: string }) {
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole={chevron ? "link" : "button"}
      style={({ hovered }: any) => [s.row, { paddingHorizontal: desk ? 22 : 0, paddingVertical: desk ? 16 : 18 }, hovered && desk && { backgroundColor: C.slate }]}>
      <NavIcon name={icon} size={22} color={C.white} />
      <Text style={[TYPE.textMd, { flex: 1, color: C.white }]}>{label}</Text>
      {chevron ? <NavIcon name="chevron" size={22} color={C.white} /> : null}
    </Pressable>
  );
}

export default function MoreScreen() {
  const { logout } = useAuth();
  const router = useRouter();
  const features = useFeatures();
  const desk = useDesk();
  const items = shownWith(MORE_LIST, features);
  return (
    <Page testID="more">
      <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>More</Text>
      <View style={desk ? s.block : s.list}>
        {items.map((i) => (
          <View key={i.to} style={desk ? s.tile : s.line}>
            <Item icon={i.icon} label={i.label} chevron desk={desk} onPress={() => router.push(i.to as never)} testID={`more-${i.to.slice(1)}`} />
          </View>
        ))}
        <View style={desk ? s.tile : null}><Item icon="back" label="Sign out" desk={desk} testID="more-sign-out" onPress={async () => {
          await logout();
          router.replace("/(auth)/login");
        }} /></View>
      </View>
    </Page>
  );
}

const s = StyleSheet.create({
  list: { borderTopWidth: 1, borderTopColor: C.mist, borderBottomWidth: 1, borderBottomColor: C.mist },
  block: { backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, overflow: "hidden", flexDirection: "row", flexWrap: "wrap", padding: 12, gap: 12 },
  tile: { flexBasis: 280, flexGrow: 1, minWidth: 0, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, overflow: "hidden" },
  line: { borderBottomWidth: 1, borderBottomColor: C.mist },
  row: { flexDirection: "row", alignItems: "center", gap: 14 },
});
