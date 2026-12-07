/**
 * The desktop table (desktop.css `.dtab`, `.tscroll`): its own bordered ink block, a #0F1013 head that stays put while
 * the rows scroll inside the block, 14px text, rows on mist hairlines, slate on hover and on the selected row.
 * J and K move the selection, Enter opens it (web, while no field has the focus). Phone screens list rows instead.
 */
import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { body } from "./fonts";
import { C, radius } from "./tokens";

export type Col<T> = {
  key: string;
  label: string;
  /** A fixed width; otherwise the column takes `flex` shares (1 by default) of what is left. */
  width?: number;
  flex?: number;
  align?: "left" | "right";
  render: (row: T) => React.ReactNode;
};

type Props<T> = {
  columns: Col<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** A row was clicked, or Enter pressed on the selected row. */
  onOpen?: (row: T) => void;
  /** J/K row keys. On by default; only one table on a page should have them. */
  keys?: boolean;
  /** Shown in place of the rows when there are none. */
  empty?: React.ReactNode;
  /** Inside a Panel: no surface of its own and no side padding (`:is(.dh-block,.panel) .dtab`). */
  flat?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

const typing = () => {
  const el = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

export function DTable<T>({ columns, rows, rowKey, onOpen, keys = true, empty, flat, style, testID }: Props<T>) {
  const [sel, setSel] = useState(-1);
  const refs = useRef<(View | null)[]>([]);
  const state = useRef({ rows, sel, onOpen });
  useEffect(() => { state.current = { rows, sel, onOpen }; });

  useEffect(() => {
    if (!keys || Platform.OS !== "web" || typeof document === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing()) return;
      const { rows: list, sel: i, onOpen: open } = state.current;
      if (!list.length) return;
      const k = e.key.toLowerCase();
      if (k === "j" || k === "k") {
        const next = Math.max(0, Math.min(list.length - 1, i + (k === "j" ? 1 : -1)));
        setSel(next);
        (refs.current[next] as unknown as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
        e.preventDefault();
      } else if (k === "enter" && i >= 0 && list[i]) {
        open?.(list[i]);
        e.preventDefault();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [keys]);

  const pad = (i: number) => ({
    paddingLeft: i === 0 ? (flat ? 0 : 22) : 12,
    paddingRight: i === columns.length - 1 ? (flat ? 0 : 22) : 12,
  });
  const cell = (c: Col<T>, i: number): ViewStyle => ({
    ...(c.width ? { width: c.width + pad(i).paddingLeft + pad(i).paddingRight } : { flex: c.flex ?? 1, minWidth: 0 }),
    ...pad(i),
    alignItems: c.align === "right" ? "flex-end" : "flex-start",
  });

  return (
    <View style={[flat ? s.flat : s.block, style]} testID={testID}>
      <View style={[s.head, !flat && { backgroundColor: C.head }]} accessibilityRole={"row" as never}>
        {columns.map((c, i) => (
          <View key={c.key} style={[cell(c, i), s.th]}>
            <Text style={[body(500), s.thText]}>{c.label}</Text>
          </View>
        ))}
      </View>
      <ScrollView style={s.body}>
        {rows.length ? rows.map((r, i) => (
          <Pressable key={rowKey(r)} ref={(el) => { refs.current[i] = el; }} onPress={onOpen ? () => { setSel(i); onOpen(r); } : undefined}
            testID={testID ? `${testID}-row-${rowKey(r)}` : undefined}
            style={({ hovered }: any) => [s.tr, i < rows.length - 1 && s.line, (hovered || i === sel) && { backgroundColor: C.slate }]}>
            {columns.map((c, j) => (
              <View key={c.key} style={[cell(c, j), s.td]}>
                {(() => { const v = c.render(r); return typeof v === "string" || typeof v === "number" ? <Text style={s.tdText}>{v}</Text> : v; })()}
              </View>
            ))}
          </Pressable>
        )) : empty}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  block: { flex: 1, minHeight: 0, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, overflow: "hidden" },
  flat: { flex: 1, minHeight: 0 },
  head: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: C.mist },
  th: { paddingVertical: 8, justifyContent: "flex-end" },
  thText: { fontSize: 14, lineHeight: 21, color: C.sand },
  body: { flex: 1, minHeight: 0 },
  tr: { flexDirection: "row", alignItems: "center" },
  line: { borderBottomWidth: 1, borderBottomColor: C.mist },
  td: { paddingVertical: 10, justifyContent: "center" },
  tdText: { ...body(400), fontSize: 14, lineHeight: 21, color: C.white },
});
