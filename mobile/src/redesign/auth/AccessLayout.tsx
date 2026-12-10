import React from "react";
import { Image, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { PublicBar } from "../support/PublicBar";
import { C, LAYOUT, radius } from "../tokens";
import { useWide } from "./parts";

export const SIGN_IN_PHOTO = require("@/assets/images/stock/hilux-white.jpg");

export function AccessLayout({ children, phoneStyle, right }: {
  children: React.ReactNode; phoneStyle?: StyleProp<ViewStyle>; right?: React.ReactNode;
}) {
  const wide = useWide();
  return (
    <SafeAreaView edges={["top"]} style={s.root}>
      <PublicBar signedOut right={right ?? <View />} />
      <ScrollView contentContainerStyle={wide ? s.outer : phoneStyle} keyboardShouldPersistTaps="handled">
        <View style={wide ? s.row : undefined}>
          {wide ? <View style={s.photo}><Image source={SIGN_IN_PHOTO} style={StyleSheet.absoluteFill} resizeMode="cover" aria-hidden /></View> : null}
          <View style={wide ? s.form : undefined}>{children}</View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.void },
  outer: { paddingHorizontal: LAYOUT.gutterDesk, paddingTop: 14, paddingBottom: 32, flexGrow: 1 },
  row: { flex: 1, flexDirection: "row", alignSelf: "center", width: "100%", maxWidth: 1360, gap: 16 },
  photo: { flex: 1, minHeight: 490, borderRadius: radius.block, overflow: "hidden", backgroundColor: C.slate },
  form: { flex: 1, minWidth: 0, justifyContent: "center", padding: 30, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, backgroundColor: C.ink },
});
