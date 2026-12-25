/**
 * The Car Feed design system's controls and surfaces (#476), each built from the prototype's own CSS
 * (docs/design/prototype-car-feed/styles.css, and desktop.css from 960 wide, where controls are more compact).
 * The class each one copies is named in its comment. Screens (#477–#485) build from these.
 */
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from "react-native";

import { body, heading, TYPE } from "./fonts";
import { parseRand, rands, typedRand } from "./format";
import { NavIcon, type IconName } from "./NavIcon";
import { useSideColors } from "./side";
import { C, CONTROL, HOME, MOTION, radius, useDesk } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

const ease = Easing.bezier(...MOTION.ease);
const web = Platform.OS === "web";
/** Web-only attributes (aria-*, cursor, key handlers) that React Native's types don't list. */
const webOnly = (o: object) => (Platform.OS === "web" ? o : {});
let seq = 0;
/** The element (of `els`) a DOM event came from, by key: null for anything else (a field, a button, another list). */
const keyOf = (els: Map<string, unknown>, target: unknown) => {
  let k: string | null = null;
  els.forEach((el, key) => { if (el === target) k = key; });
  return k;
};

// ---------------------------------------------------------------- buttons

type BtnProps = {
  /** Text, or several pieces drawn side by side ("Accept cover", the amount). */
  label: React.ReactNode | string[];
  onPress?: () => void;
  /**
   * `.btn.primary` mint fill; `.btn.ghost` gunmetal surface; `.btn.danger` red outline; `link` the underlined text link
   * (`.link`). `graphite` is for raised secondary actions. `secondary` is the old name for ghost.
   */
  kind?: "primary" | "ghost" | "danger" | "link" | "secondary" | "graphite" | keyof typeof buttonAccents;
  /** `.btn.sm`: 44 high on the phone, 32 on desktop. */
  small?: boolean;
  /** `.btn.block`: full width. */
  block?: boolean;
  /** A 22px line icon before the label (16 on small buttons). */
  icon?: IconName;
  iconColor?: string;
  disabled?: boolean;
  /** Old prop: a font size. The Eight Sizes Rule sets the size now, so it is ignored. */
  size?: number;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  /** A selected ghost button: filled mint. */
  on?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  expanded?: boolean;
};

const buttonAccents = {
  success: C.green, warning: C.amber, info: C.sky, report: C.reportGold,
};

/** For a text link or a row with no side padding: the keyboard focus ring (public/index.html) stands clear of the words. */
export const FOCUS_ROOM = { dataSet: { focusRoom: "1" } } as object;

/** Dealer action block, 52 high on the phone and 40 on desktop. */
export function Btn({ label, onPress, kind = "ghost", small, block, icon, iconColor, disabled, style, textStyle, on, testID, accessibilityLabel, expanded }: BtnProps) {
  const desk = useDesk();
  const side = useSideColors();
  const link = kind === "link";
  const accent = buttonAccents[kind as keyof typeof buttonAccents];
  const filled = kind === "primary" || !!accent || on;
  const graphite = kind === "graphite" && !filled;
  const ink = filled ? CONTROL.selectedText : kind === "danger" ? C.red : kind === "link" ? C.white : CONTROL.text;
  const size = small || desk ? 14 : 16;
  const pieces = typeof label === "string" || Array.isArray(label) ? (Array.isArray(label) ? label : [label]) : null;
  return (
    <Pressable
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      testID={testID}
      accessibilityRole="button" // an action, even when it looks like a link: Enter and Space press it
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled, selected: on, expanded }}
      aria-expanded={expanded}
      {...(link ? FOCUS_ROOM : null)}
      style={({ hovered, pressed }: any) => [
        link ? [s.link, !desk && { minHeight: 44, minWidth: 44 }] : [s.btn, {
          minHeight: small ? (desk ? 32 : 44) : desk ? 40 : 52,
          paddingHorizontal: small ? (desk ? 12 : 16) : desk ? 18 : 22,
          borderColor: accent ?? (kind === "danger" ? C.red : filled ? side.accent : CONTROL.edge),
          backgroundColor: accent ?? (filled ? (hovered && !disabled ? side.hover : side.accent) : kind === "danger" ? (hovered && !disabled ? C.wash : "transparent") : hovered && !disabled ? CONTROL.hover : CONTROL.surface),
          transform: [{ scale: pressed && !disabled ? 0.98 : 1 }],
        }],
        graphite && [s.graphite, webOnly({
          backgroundImage: `linear-gradient(180deg, ${hovered && !disabled ? CONTROL.hover : CONTROL.surface}, ${C.ink})`,
          boxShadow: pressed ? `inset 0 1px 3px ${C.void}` : `inset 0 1px 0 ${C.washGlyph}, 0 2px 0 ${C.void}`,
        })],
        filled && webOnly({
          backgroundImage: `linear-gradient(180deg, rgba(255,255,255,${hovered ? 0.38 : 0.24}), transparent)`,
          boxShadow: pressed ? "inset 0 1px 3px #0005" : "inset 0 1px 0 #fff6, 0 2px 3px #0005",
        }),
        block && { alignSelf: "stretch" },
        { opacity: disabled ? 0.4 : 1 },
        webOnly({ cursor: disabled ? "not-allowed" : "pointer" }),
        style,
      ]}
    >
      {({ hovered }: any) => (
        <>
          {icon ? <NavIcon name={icon} size={small || desk ? 16 : 22} color={iconColor ?? ink} /> : null}
          {pieces
            ? pieces.map((piece, i) => (
              <Text key={i} style={[body(600), { fontSize: size, lineHeight: size * 1.25, color: ink },
                link && [s.linkText, { textDecorationColor: hovered ? C.white : C.fog }], textStyle]}>
                {piece}
              </Text>
            ))
            : label}
        </>
      )}
    </Pressable>
  );
}

/**
 * `.link` as inline text: white, underlined in fog with a 4px offset; the underline turns white on hover. Padding makes
 * the tap area 44 high and a matching negative margin keeps the layout as drawn (#397). `inline`: inside a sentence, kept on
 * one line with a focus ring the height of that line (PAGE_CSS in fonts.ts), so it is whole and clear of the line above.
 */
export function TextLink({ label, onPress, size: asked = 16, testID, style, inline }: { label: string; onPress: () => void; size?: number; accent?: boolean; inline?: boolean; testID?: string; style?: StyleProp<TextStyle> }) {
  const [hover, setHover] = useState(false);
  const size = [12, 14, 16, 18].reduce((a, b) => (Math.abs(b - asked) < Math.abs(a - asked) ? b : a)); // the nearest text step
  const pad = Math.max(0, (44 - size * 1.5) / 2);
  return (
    <Text onPress={onPress} testID={testID} accessibilityRole="link" {...(inline ? { dataSet: { focusRoom: "inline" } } as object : FOCUS_ROOM)}
      {...webOnly({ onMouseEnter: () => setHover(true), onMouseLeave: () => setHover(false) })}
      style={[body(400), s.linkText, { fontSize: size, lineHeight: size * 1.5, paddingVertical: pad, marginVertical: -pad, color: C.white,
        textDecorationColor: hover ? C.white : C.fog }, inline && (webOnly({ whiteSpace: "nowrap" }) as TextStyle), style]}>
      {label}
    </Text>
  );
}

/** `.back`: a sand "‹ Label" link above a page title; white on hover. */
export function Back({ label, onPress, testID, compact }: { label: string; onPress: () => void; testID?: string; compact?: boolean }) {
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="link" {...FOCUS_ROOM} style={[s.back, compact && s.backCompact]} hitSlop={compact ? 6 : undefined}>
      {({ hovered }: any) => (
        <>
          <NavIcon name="back" size={16} color={hovered ? C.white : C.sand} />
          <Text style={[TYPE.textSm, { color: hovered ? C.white : C.sand }]}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

// ---------------------------------------------------------------- choices

/** Dealer selection block: mint selected, gunmetal otherwise. */
export function Chip({ label, count, on, onPress, icon, style, testID }: { label: string; count?: number | null; on?: boolean; onPress?: () => void; icon?: IconName; style?: StyleProp<ViewStyle>; testID?: string }) {
  const desk = useDesk();
  const { accent } = useSideColors();
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="button" accessibilityState={{ selected: !!on }}
      {...webOnly({ "aria-pressed": !!on })}
      style={({ hovered, pressed }: any) => [s.chip, { minHeight: desk ? 34 : 44, paddingHorizontal: 12 }, !on && hovered && s.chipHover, on && { backgroundColor: accent, borderColor: accent }, pressed && { opacity: 0.82 }, style]}>
      {icon ? <NavIcon name={icon} size={16} color={on ? CONTROL.selectedText : CONTROL.text} /> : null}
      <Text style={[body(600), { fontSize: 14, lineHeight: 20, color: on ? CONTROL.selectedText : CONTROL.text, textAlign: "center", flexShrink: 1 }]}>{label}</Text>
      {count !== undefined && <Text style={[body(600), s.chipCount, { color: on ? CONTROL.selectedText : CONTROL.text }]}>
        {count === null ? "" : `· ${count}`}
      </Text>}
    </Pressable>
  );
}

/** `.chips`: a row of chips, 8 apart, wrapping; `scroll` keeps one line and scrolls sideways (`.chips.scroll`). */
export function Chips({ children, scroll, style }: { children: React.ReactNode; scroll?: boolean; style?: StyleProp<ViewStyle> }) {
  if (scroll) return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={style} contentContainerStyle={s.chips}>{children}</ScrollView>;
  return <View style={[s.chips, { flexWrap: "wrap" }, style]}>{children}</View>;
}

/** `.seg2` / `.seg3`: a choice as equal chips side by side. */
export function Seg({ options, value, onChange, testID }: {
  options: { key: string; label: string }[]; value: string | null; onChange: (k: string) => void; size?: number; testID?: string;
}) {
  return (
    <View style={s.seg} testID={testID}>
      {options.map((o) => (
        <Chip key={o.key} label={o.label} on={o.key === value} onPress={() => onChange(o.key)} style={s.segOpt}
          testID={testID ? `${testID}-${o.key}` : undefined} />
      ))}
    </View>
  );
}

/** `.toggle`: a 52 by 30 switch; gunmetal when off, mint when on. */
export function Toggle({ value, onChange, label, testID, disabled }: {
  value: boolean; onChange: (v: boolean) => void; label: string; testID?: string; disabled?: boolean;
}) {
  const reduce = useReduceMotion();
  const { accent } = useSideColors();
  const [x] = useState(() => new Animated.Value(value ? 1 : 0));
  useEffect(() => {
    Animated.timing(x, { toValue: value ? 1 : 0, duration: reduce ? 0 : MOTION.veil, easing: ease, useNativeDriver: !web }).start();
  }, [value, reduce, x]);
  return (
    <Pressable onPress={() => onChange(!value)} disabled={disabled} accessibilityRole="switch" accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }} aria-checked={value}
      testID={testID} style={[s.toggle, { backgroundColor: value ? accent : CONTROL.surface, borderColor: value ? accent : CONTROL.edge }, disabled && { opacity: 0.5 }]}>
      <Animated.View style={[s.knob, { backgroundColor: value ? CONTROL.selectedText : CONTROL.inactiveThumb, transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [0, 22] }) }] }]} />
    </Pressable>
  );
}

/** The tab an arrow key, Home or End moves to (wrapping), or null for any other key. */
export function nextTab(keys: string[], current: string, key: string): string | null {
  const i = keys.indexOf(current);
  if (i < 0 || !keys.length) return null;
  if (key === "ArrowRight") return keys[(i + 1) % keys.length];
  if (key === "ArrowLeft") return keys[(i - 1 + keys.length) % keys.length];
  if (key === "Home") return keys[0];
  if (key === "End") return keys[keys.length - 1];
  return null;
}

/**
 * `.tabsbar`: in-page tabs on a mist hairline; the selected tab is white with a 2px white underline. Real tabs: one Tab
 * stop (the selected tab), Left/Right/Home/End move to and select the next tab (web), screen readers hear tab and
 * selected. `label` names the tab list.
 */
/** `.tabsbar{overflow-x:auto;scrollbar-width:none}`: tabs wider than a phone scroll in their own row, never clipped. */
const TABS_SCROLL = { overflowX: "auto", overflowY: "hidden", scrollbarWidth: "none" };

export function TabsBar({ tabs, value, onChange, label, testID, segmented, mint, panelID }: {
  tabs: { key: string; label: string; icon?: React.ComponentType<{ color: string; size: number }>; accessibilityLabel?: string }[];
  value: string; onChange: (k: string) => void;
  label?: string; testID?: string; segmented?: boolean; mint?: boolean; panelID?: string;
}) {
  const { accent } = useSideColors();
  const els = useRef(new Map<string, unknown>());
  const onKeyDown = (e: { key: string; target: unknown; defaultPrevented: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; preventDefault: () => void }) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const from = keyOf(els.current, e.target);
    const to = from == null ? null : nextTab(tabs.map((t) => t.key), from, e.key);
    if (to == null) return;
    e.preventDefault();
    onChange(to);
    (els.current.get(to) as { focus?: () => void } | undefined)?.focus?.();
  };
  return (
    <View style={[s.tabsbar, segmented && s.segmented, mint && s.mintBar, webOnly(TABS_SCROLL) as ViewStyle]} role="tablist" accessibilityLabel={label} testID={testID} {...({ onKeyDown } as object)}>
      {tabs.map((tb) => {
        const on = tb.key === value;
        const Icon = mint && tb.icon;
        const ink = on ? HOME.tiles.get.light : HOME.muted;
        return (
          <Pressable key={tb.key} ref={(el) => { if (el) els.current.set(tb.key, el); else els.current.delete(tb.key); }}
            nativeID={panelID ? `${panelID}-${tb.key}` : undefined}
            {...webOnly({ "aria-controls": panelID })}
            accessibilityLabel={tb.accessibilityLabel}
            onPress={() => onChange(tb.key)} role="tab" accessibilityState={{ selected: on }} {...webOnly({ tabIndex: on ? 0 : -1 })}
            {...webOnly({ "aria-selected": on })} testID={testID ? `${testID}-${tb.key}` : undefined}
            style={Icon ? [s.iconTab, on && s.iconActive] : mint ? [s.mintTab, on && { backgroundColor: accent, borderColor: accent }] : segmented ? [s.segment, on && { backgroundColor: accent }] : [s.tab, { borderBottomColor: on ? accent : "transparent" }]}>
            {Icon ? <Icon size={20} color={ink} aria-hidden /> : null}
            <Text style={[body(600), Icon ? { color: ink, fontSize: 12, lineHeight: 16, textAlign: "center" } : mint ? { color: on ? CONTROL.selectedText : CONTROL.text, fontSize: 14, textAlign: "center" } : segmented
              ? { fontSize: 13, lineHeight: 18, color: on ? CONTROL.selectedText : C.white }
              : { fontSize: 14, lineHeight: 20, color: on ? C.white : C.sand }]}>{tb.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ---------------------------------------------------------------- tags, plate, callouts

export type TagTone = "white" | "dim" | "amber" | "green" | "red" | "line" | "accent" | "neutral";

/** `.tag`: a 26px solid pill (24 on desktop) at 12/600: white, amber, green, red, dim (mist) or line (outlined). */
export function Tag({ label, tone = "white", style, large, wrap, testID }: {
  label: string; tone?: TagTone; style?: StyleProp<ViewStyle>; large?: boolean; wrap?: boolean; testID?: string;
}) {
  const desk = useDesk();
  const tn = tone === "accent" ? "white" : tone === "neutral" ? "dim" : tone;
  const bg = { white: C.white, dim: C.mist, amber: C.amber, green: C.green, red: C.red, line: "transparent" }[tn];
  return (
    <View testID={testID} style={[s.tag, { height: large ? 30 : desk ? 24 : 26, backgroundColor: bg }, tn === "line" && s.tagLine, wrap && s.tagWrap, style]}>
      <Text numberOfLines={wrap ? undefined : 1} style={[large ? [TYPE.textSm, body(600)] : TYPE.textXs, wrap && s.tagWrapText,
        { color: tn === "dim" || tn === "line" ? C.white : C.void }]}>{label}</Text>
    </View>
  );
}

/** Registration badge with a raised plate face and recessed mounting screws. */
export function Plate({ text, small, style }: { text: string; small?: boolean; style?: StyleProp<ViewStyle> }) {
  const size = small ? 13 : 16;
  return (
    <View style={[s.plate, style]} testID="vehicle-number-plate">
      <View style={[s.plateFace, { minHeight: small ? 19 : 24 }]}>
        <View style={s.plateScrew} aria-hidden />
        <Text numberOfLines={1} style={[s.plateText, { fontSize: size, lineHeight: size + 3 }]}>{text}</Text>
        <View style={s.plateScrew} aria-hidden />
      </View>
    </View>
  );
}

/**
 * `.callout`: a status message tinted at 12% amber (default), green (`ok`) or ink (`dim`), with a bold lead line in
 * the status colour and sand body text. No icon, no border (The Tint, Not the Box Rule).
 */
export function Callout({ lead, children, tone = "amber", style, testID }: { lead?: string; children?: React.ReactNode; tone?: "amber" | "ok" | "dim"; style?: StyleProp<ViewStyle>; testID?: string }) {
  const desk = useDesk();
  const bg = tone === "ok" ? C.greenTint : tone === "dim" ? C.ink : C.amberTint;
  const leadColor = tone === "ok" ? C.green : tone === "dim" ? C.white : C.amber;
  return (
    <View testID={testID} style={[{ backgroundColor: bg, borderRadius: desk ? 10 : radius.field, paddingVertical: desk ? 12 : 14, paddingHorizontal: desk ? 14 : 16 }, style]}>
      {lead ? <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: leadColor }]}>{lead}</Text> : null}
      {typeof children === "string" ? <Text style={[TYPE.textSm, { color: C.sand }]}>{children}</Text> : children}
    </View>
  );
}

// ---------------------------------------------------------------- fields

/** What a Labelled gives the Field inside it: its label, and the hint or error that describes it. */
export const FieldInfo = createContext<{ label: string; labelId: string; noteId?: string; error?: string } | null>(null);

/**
 * `.field` label (and hint): 14 sand above the control, 6 apart; an error turns the hint red. The Field inside is
 * named by the label (aria-labelledby on the web, the accessibility label on iOS and Android) and described by the
 * hint or error (aria-describedby); an error marks it invalid and is announced when it appears.
 */
export function Labelled({ label, hint, error, children, style, labelStyle }: {
  label: string; hint?: string; error?: string; children: React.ReactNode; style?: StyleProp<ViewStyle>; labelStyle?: StyleProp<TextStyle>;
}) {
  const [id] = useState(() => `field-${++seq}`);
  const note = error || hint;
  const required = label.endsWith(" *");
  // Web controls expose aria-required separately. Native controls speak the requirement in their name.
  const name = required && Platform.OS !== "web" ? label.slice(0, -2) + ", required" : label;
  return (
    <FieldInfo.Provider value={{ label: name, labelId: `${id}-label`, noteId: note ? `${id}-note` : undefined, error }}>
      <View style={[{ gap: 6, minWidth: 0 }, style]}>
        <Text nativeID={`${id}-label`} style={[TYPE.textSm, { color: C.sand }, labelStyle]}>
          {required ? <>{label.slice(0, -2)}<Text aria-hidden> *</Text></> : label}
        </Text>
        {children}
        {note ? (
          <Text nativeID={`${id}-note`} role={error ? "alert" : undefined} accessibilityLiveRegion={error ? "polite" : "none"}
            style={[TYPE.textSm, { color: error ? C.red : C.sand }]}>{note}</Text>
        ) : null}
      </View>
    </FieldInfo.Provider>
  );
}

type FieldProps = TextInputProps & {
  style?: StyleProp<TextStyle>;
  /** Reaches the input itself (React 19 passes `ref` as a prop; Field and PasswordField spread it on). */
  ref?: React.Ref<TextInput>;
  /** Invalid: the stroke turns red (`.input.bad`). */
  bad?: boolean;
  /** Money: an Antonio "R" before the value. */
  prefix?: string;
  /** As high as a small desktop button, for a field in a row of figures. */
  short?: boolean;
};

/** `.input`: 52 high (44 on desktop), ink fill, 1.5 mist stroke, 14 radius (10 on desktop); white stroke on focus. */
export function Field({ bad, prefix, short, style, onFocus, onBlur, ...props }: FieldProps) {
  const desk = useDesk();
  const info = useContext(FieldInfo);
  const [focus, setFocus] = useState(false);
  const invalid = !!(bad || info?.error);
  const box = [s.input, { minHeight: short ? 32 : desk ? 44 : 52, borderRadius: short ? 8 : desk ? 10 : radius.field, borderColor: invalid ? C.red : focus ? C.white : C.fog }];
  // The visible label names the field; a field given its own name keeps it (and never two names at once).
  const own = props.accessibilityLabel;
  const named = info ? (Platform.OS === "web"
    ? { "aria-labelledby": own ? undefined : info.labelId, "aria-describedby": info.noteId, "aria-invalid": invalid || undefined,
        "aria-required": info.label.endsWith(" *") || undefined }
    : { accessibilityLabel: own ?? info.label, accessibilityHint: info.error || undefined }) : {};
  const input = (
    <TextInput
      placeholderTextColor={C.dusk}
      {...named}
      {...webOnly(invalid && !info ? { "aria-invalid": true } : {})}
      {...props}
      onFocus={(e) => { setFocus(true); onFocus?.(e); }}
      onBlur={(e) => { setFocus(false); onBlur?.(e); }}
      style={[body(400), s.inputText, prefix ? { flex: 1, minWidth: 0, minHeight: short ? 29 : desk ? 41 : 49 } : box, webOnly({ outlineStyle: "none" }), style]}
    />
  );
  if (!prefix) return input;
  return (
    // The frame carries the focus ring (utils/focusFrame), not the bare input inside it.
    <View style={[box, s.prefixed]}>
      <Text style={[heading(400), { fontSize: short ? 16 : 24, lineHeight: short ? 20 : 28, color: C.sand, marginRight: 6 }]}>{prefix}</Text>
      {input}
    </View>
  );
}

/** A whole-rand amount. Typed or pasted cents show until the box is left; `onValue` never gets them (#1499). */
export function RandField({ value, onValue, onBlur, ...props }: Omit<FieldProps, "value" | "onChangeText"> & {
  value: number | null | undefined; onValue: (n: number | null) => void;
}) {
  const [typed, setTyped] = useState("");
  return <Field prefix="R" keyboardType="number-pad" {...props} value={value && parseRand(typed) === value ? typed : rands(value)}
    onChangeText={(t) => { setTyped(typedRand(t)); onValue(parseRand(t)); }} onBlur={(e) => { setTyped(""); onBlur?.(e); }} />;
}

/** A Field with the eye button: hidden until the person chooses to see what they typed. */
export function PasswordField({ testID, style, ...props }: FieldProps) {
  const [shown, setShown] = useState(false);
  return (
    <View style={{ justifyContent: "center" }}>
      <Field autoCapitalize="none" autoCorrect={false} {...props} secureTextEntry={!shown} testID={testID} style={[style, { paddingRight: 48 }]} />
      <Pressable onPress={() => setShown((v) => !v)} accessibilityRole="button"
        accessibilityLabel={shown ? "Hide password" : "Show password"} testID={testID ? `${testID}-toggle` : undefined}
        style={{ position: "absolute", right: 4, width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        <NavIcon name={shown ? "x" : "eye"} size={22} color={C.sand} />
      </Pressable>
    </View>
  );
}

// ---------------------------------------------------------------- surfaces and rows

/** `.lab`: a 14px sand label. Never a tracked-caps kicker. (`accent` and `size` are old props, ignored.) */
export function Label({ children, style }: { children: React.ReactNode; accent?: boolean; size?: number; style?: StyleProp<TextStyle> }) {
  return <Text style={[TYPE.textSm, { color: C.sand }, style]}>{children}</Text>;
}

/** A bordered ink block (desktop.css `.panel`); `selected` strokes it white on slate. Prefer Panel in new code. */
export function Card({ children, style, selected }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; selected?: boolean }) {
  return <View style={[s.block, selected && { borderColor: C.white, backgroundColor: C.slate }, style]}>{children}</View>;
}

type PanelProps = {
  title?: string;
  /** Beside the title, right-aligned: a link, a count, a tag. */
  right?: React.ReactNode;
  children?: React.ReactNode;
  /**
   * Desktop: the block takes the height left in its column and its content scrolls inside it (the fit-the-window rule).
   * The title stays put. Ignored on the phone, where the page scrolls.
   */
  scroll?: boolean;
  /** No surface of its own, e.g. inside a sheet or another block. */
  flat?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/**
 * `.panel`. Phone: a section opened by a mist hairline, no box. Desktop: its own bordered ink surface, 14 radius
 * (every desktop block has its own surface). Heads are Antonio 24 on the phone and 18 on desktop.
 */
export function Panel({ title, right, children, scroll, flat, style, testID }: PanelProps) {
  const desk = useDesk();
  const head = title || right ? (
    <View style={s.panelHead}>
      {title ? <Text style={[heading(600), { fontSize: desk ? 18 : 24, lineHeight: desk ? 21 : 26, color: C.white, flexShrink: 1 }]}>{title}</Text> : <View />}
      {right}
    </View>
  ) : null;
  const surface: StyleProp<ViewStyle> = flat ? { gap: 12 } : desk ? s.block : s.hairline;
  if (desk && scroll) {
    return (
      <View testID={testID} style={[surface, { flex: 1, minHeight: 0, paddingBottom: 0 }, style]}>
        {head}
        <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ gap: 12, paddingBottom: 12 }}>{children}</ScrollView>
      </View>
    );
  }
  return <View testID={testID} style={[surface, style]}>{head}{children}</View>;
}

/** `.rows`: a list on 1px mist hairlines (none under the last). */
export function Rows({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={style}>
      {items.map((child, i) => (
        <View key={i} style={i < items.length - 1 ? s.rowLine : null}>{child}</View>
      ))}
    </View>
  );
}

/** `.rows > li`: a key on the left (sand) and a value on the right, 14 apart; or any children. */
export function Row({ label, value, children, onPress, testID, compact }: {
  label?: React.ReactNode; value?: React.ReactNode; children?: React.ReactNode; onPress?: () => void; testID?: string; compact?: boolean;
}) {
  const inner = children ?? (
    <>
      {typeof label === "string" ? <Text style={[compact ? TYPE.textSm : TYPE.textMd, { color: C.sand, flexShrink: 1 }]}>{label}</Text> : label}
      {typeof value === "string" || typeof value === "number" ? <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white, fontVariant: ["tabular-nums"], flexShrink: 0 }, compact && s.rowValueCompact]}>{value}</Text> : value}
    </>
  );
  if (onPress) {
    return (
      <Pressable onPress={onPress} testID={testID} style={({ hovered }: any) => [s.row, compact && s.rowCompact, hovered && { opacity: 0.85 }]}>{inner}</Pressable>
    );
  }
  return <View style={[s.row, compact && s.rowCompact]} testID={testID}>{inner}</View>;
}

/** `.kv`: key and value pairs in two columns, a 14 sand key over a 16 value; `mono` values in tracked Antonio 18. */
export function KV({ items }: { items: [string, React.ReactNode, "mono"?][] }) {
  return (
    <View style={s.kv}>
      {items.map(([k, v, mono]) => (
        <View key={k} style={s.kvCell}>
          <Text style={[TYPE.textSm, { color: C.sand }]}>{k}</Text>
          {typeof v === "string" || typeof v === "number"
            ? <Text style={[mono ? [heading(400), { fontSize: 18, lineHeight: 24, letterSpacing: 1 }] : TYPE.textMd, { color: C.white, marginTop: 2 }]}>{v}</Text>
            : v}
        </View>
      ))}
    </View>
  );
}

/** `.sec`: a section head between blocks: Antonio 24 (18 on desktop), with an optional link on the right. */
export function Sec({ title, right, style }: { title: string; right?: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const desk = useDesk();
  return (
    <View style={[s.sec, { marginTop: desk ? 24 : 30, marginBottom: desk ? 10 : 12 }, style]}>
      <Text style={[heading(600), { fontSize: desk ? 18 : 24, lineHeight: desk ? 21 : 26, color: C.white }]}>{title}</Text>
      {right}
    </View>
  );
}

/** `.empty`: nothing to show, said in sand. Put a TextLink or Btn in `children` for the way out. */
export function Empty({ text, children, testID }: { text: string; children?: React.ReactNode; testID?: string }) {
  return (
    <View style={s.empty} testID={testID}>
      <Text style={[TYPE.textMd, { color: C.sand, textAlign: "center" }]}>{text}</Text>
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  btn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, borderWidth: 1, borderRadius: CONTROL.radius },
  graphite: { backgroundColor: CONTROL.surface, borderWidth: 1, borderColor: CONTROL.edge, borderRadius: CONTROL.radius },
  link: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 10, alignSelf: "flex-start" },
  linkText: { textDecorationLine: "underline", ...({ textUnderlineOffset: 4 } as object) },
  back: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 8, alignSelf: "flex-start" },
  backCompact: { paddingVertical: 1 },
  // Reserve space through five digits while loading, without announcing a false zero.
  chipCount: { minWidth: 54, fontSize: 14, lineHeight: 20, fontVariant: ["tabular-nums"] },
  chip: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderWidth: 1, borderColor: CONTROL.edge, borderRadius: CONTROL.radius, backgroundColor: CONTROL.surface },
  chipHover: { backgroundColor: CONTROL.hover },
  chips: { flexDirection: "row", gap: 8 },
  seg: { flexDirection: "row", flexWrap: "nowrap", gap: 6 },
  segOpt: { flex: 1, minWidth: 0, paddingHorizontal: 5 },
  toggle: { width: 52, height: 30, borderRadius: radius.pill, padding: 3, borderWidth: 1 },
  knob: { width: 22, height: 22, borderRadius: 11 },
  tabsbar: { flexDirection: "row", gap: 4, borderBottomWidth: 1, borderBottomColor: C.mist },
  tab: { paddingVertical: 12, paddingHorizontal: 14, borderBottomWidth: 2, flexShrink: 0 }, // no -1 overlap: the row clips (as the prototype's)
  mintBar: { borderRadius: 13, padding: 4, borderWidth: 1, borderColor: HOME.edge, gap: 4, backgroundColor: C.ink },
  mintTab: { flex: 1, minWidth: 0, padding: 6, alignItems: "center", justifyContent: "center", minHeight: 44,
    borderWidth: 1, borderColor: CONTROL.edge, borderRadius: CONTROL.radius, backgroundColor: CONTROL.surface },
  iconTab: { flex: 1, minWidth: 56, alignItems: "center", justifyContent: "center", minHeight: 54,
    borderRadius: 9, borderWidth: 1, borderColor: "transparent", paddingVertical: 5, gap: 4 },
  iconActive: { backgroundColor: HOME.tiles.get.inset, borderColor: HOME.actions.get.edge },
  segmented: { alignSelf: "flex-start", maxWidth: "100%", borderWidth: 1, borderColor: C.fog, borderRadius: 8, padding: 2, backgroundColor: C.slate, gap: 2 },
  segment: { minWidth: 96, flexShrink: 0, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 7, alignItems: "center", backgroundColor: CONTROL.surface },
  tag: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", paddingHorizontal: 10, borderRadius: radius.pill },
  tagWrap: { height: "auto", minHeight: 24, paddingVertical: 4, flexShrink: 1, borderRadius: radius.nav },
  tagWrapText: { flexShrink: 1 },
  tagLine: { borderWidth: 1.5, borderColor: C.mist },
  plate: { alignSelf: "flex-start", maxWidth: "100%", paddingTop: 1, paddingHorizontal: 1, paddingBottom: 2, borderWidth: 1,
    borderColor: C.fog, borderBottomColor: C.void, borderRadius: radius.plate + 1, backgroundColor: C.void },
  plateFace: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, paddingHorizontal: 4,
    borderWidth: 1, borderColor: C.sand, borderTopColor: C.white, borderBottomColor: C.dusk, borderRadius: radius.plate - 1, backgroundColor: C.paper },
  plateScrew: { width: 4, height: 4, borderRadius: 2, borderBottomWidth: 1, borderBottomColor: C.white, backgroundColor: C.fog },
  plateText: { ...heading(700), flexShrink: 1, letterSpacing: 0.8, color: C.ink, textShadowColor: C.white,
    textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 0 },
  input: { backgroundColor: C.ink, borderWidth: 1.5, paddingHorizontal: 14 },
  inputText: { fontSize: 16, color: C.white },
  prefixed: { flexDirection: "row", alignItems: "center" },
  block: { backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, paddingTop: 18, paddingHorizontal: 22, paddingBottom: 12, gap: 12 },
  hairline: { borderTopWidth: 1, borderTopColor: C.mist, paddingTop: 20, paddingBottom: 6, gap: 14 },
  panelHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12 },
  rowLine: { borderBottomWidth: 1, borderBottomColor: C.mist },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 14, paddingVertical: 14 },
  rowCompact: { gap: 8, paddingVertical: 7 },
  rowValueCompact: { fontSize: 14, lineHeight: 21, flexShrink: 1, textAlign: "right" },
  kv: { flexDirection: "row", flexWrap: "wrap", rowGap: 14, columnGap: 20 },
  kvCell: { width: "47%", flexGrow: 1, minWidth: 0 },
  sec: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 12 },
  empty: { paddingVertical: 40, paddingHorizontal: 12, alignItems: "center", gap: 12 },
});
