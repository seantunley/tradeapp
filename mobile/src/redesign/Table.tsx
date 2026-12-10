/**
 * The desktop table (desktop.css `.dtab`, `.tscroll`): its own bordered ink block, a #0F1013 head that stays put while
 * the rows scroll inside the block, 14px text, rows on mist hairlines, slate on hover and on the selected row.
 *
 * Keyboard (web): the rows are one Tab stop (roving focus). With a row focused, J/K or the arrow keys move to the next
 * or previous row, and Enter or Space opens it. Keys only act on this table's own focused row, so typing
 * in a field, a focused button inside a row, an open dialog or another table never moves it. The selection follows a
 * row's key, so it survives filtering and re-ordering, and clears when that row goes. A button inside a row acts on
 * its own: it never opens the row. Phone screens list rows instead.
 */
import React, { useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { body } from "./fonts";
import { NavIcon } from "./NavIcon";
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
  /** A row was clicked, or Enter pressed on it. */
  onOpen?: (row: T) => void;
  /** What the table lists, for screen readers ("Cars to do"). */
  label: string;
  /** Shown in place of the rows when there are none. */
  empty?: React.ReactNode;
  /** A row opened in place (`.xrow`): what shows under it, or null while it is shut. The row says it is expanded. */
  expand?: (row: T) => React.ReactNode;
  /** Inside a Panel: no surface of its own and no side padding (`:is(.dh-block,.panel) .dtab`). */
  flat?: boolean;
  compact?: boolean;
  /** Sortable heads (prototype `.give-desk th button`): every labelled column's head is a button; the sorted one says
   * its order (aria-sort) and shows an arrow, in white (desktop.css). `dir` 1 is ascending. */
  sort?: { key: string; dir: 1 | -1 };
  onSort?: (key: string) => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

const DOWN = new Set(["j", "J", "ArrowDown"]);
const UP = new Set(["k", "K", "ArrowUp"]);

/**
 * The row a key moves to from the focused row `from`, or null when the key isn't a row key or there is nowhere to go.
 * `from` is null when the event didn't come from one of this table's rows (a field, a button, a dialog, another table).
 */
export function stepRow(keys: string[], from: string | null, e: { key: string; defaultPrevented?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): string | null {
  if (from == null || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return null;
  const step = DOWN.has(e.key) ? 1 : UP.has(e.key) ? -1 : 0;
  const at = keys.indexOf(from);
  if (!step || at < 0) return null;
  const to = keys[Math.max(0, Math.min(keys.length - 1, at + step))];
  return to === from ? null : to;
}


export function DTable<T>({ columns, rows, rowKey, onOpen, label, empty, expand, flat, compact, sort, onSort, style, testID }: Props<T>) {
  const keys = rows.map(rowKey);
  const [sel, setSel] = useState<string | null>(null);
  if (sel != null && !keys.includes(sel)) setSel(null); // the selected row went away: no selection left behind
  const els = useRef(new Map<string, unknown>());
  const tabStop = sel ?? keys[0];

  const onKeyDown = (e: { key: string; target: unknown; defaultPrevented: boolean; preventDefault: () => void }) => {
    let from: string | null = null;
    els.current.forEach((el, k) => { if (el === e.target) from = k; });
    if (from != null && e.key === " " && onOpen && !e.defaultPrevented) { // Space opens the focused row, as Enter does
      e.preventDefault();
      const row = rows[keys.indexOf(from)];
      if (row) onOpen(row);
      return;
    }
    const to = stepRow(keys, from, e);
    if (to == null) return;
    e.preventDefault();
    setSel(to);
    (els.current.get(to) as { focus?: () => void } | undefined)?.focus?.();
  };

  const pad = (i: number) => ({
    paddingLeft: i === 0 ? (flat ? 0 : 14) : 8,
    paddingRight: i === columns.length - 1 ? (flat ? 0 : 14) : 8,
  });
  const cell = (c: Col<T>, i: number): ViewStyle => ({
    ...(c.width ? { width: c.width + pad(i).paddingLeft + pad(i).paddingRight } : { flex: c.flex ?? 1, minWidth: 0 }),
    ...pad(i),
    alignItems: c.align === "right" ? "flex-end" : "flex-start",
  });

  return (
    <View style={[flat ? s.flat : s.block, style]} testID={testID} role="table" accessibilityLabel={label} {...({ onKeyDown } as object)}>
      <View role="rowgroup">
        <View style={[s.head, !flat && { backgroundColor: compact ? C.slate : C.head }]} role="row">
          {columns.map((c, i) => {
            const on = sort?.key === c.key;
            if (!onSort || !c.label) {
              return (
                <View key={c.key} style={[cell(c, i), s.th, compact && s.thCompact]} role="columnheader">
                  <Text style={[body(500), s.thText]}>{c.label}</Text>
                </View>
              );
            }
            return (
              <View key={c.key} style={[cell(c, i), s.th, compact && s.thCompact]} role="columnheader" {...({ "aria-sort": on ? (sort!.dir === 1 ? "ascending" : "descending") : "none" } as object)}
                testID={testID ? `${testID}-head-${c.key}` : undefined}>
                <Pressable role="button" onPress={() => onSort(c.key)} testID={testID ? `${testID}-sort-${c.key}` : undefined}
                  style={[s.sortBtn, c.align === "right" && { justifyContent: "flex-end" }]}>
                  <Text style={[body(500), s.thText, on && { color: C.white }]}>{c.label}</Text>
                  {on ? <NavIcon name={compact ? (sort!.dir === 1 ? "downArrow" : "up") : (sort!.dir === 1 ? "chevUp" : "down")} size={compact ? 13 : 16} color={C.white} /> : null}
                </Pressable>
              </View>
            );
          })}
        </View>
      </View>
      <ScrollView style={s.body} role="rowgroup">
        {rows.length ? rows.map((r, i) => {
          const k = keys[i];
          const on = k === sel;
          const open = expand?.(r) ?? null;
          const last = i === rows.length - 1;
          return (
            <React.Fragment key={k}>
              <Pressable ref={(el) => { if (el) els.current.set(k, el); else els.current.delete(k); }}
                role="row" {...(Platform.OS === "web" ? { tabIndex: k === tabStop ? 0 : -1 } : {})} accessibilityState={{ selected: on, ...(expand ? { expanded: !!open } : {}) }}
                aria-selected={on} {...(expand ? { "aria-expanded": !!open } : {})}
                onFocus={() => setSel(k)} onPress={onOpen ? () => { setSel(k); onOpen(r); } : undefined}
                testID={testID ? `${testID}-row-${k}` : undefined}
                style={({ hovered }: any) => [s.tr, !last && s.line, (hovered || on || open) && { backgroundColor: C.slate }, compact && !!open && s.openCompact]}>
                {columns.map((c, j) => (
                  <View key={c.key} style={[cell(c, j), s.td, compact && s.tdCompact]} role="cell">
                    {(() => { const v = c.render(r); return typeof v === "string" || typeof v === "number" ? <Text style={[s.tdText, compact && s.tdTextCompact]}>{v}</Text> : v; })()}
                  </View>
                ))}
              </Pressable>
              {open ? (
                <View role="row" style={[s.xrow, !last && s.line, { paddingHorizontal: flat ? 0 : 22 }, compact && s.xrowCompact]} testID={testID ? `${testID}-open-${k}` : undefined}>
                  <View role="cell" style={{ flex: 1, minWidth: 0 }}>{open}</View>
                </View>
              ) : null}
            </React.Fragment>
          );
        }) : empty}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  block: { flex: 1, minHeight: 0, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, overflow: "hidden" },
  flat: { flex: 1, minHeight: 0 },
  head: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: C.mist },
  th: { paddingVertical: 8, justifyContent: "flex-end" },
  thCompact: { paddingVertical: 6 },
  thText: { fontSize: 12, lineHeight: 18, color: C.sand },
  sortBtn: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "stretch" },
  body: { flex: 1, minHeight: 0 },
  tr: { flexDirection: "row", alignItems: "center" },
  xrow: { flexDirection: "row", paddingTop: 18, paddingBottom: 22, backgroundColor: "#16181D" }, // desktop.css `.give-desk .xrow td`
  line: { borderBottomWidth: 1, borderBottomColor: C.mist },
  td: { paddingVertical: 10, justifyContent: "center" },
  tdText: { ...body(400), fontSize: 14, lineHeight: 21, color: C.white },
  tdCompact: { paddingVertical: 5 },
  tdTextCompact: { fontSize: 13, lineHeight: 17 },
  openCompact: { backgroundColor: C.greenTint, borderBottomColor: C.green, outlineStyle: "solid", outlineWidth: 1, outlineColor: C.green, outlineOffset: -1, borderTopLeftRadius: 6, borderTopRightRadius: 6 },
  xrowCompact: { paddingHorizontal: 7, paddingTop: 6, paddingBottom: 8, backgroundColor: C.head },
});
