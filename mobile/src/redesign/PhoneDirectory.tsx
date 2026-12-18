/** Contact directories on dealer phones. Forms and access rules stay with the owning screen. */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Building from "lucide-react-native/icons/building-2";
import Wrench from "lucide-react-native/icons/wrench";
import { body } from "./fonts";
import { NavIcon } from "./NavIcon";
import { phone as p, PhoneCard } from "./Phone";
import { C, HOME } from "./tokens";
import { Btn, Field } from "./ui";

export const mint = HOME.tiles.get.light;

export function DirectoryHead({ title, hint, privateList }: { title: string; hint: string; privateList?: boolean }) {
  return <View style={{ gap: 6 }}>
    <Text accessibilityRole="header" style={p.title}>{title}</Text>
    <View style={[p.row, { gap: 6 }]}>
      {privateList ? <NavIcon name="lock" color={mint} size={15} /> : <Building size={16} color={mint} />}
      <Text style={[p.small, p.grow]}>{hint}</Text>
    </View>
  </View>;
}

export function DirectorySearch({ label, value, change, testID, maxLength }: {
  label: string; value: string; change: (v: string) => void; testID: string; maxLength?: number;
}) {
  return <View style={{ justifyContent: "center" }}>
    <Field value={value} onChangeText={change} maxLength={maxLength} placeholder={label} accessibilityLabel={label}
      placeholderTextColor={HOME.hint} autoCorrect={false} returnKeyType="search" testID={testID} style={d.input} />
    <View pointerEvents="none" aria-hidden style={{ position: "absolute", left: 14 }}>
      <NavIcon name="search" size={19} color={HOME.muted} />
    </View>
    {value ? <Pressable style={[p.icon, { position: "absolute", right: 2 }]} accessibilityRole="button"
      accessibilityLabel="Clear search" onPress={() => change("")}>
      <NavIcon name="x" color={C.white} size={17} />
    </Pressable> : null}
  </View>;
}

export function AddContact({ supplier, onPress }: { supplier?: boolean; onPress: () => void }) {
  return <Btn small kind="success" icon="plus" label={supplier ? "Add supplier" : "Add dealer"}
    testID={supplier ? "add-supplier-btn" : "add-external"} style={[p.primary, d.add]} onPress={onPress} />;
}

export function DirectoryEmpty({ title, hint, supplier, children }: {
  title: string; hint: string; supplier?: boolean; children?: React.ReactNode;
}) {
  const Icon = supplier ? Wrench : Building;
  return <PhoneCard>
    <View style={d.blank}>
      <View aria-hidden style={d.art}>
        <View style={[d.paper, d.behind]} />
        <View style={[d.paper, p.row]}>
          <Icon size={26} color={mint} />
          <View style={{ gap: 5 }}><View style={d.line} /><View style={[d.line, { width: 15 }]} /></View>
        </View>
      </View>
      <Text style={[d.name, { textAlign: "center" }]}>{title}</Text>
      <Text style={[p.small, { textAlign: "center", maxWidth: 260 }]}>{hint}</Text>
      {children}
    </View>
  </PhoneCard>;
}

export const d = StyleSheet.create({
  add: { borderRadius: 11, paddingHorizontal: 13, minHeight: 44 },
  input: { paddingLeft: 43, paddingRight: 44, fontSize: 16, backgroundColor: HOME.panel, borderRadius: 13 },
  avatar: { ...p.icon, borderWidth: 1, borderColor: HOME.actions.get.edge, backgroundColor: HOME.tiles.get.inset, borderRadius: 13 },
  name: { ...body(700), fontSize: 17, lineHeight: 23, color: C.white },
  foot: { ...p.row, borderTopWidth: 1, borderTopColor: HOME.divider, paddingTop: 10 },
  blank: { alignItems: "center", gap: 10, paddingVertical: 20 },
  art: { width: 100, height: 72, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  paper: { width: 86, height: 56, borderRadius: 12, borderWidth: 1, borderColor: HOME.actions.get.rim,
    backgroundColor: HOME.tiles.get.inset, justifyContent: "center", transform: [{ rotate: "6deg" }] },
  behind: { position: "absolute", top: 0, left: 0, transform: [{ rotate: "-10deg" }], backgroundColor: HOME.base, borderColor: HOME.light },
  line: { width: 23, height: 3, borderRadius: 2, backgroundColor: HOME.actions.get.rim },
});
