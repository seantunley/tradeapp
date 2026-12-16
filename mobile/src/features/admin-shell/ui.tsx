/**
 * Building blocks every admin cockpit screen shares, so the screens look and behave the same: one page header,
 * buttons, status badges, tabs, cards, sortable tables and empty states. Colours come from the cockpit palette.
 */
import React, { useMemo } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import ChevronsUpDown from "lucide-react-native/icons/chevrons-up-down";
import type { LucideIcon } from "lucide-react-native";
import { useCockpitColors, type CockpitPalette } from "@/src/theme/cockpit";

export const ICON_STROKE = 1.75;

function makeStyles(c: CockpitPalette) {
  return StyleSheet.create({
    header: { flexDirection: "row", alignItems: "center", gap: 16, marginBottom: 24, flexWrap: "wrap" },
    title: { color: c.text, fontSize: 30, fontWeight: "700", letterSpacing: -1 },
    description: { color: c.textSecondary, fontSize: 14, lineHeight: 20, marginTop: 4, maxWidth: 720 },
    actions: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", maxWidth: "100%" }, // wraps on a phone
    button: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 7,
      minHeight: 36,
      paddingHorizontal: 14,
      borderRadius: 8,
      borderWidth: 1,
    },
    buttonSmall: { minHeight: 30, paddingHorizontal: 10, gap: 6 },
    buttonText: { fontSize: 13, fontWeight: "600" },
    badge: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      alignSelf: "flex-start",
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 6,
    },
    badgeDot: { width: 6, height: 6, borderRadius: 3 },
    badgeText: { fontSize: 12, fontWeight: "600" },
    tabs: { flexDirection: "row", gap: 4, borderBottomWidth: 1, borderBottomColor: c.border, marginBottom: 16 },
    tab: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      paddingHorizontal: 4,
      paddingVertical: 10,
      marginRight: 16,
      borderBottomWidth: 2,
      borderBottomColor: "transparent",
      marginBottom: -1,
    },
    tabActive: { borderBottomColor: c.primary },
    tabText: { color: c.textSecondary, fontSize: 14, fontWeight: "500" },
    tabTextActive: { color: c.primary, fontWeight: "600" },
    count: {
      minWidth: 20,
      paddingHorizontal: 6,
      height: 18,
      borderRadius: 9,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: c.cardElev,
    },
    countText: { color: c.textSecondary, fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] },
    card: { backgroundColor: c.card, borderWidth: 1, borderColor: c.border, borderRadius: 16 },
    cardHead: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 12,
      paddingHorizontal: 18,
      paddingTop: 16,
      paddingBottom: 12,
    },
    cardTitle: { color: c.text, fontSize: 17, letterSpacing: -0.35, fontWeight: "700" },
    cardDescription: { color: c.textSecondary, fontSize: 13, lineHeight: 18, marginTop: 2 },
    cardBody: { paddingHorizontal: 18, paddingBottom: 16 },
    th: {
      backgroundColor: c.cardElev,
      flexDirection: "row",
      alignItems: "center",
      paddingVertical: 10,
      paddingHorizontal: 14,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    thText: { flexShrink: 1, color: c.textSecondary, fontSize: 12, fontWeight: "600" },
    tr: {
      flexDirection: "row",
      alignItems: "center",
      minHeight: 51,
      paddingHorizontal: 14,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    trHover: { backgroundColor: c.cardElev },
    trSelected: { backgroundColor: c.okBg },
    td: { color: c.text, fontSize: 14 },
    empty: { alignItems: "center", paddingVertical: 36, paddingHorizontal: 24, gap: 6 },
    emptyTitle: { color: c.text, fontSize: 15, fontWeight: "600", textAlign: "center" },
    emptyDetail: { color: c.textSecondary, fontSize: 13, lineHeight: 19, textAlign: "center", maxWidth: 440 },
    label: { color: c.textSecondary, fontSize: 12, fontWeight: "500" },
  });
}

export function useAdminUi() {
  const c = useCockpitColors();
  const s = useMemo(() => makeStyles(c), [c]);
  return { c, s };
}

export function BetaBadge() {
  const c = useCockpitColors();
  return (
    <View style={{ backgroundColor: c.infoBg, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5 }}>
      <Text style={{ color: c.info, fontWeight: "700", fontSize: 11, letterSpacing: 0.2 }}>Beta</Text>
    </View>
  );
}

/** The one header every cockpit screen uses: title, one-line description, actions on the right. */
export function PageHeader({
  title,
  beta,
  description,
  actions,
}: {
  title: string;
  beta?: boolean;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  const { s } = useAdminUi();
  return (
    <View style={s.header}>
      <View style={{ flex: 1, minWidth: 260 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <Text accessibilityRole="header" style={s.title}>{title}</Text>
          {beta ? <BetaBadge /> : null}
        </View>
        {description ? <Text style={s.description}>{description}</Text> : null}
      </View>
      {actions ? <View style={s.actions}>{actions}</View> : null}
    </View>
  );
}

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export function Button({
  label,
  icon: Icon,
  onPress,
  variant = "secondary",
  size = "default",
  disabled,
  loading,
  testID,
  accessibilityLabel,
}: {
  label?: string;
  icon?: LucideIcon;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: "default" | "small";
  disabled?: boolean;
  loading?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const { c, s } = useAdminUi();
  const look: Record<ButtonVariant, { bg: string; border: string; fg: string }> = {
    primary: { bg: c.primary, border: c.primary, fg: c.onPrimary },
    secondary: { bg: c.card, border: c.borderLight, fg: c.text },
    ghost: { bg: "transparent", border: "transparent", fg: c.text },
    danger: { bg: "transparent", border: c.danger, fg: c.danger },
  };
  const v = look[variant];
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled || !!loading }}
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        s.button,
        size === "small" && s.buttonSmall,
        { backgroundColor: v.bg, borderColor: v.border },
        hovered && variant !== "primary" && { backgroundColor: c.cardElev },
        (pressed || hovered) && variant === "primary" && { opacity: 0.88 },
        (disabled || loading) && { opacity: 0.45 },
        !label && { paddingHorizontal: size === "small" ? 7 : 9 },
      ]}
    >
      {loading ? (
        <TradeAppLoading size="small" color={v.fg} />
      ) : Icon ? (
        <Icon size={size === "small" ? 14 : 16} strokeWidth={ICON_STROKE} color={v.fg} />
      ) : null}
      {label ? <Text style={[s.buttonText, { color: v.fg }]}>{label}</Text> : null}
    </Pressable>
  );
}

export type Tone = "neutral" | "ok" | "warn" | "danger" | "info";

export function toneColors(c: CockpitPalette, tone: Tone) {
  switch (tone) {
    case "ok":
      return { fg: c.ok, bg: c.okBg };
    case "warn":
      return { fg: c.warn, bg: c.warnBg };
    case "danger":
      return { fg: c.danger, bg: c.dangerBg };
    case "info":
      return { fg: c.info, bg: c.infoBg };
    default:
      return { fg: c.textSecondary, bg: c.cardElev };
  }
}

/** A status label: colour and a dot, plus the word itself, so it never relies on colour alone. */
export function Badge({ label, tone = "neutral", testID }: { label: string; tone?: Tone; testID?: string }) {
  const { c, s } = useAdminUi();
  const t = toneColors(c, tone);
  return (
    <View testID={testID} style={[s.badge, { backgroundColor: t.bg }]}>
      <View style={[s.badgeDot, { backgroundColor: t.fg }]} />
      <Text style={[s.badgeText, { color: t.fg }]}>{label}</Text>
    </View>
  );
}

/** Underlined tabs for switching lists within a screen. */
export function Tabs<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string; count?: number; testID?: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const { c, s } = useAdminUi();
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} style={s.tabs}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={o.value}
            testID={o.testID}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            aria-selected={active}
            onPress={() => onChange(o.value)}
            style={[s.tab, active && s.tabActive]}
          >
            <Text style={[s.tabText, active && s.tabTextActive]}>{o.label}</Text>
            {o.count != null ? (
              <View style={[s.count, active && { backgroundColor: c.primary }]}>
                <Text style={[s.countText, active && { color: c.onPrimary }]}>{o.count}</Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function Card({
  title,
  description,
  actions,
  children,
  style,
  flush,
  testID,
}: {
  title?: string;
  description?: string;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** No inner padding: for tables and lists that run edge to edge. */
  flush?: boolean;
  testID?: string;
}) {
  const { s } = useAdminUi();
  return (
    <View testID={testID} style={[s.card, style]}>
      {title ? (
        <View style={s.cardHead}>
          <View style={{ flex: 1 }}>
            <Text accessibilityRole="header" style={s.cardTitle}>
              {title}
            </Text>
            {description ? <Text style={s.cardDescription}>{description}</Text> : null}
          </View>
          {actions}
        </View>
      ) : null}
      <View style={flush ? undefined : [s.cardBody, !title && { paddingTop: 16 }]}>{children}</View>
    </View>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  detail,
  action,
}: {
  icon: LucideIcon;
  title: string;
  detail?: string;
  action?: React.ReactNode;
}) {
  const { c, s } = useAdminUi();
  return (
    <View style={s.empty}>
      <Icon size={28} strokeWidth={1.5} color={c.textDisabled} />
      <Text style={s.emptyTitle}>{title}</Text>
      {detail ? <Text style={s.emptyDetail}>{detail}</Text> : null}
      {action ? <View style={{ marginTop: 8 }}>{action}</View> : null}
    </View>
  );
}

export type Column<Row> = {
  key: string;
  label: string;
  /** Relative width (flex). */
  flex?: number;
  width?: number;
  align?: "left" | "right";
  sortValue?: (row: Row) => string | number;
  render: (row: Row) => React.ReactNode;
};

export type Sort = { key: string; dir: "asc" | "desc" };

export function sortRows<Row>(rows: Row[], columns: Column<Row>[], sort: Sort | null): Row[] {
  const col = sort ? columns.find((c) => c.key === sort.key) : undefined;
  if (!sort || !col?.sortValue) return rows;
  const get = col.sortValue;
  return [...rows].sort((a, b) => {
    const x = get(a);
    const y = get(b);
    const cmp = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return sort.dir === "asc" ? cmp : -cmp;
  });
}

/** A table with sortable column headers. Clicking a header sorts by it; clicking again reverses. */
export function Table<Row>({
  columns,
  rows,
  rowKey,
  sort,
  onSort,
  onRowPress,
  selectedKey,
  rowTestID,
}: {
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  sort: Sort | null;
  onSort: (sort: Sort) => void;
  onRowPress?: (row: Row) => void;
  selectedKey?: string | null;
  rowTestID?: (row: Row) => string;
}) {
  const { c, s } = useAdminUi();
  const cell = (col: Column<Row>): ViewStyle => ({
    ...(col.width ? { width: col.width } : { flex: col.flex ?? 1 }),
    alignItems: col.align === "right" ? "flex-end" : "flex-start",
    paddingRight: 12,
    minWidth: 0,
  });
  return (
    <View>
      <View style={s.th}>
        {columns.map((col) => {
          const active = sort?.key === col.key;
          const Arrow = !active ? ChevronsUpDown : sort?.dir === "asc" ? ArrowUp : ArrowDown;
          const header = (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Text style={[s.thText, active && { color: c.text }]}>{col.label}</Text>
              {col.sortValue ? <Arrow size={12} strokeWidth={2} color={active ? c.text : c.textDisabled} /> : null}
            </View>
          );
          return (
            <View key={col.key} style={cell(col)}>
              {col.sortValue ? (
                <Pressable
                  accessibilityRole="button"
                  style={{ maxWidth: "100%" }}
                  accessibilityLabel={`Sort by ${col.label}`}
                  onPress={() => onSort({ key: col.key, dir: active && sort?.dir === "desc" ? "asc" : "desc" })}
                >
                  {header}
                </Pressable>
              ) : (
                header
              )}
            </View>
          );
        })}
      </View>
      {rows.map((row) => {
        const key = rowKey(row);
        const selected = selectedKey === key;
        const content = columns.map((col) => (
          <View key={col.key} style={cell(col)}>
            {col.render(row)}
          </View>
        ));
        return onRowPress ? (
          <Pressable
            key={key}
            testID={rowTestID?.(row)}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onPress={() => onRowPress(row)}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [
              s.tr,
              hovered && s.trHover,
              selected && s.trSelected,
            ]}
          >
            {selected ? (
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  top: 8,
                  bottom: 8,
                  width: 3,
                  borderRadius: 2,
                  backgroundColor: c.text,
                }}
              />
            ) : null}
            {content}
          </Pressable>
        ) : (
          <View key={key} testID={rowTestID?.(row)} style={s.tr}>
            {content}
          </View>
        );
      })}
    </View>
  );
}

/** "R 12 345,00" — the cockpit's one money format. */
export function formatRand(value: number | null | undefined, decimals = 0): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const sign = value < 0 ? "−" : "";
  return (
    sign +
    "R " +
    Math.abs(value).toLocaleString("en-ZA", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
  );
}

/**
 * The shared cockpit page frame uses the full available width. With `scroll` the
 * whole page scrolls; without it the screen manages its own scrolling (for lists that fill the height).
 */
export function AdminPage({
  children,
  scroll,
  testID,
}: {
  children: React.ReactNode;
  scroll?: boolean;
  testID?: string;
}) {
  const { c } = useAdminUi();
  const pad = Platform.OS === "web" ? 32 : 16;
  const inner = (
    <View style={{ width: "100%", flex: scroll ? undefined : 1 }}>{children}</View>
  );
  return scroll ? (
    <ScrollView
      testID={testID}
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ padding: pad, paddingBottom: 56 }}
    >
      {inner}
    </ScrollView>
  ) : (
    <View testID={testID} style={{ flex: 1, backgroundColor: c.bg, padding: pad, paddingBottom: 0 }}>
      {inner}
    </View>
  );
}

/** The current time, refreshed every `everyMs`, for "waiting 3 h" labels (keeps render pure). */
export function useNow(everyMs = 60000): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}
