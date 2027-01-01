/** Compact surfaces shared by the installed dealer apps. */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { body, heading, TYPE } from "./fonts";
import { C, HOME, CONTROL } from "./tokens";
import { NavIcon, type IconName } from "./NavIcon";
import { InfoTip } from "./InfoTip";
import { ListPhoto, type ListPicture } from "./ListPhoto";
import type { TermTip } from "./keyTerms";
import { Reveal } from "./Reveal";
import { TransUnionMark } from "./TransUnionLogo";

export const phone = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 14, gap: 14 },
  frame: { flex: 1, backgroundColor: HOME.canvas },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  grow: { flex: 1, minWidth: 0 },
  openCard: { borderRadius: 14, borderColor: HOME.edge, borderWidth: 1, padding: 12, gap: 12, overflow: "hidden" },
  edge: { borderBottomColor: HOME.divider, borderBottomWidth: 1 },
  card: { borderRadius: 16, borderColor: HOME.edge, borderWidth: 1, padding: 14, gap: 10 },
  title: { ...heading(700), color: C.white, fontSize: 32, lineHeight: 40 },
  name: { ...heading(600), fontSize: 25, lineHeight: 32, color: C.white },
  sub: { ...heading(600), fontSize: 20, lineHeight: 26, color: C.white },
  label: { ...body(600), fontSize: 15, lineHeight: 21, color: C.white },
  small: { ...TYPE.textSm, color: HOME.muted },
  meta: { ...body(400), fontSize: 13, lineHeight: 19, color: HOME.hint },
  link: { ...TYPE.textSm, ...body(600), color: C.sky },
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  btn: { minHeight: 48, paddingHorizontal: 8, borderRadius: CONTROL.radius },
  primary: { backgroundColor: CONTROL.selected, borderColor: CONTROL.selected },
  photo: {
    width: 80,
    height: 68,
    borderRadius: 9,
    backgroundColor: HOME.base,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
});

export function PhoneCard({ children, mint = false }: { children: React.ReactNode; mint?: boolean }) {
  return (
    <LinearGradient
      colors={mint ? HOME.actions.get.surface : HOME.surfaces.normal}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[phone.card, mint && { borderColor: HOME.actions.get.edge }]}
    >
      {children}
    </LinearGradient>
  );
}

export function PhoneHeader({ title, back, right }: { title: string; back: () => void; right?: React.ReactNode }) {
  return (
    <View style={[phone.row, phone.edge, { paddingRight: 12, minHeight: 52, gap: 4 }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={back} style={phone.icon}>
        <NavIcon name="back" color={C.white} size={22} />
      </Pressable>
      <Text accessibilityRole="header" style={[phone.sub, phone.grow]}>
        {title}
      </Text>
      {right}
    </View>
  );
}

export function PhoneRow({
  photo,
  title,
  meta,
  children,
  onPress,
  testID,
}: {
  photo?: ListPicture;
  title: string;
  meta: string;
  children?: React.ReactNode;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [phone.row, phone.edge, { paddingVertical: 12, opacity: pressed ? 0.7 : 1 }]}
    >
      <View style={phone.photo}>
        <ListPhoto photo={photo}>
          {uri => uri ? (
            <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
          ) : (
            <NavIcon name="gallery" color={HOME.hint} size={22} />
          )}
        </ListPhoto>
      </View>
      <View style={[phone.grow, { gap: 3 }]}>
        <Text style={phone.sub}>{title}</Text>
        <Text style={phone.meta}>{meta}</Text>
        {children}
      </View>
      <NavIcon name="chevron" size={17} color={HOME.muted} />
    </Pressable>
  );
}

export function Disclosure({
  title,
  icon,
  summary,
  initiallyOpen = false,
  onExpand,
  card,
  children,
  testID,
}: {
  title: string;
  icon?: IconName;
  summary?: string;
  initiallyOpen?: boolean;
  onExpand?: () => void;
  /** Sit the open content in the gunmetal card VIN reports uses (owner, 18 Dec 2026, #1342). */
  card?: boolean;
  children: React.ReactNode;
  testID?: string;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <View style={phone.edge}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          if (!open) onExpand?.();
          setOpen(!open);
        }}
        style={[phone.row, { minHeight: 48, paddingVertical: 8 }, icon && { minHeight: 54, gap: 12 }]}
      >
        {icon ? <NavIcon name={icon} size={20} color={C.green} /> : null}
        <Text style={[phone.label, phone.grow]}>{title}</Text>
        {/* Mint summary and chevron mark an open section, as on VIN reports (#1342). */}
        {summary ? <Text style={[phone.meta, { maxWidth: "46%", textAlign: "right" }, open && { color: HOME.tiles.get.light }]}>{summary}</Text> : null}
        <NavIcon name={open ? "chevUp" : "down"} size={16} color={open ? HOME.tiles.get.light : HOME.muted} />
      </Pressable>
      <Reveal open={open} style={{ gap: 12, paddingBottom: 14 }}>
        {card ? (
          <LinearGradient colors={HOME.surfaces.normal} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={phone.openCard} testID={testID ? `${testID}-card` : undefined}>
            {children}
          </LinearGradient>
        ) : children}
      </Reveal>
    </View>
  );
}

/** `tips`: an ⓘ beside the label of the figure with that label (#726). `children` is a second row in the same card,
 * under a line; `bare` draws the row without its own card, for use there. */
export function Figures({ items, tips, bare, children }: {
  items: [string, string, string?][]; tips?: Record<string, TermTip>; bare?: boolean; children?: React.ReactNode;
}) {
  const { width, fontScale } = useWindowDimensions();
  // Keep the entire rand amount visible, even with larger system text and seven-digit prices.
  const tight = items.length === 3 && width < 375;
  const stack = fontScale > 1.24 || (items.some(([, v]) => v.length > 9) && width < 375);
  const row = (
    <View style={stack ? { gap: 8 } : [phone.row, { gap: tight ? 6 : 10, alignItems: "stretch" }]}>
      {items.map(([label, value, color], i) => (
        <View
          key={label}
          style={
            stack
              ? {}
              : [
                  phone.grow,
                  { justifyContent: "space-between" },
                  i > 0 && { borderLeftColor: HOME.edge, borderLeftWidth: 1, paddingLeft: tight ? 6 : 10 },
                  items.length === 3 && i === 2 && { flex: 0.62 },
                ]
          }
        >
          {/* TransUnion's own figures carry its small round mark; estimates are labelled "Estimated" and don't (16 Dec 2026, #1218). */}
          {label.startsWith("TransUnion") ? (
            <View style={[phone.row, { gap: 5 }]} testID="figure-tu-mark">
              <TransUnionMark size={13} color={HOME.hint} />
              <Text style={[phone.meta, phone.grow]}>{label}</Text>
              {tips?.[label] ? <InfoTip {...tips[label]} /> : null}
            </View>
          ) : tips?.[label] ? (
            <View style={[phone.row, { gap: 0 }]}>
              <Text style={[phone.meta, phone.grow]}>{label}</Text>
              <InfoTip {...tips[label]} />
            </View>
          ) : <Text style={phone.meta}>{label}</Text>}
          <Text
            adjustsFontSizeToFit
            numberOfLines={stack ? undefined : 1}
            style={[phone.name, { color: color ?? C.white, fontSize: tight && !stack ? 20 : 25 }]}
          >
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
  if (bare) return row;
  return (
    <PhoneCard>
      {row}
      {children ? <View style={{ borderTopWidth: 1, borderTopColor: HOME.edge, paddingTop: 10, zIndex: 2 }}>{children}</View> : null}
    </PhoneCard>
  );
}
