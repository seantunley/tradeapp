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
import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import ChevronsUpDown from "lucide-react-native/icons/chevrons-up-down";

import { body } from "./fonts";
import { InfoTip } from "./InfoTip";
import type { TermTip } from "./keyTerms";
import { RiseGlow, type Amount } from "./Moving";
import { NavIcon } from "./NavIcon";
import { ScrollRegion } from "./ScrollRegion";
import { C, radius, vehicleColors } from "./tokens";

export type Col<T> = {
  key: string;
  label: string;
  /** An ⓘ beside the heading that explains the term (#726). */
  tip?: TermTip;
  /** A fixed width; otherwise the column takes `flex` shares (1 by default) of what is left. */
  width?: number;
  flex?: number;
  /** Minimum content width for a flexible column. */
  minWidth?: number;
  align?: "left" | "center" | "right";
  sortValue?: (row: T) => SortValue;
  render: (row: T) => React.ReactNode;
};

type SortValue = string | number | boolean | null | undefined;
export type TableSort = { key: string; dir: 1 | -1 };
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export const sortDate = (value?: string | null) => value ? Date.parse(value) : null;

export function nextTableSort(sort: TableSort | undefined, key: string): TableSort {
  return { key, dir: sort?.key === key && sort.dir === 1 ? -1 : 1 };
}

export function sortTableRows<T>(rows: T[], getValue: ((row: T) => SortValue) | undefined, dir: TableSort["dir"] = 1): T[] {
  if (!getValue) return rows;
  const missing = (value: SortValue) => value == null || value === "" || Number.isNaN(value);
  return rows.map(row => ({ row, value: getValue(row) })).sort((a, b) => {
    const left = a.value;
    const right = b.value;
    if (missing(left) || missing(right)) return Number(missing(left)) - Number(missing(right));
    const order = typeof left === "string" || typeof right === "string"
      ? collator.compare(String(left), String(right)) : Number(left) - Number(right);
    return order * dir;
  }).map(({ row }) => row);
}

type Props<T> = {
  onEnd?: () => void;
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
  /** More room for tables with larger vehicle previews and figures. */
  spacious?: boolean;
  /** Landscape vehicle rows with full-height sortable headings. */
  vehicleRows?: boolean;
  /** Controlled sorting for screens that share their order with another view. */
  sort?: TableSort;
  onSort?: (key: string) => void;
  defaultSort?: TableSort;
  initialFocusId?: string;
  /** The row whose details stand beside the table. Without it, the row last focused is marked. */
  selected?: string;
  /** The amount whose rise lights up its row (Moving). */
  glow?: (row: T) => Amount;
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


export function TableHeading({ label, tip, align, style, textStyle, dir, onSort, buttonStyle, testID, buttonID }: {
  label: string; tip?: TermTip; align?: Col<unknown>["align"]; style?: StyleProp<ViewStyle>;
  textStyle: React.ComponentProps<typeof Text>["style"]; dir?: TableSort["dir"];
  onSort?: () => void; buttonStyle?: StyleProp<ViewStyle>; testID?: string; buttonID?: string;
}) {
  const heading = (
    <>
      {onSort ? (
        <Pressable role="button" onPress={onSort} testID={buttonID}
          style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [s.sortBtn, buttonStyle, align === "right" && s.sortRight, align === "center" && s.sortCenter,
            (hovered || pressed) && s.sortHover]}>
          <Text style={[textStyle, s.sortLabel, align && { textAlign: align }, dir && s.sortActive]}>{label}</Text>
          <View style={s.sortIcon} aria-hidden testID={testID ? `${testID}-indicator` : undefined}>
            {dir ? <NavIcon name={dir === 1 ? "up" : "downArrow"} size={12} color={C.white} /> : <ChevronsUpDown size={12} strokeWidth={2.75} color={C.paper} />}
          </View>
        </Pressable>
      ) : <Text style={textStyle}>{label}</Text>}
    </>
  );
  return (
    <View role="columnheader" style={style} testID={testID}
      {...({ "aria-sort": dir === 1 ? "ascending" : dir === -1 ? "descending" : onSort ? "none" : undefined } as object)}>
      {tip ? <View style={[s.tipRow, align === "right" && s.sortRight, align === "center" && s.sortCenter]}>{heading}<View style={s.tipIcon}><InfoTip {...tip} below /></View></View> : heading}
    </View>
  );
}

function tableLayout<T>(columns: Col<T>[], flat?: boolean, spacious?: boolean, vehicleRows?: boolean) {
  const scrollAcross = columns.some(c => c.minWidth != null);
  const gutter = vehicleRows ? 6 : scrollAcross ? 7 : spacious ? 10 : 8;
  const edge = vehicleRows ? 10 : spacious ? 18 : 14;
  const pad = (i: number) => ({
    paddingLeft: i === 0 ? (flat ? 0 : edge) : gutter,
    paddingRight: i === columns.length - 1 ? (flat ? 0 : edge) : gutter,
  });
  const cell = (c: Col<T>, i: number, heading = false): ViewStyle => {
    const padding = pad(i);
    const horizontal = padding.paddingLeft + padding.paddingRight;
    return {
      ...(c.width ? { width: c.width + horizontal } : { flex: c.flex ?? 1, minWidth: c.minWidth ? c.minWidth + horizontal : 0 }),
      // The vehicle sort button owns its padding so the entire heading responds to clicks.
      ...(!(heading && vehicleRows) && padding),
      alignItems: c.align === "center" ? "center" : c.align === "right" ? "flex-end" : "flex-start",
    };
  };

  const bodyCell = [s.td, spacious && s.tdSpacious, vehicleRows && s.vehicleCell];
  const bodyText = [s.tdText, spacious && s.tdTextSpacious, vehicleRows && s.vehicleText];
  const minTableWidth = columns.reduce((width, c, i) => {
    const padding = pad(i);
    return width + (c.width ?? c.minWidth ?? 0) + padding.paddingLeft + padding.paddingRight;
  }, 0);

  const cells = columns.map((column, i) => [cell(column, i), bodyCell]);
  return { cell, pad, cells, bodyText, minTableWidth, scrollAcross };
}

type RowProps<T> = Pick<Props<T>, "columns" | "onOpen" | "expand" | "testID" | "flat" | "vehicleRows" | "glow"> & {
  k: string; r: T; on: boolean; tabStop: boolean; last: boolean;
  els: React.RefObject<Map<string, unknown>>; setSel: (key: string) => void;
  layout: ReturnType<typeof tableLayout<T>>;
};

// Moving focus changes only the old and new row. Keep column renderers and
// callbacks in the comparison so a refresh or new action is never hidden.
function TableRow<T>({ k, r, on, tabStop, last, columns, layout, els, setSel,
  onOpen, expand, testID, flat, vehicleRows, glow }: RowProps<T>) {
  const open = expand?.(r) ?? null;
  return (
    <>
      <Pressable ref={(el) => { if (el) els.current.set(k, el); else els.current.delete(k); }}
        role="row" {...(Platform.OS === "web" ? { tabIndex: tabStop ? 0 : -1 } : {})} accessibilityState={{ selected: on, ...(expand ? { expanded: !!open } : {}) }}
        aria-selected={on} {...(expand ? { "aria-expanded": !!open } : {})}
        onFocus={() => setSel(k)} onPress={onOpen ? () => { setSel(k); onOpen(r); } : undefined}
        testID={testID ? `${testID}-row-${k}` : undefined}
        style={({ hovered }: any) => [s.tr, !last && s.line, vehicleRows && s.vehicleRow,
          hovered || on || open ? { backgroundColor: C.slate } : vehicleRows && s.vehicleSurface,
          vehicleRows && on && s.focused, !!open && s.expandedRow]}>
        {columns.map((c, j) => (
          <View key={c.key} style={layout.cells[j]} role="cell">
            {vehicleRows && j > 0 ? <View pointerEvents="none" style={s.divider} /> : null}
            {(() => { const v = c.render(r); return typeof v === "string" || typeof v === "number" ? <Text style={layout.bodyText}>{v}</Text> : v; })()}
          </View>
        ))}
        {glow ? <RiseGlow amount={glow(r)} /> : null}
      </Pressable>
      {open ? (
        <View role="row" style={[s.xrow, !last && s.line, flat && { paddingHorizontal: 0 }]} testID={testID ? `${testID}-open-${k}` : undefined}>
          <View role="cell" style={{ flex: 1, minWidth: 0 }}>{open}</View>
        </View>
      ) : null}
    </>
  );
}

const BodyRow = React.memo(TableRow) as typeof TableRow;

export function DTable<T>({ columns, rows: incomingRows, rowKey, onOpen, onEnd, label, empty, expand, flat, spacious, vehicleRows, sort, onSort, defaultSort, initialFocusId, selected, glow, style, testID }: Props<T>) {
  const [localSort, setLocalSort] = useState(defaultSort);
  const activeSort = onSort ? sort : localSort;
  const rows = onSort ? incomingRows : sortTableRows(incomingRows, columns.find(c => c.key === activeSort?.key)?.sortValue, activeSort?.dir);
  const keys = rows.map(rowKey);
  const [sel, setSel] = useState<string | null>(initialFocusId ?? null);
  if (sel != null && !keys.includes(sel)) setSel(null); // the selected row went away: no selection left behind
  const els = useRef(new Map<string, unknown>());
  useEffect(() => {
    if (!initialFocusId) return;
    const frame = requestAnimationFrame(() => (els.current.get(initialFocusId) as { focus?: () => void } | undefined)?.focus?.());
    return () => cancelAnimationFrame(frame);
  }, [initialFocusId]);
  const tabStop = sel ?? (selected && keys.includes(selected) ? selected : keys[0]);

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

  const layout = React.useMemo(() => tableLayout(columns, flat, spacious, vehicleRows),
    [columns, flat, spacious, vehicleRows]);
  const { cell, pad, minTableWidth, scrollAcross } = layout;
  const headCell = [s.th, spacious && s.thSpacious, vehicleRows && s.vehicleHeading];
  const headText = [body(spacious || vehicleRows ? 600 : 500), s.thText, spacious && s.thTextSpacious, vehicleRows && s.vehicleText];
  const table = (
    <>
      <View role="rowgroup" style={s.header}>
        <View style={[s.head, !flat && { backgroundColor: expand ? C.slate : C.head }, vehicleRows && s.vehicleHead]} role="row">
          {columns.map((c, i) => (
            <TableHeading key={c.key} label={c.label} tip={c.tip} align={c.align} style={[cell(c, i, true), headCell]} textStyle={headText}
              buttonStyle={vehicleRows && [s.vehicleSort, i === 0 && { paddingLeft: pad(i).paddingLeft }]}
              dir={activeSort?.key === c.key ? activeSort.dir : undefined}
              onSort={c.label && (onSort || c.sortValue) ? () => onSort ? onSort(c.key) : setLocalSort(previous => nextTableSort(previous, c.key)) : undefined}
              testID={testID ? `${testID}-head-${c.key}` : undefined} buttonID={testID ? `${testID}-sort-${c.key}` : undefined} />
          ))}
        </View>
      </View>
      <ScrollRegion onEnd={onEnd} style={s.body} role="rowgroup" testID={testID ? `${testID}-scroll` : undefined}>
        {rows.length ? rows.map((r, i) => (
          <BodyRow key={keys[i]} k={keys[i]} r={r} columns={columns} layout={layout} els={els} setSel={setSel}
            tabStop={keys[i] === tabStop} on={keys[i] === (selected ?? sel)} last={i === rows.length - 1}
            flat={flat} vehicleRows={vehicleRows} expand={expand} onOpen={onOpen} glow={glow} testID={testID} />
        )) : empty}
      </ScrollRegion>
    </>
  );

  return (
    <View style={[flat ? s.flat : s.block, vehicleRows && s.vehicleBlock, style]} testID={testID} role="table" accessibilityLabel={label} {...({ onKeyDown } as object)}>
      {scrollAcross ? (
        <ScrollRegion horizontal style={s.body} contentContainerStyle={{ width: "100%", minWidth: minTableWidth }}
          testID={testID ? `${testID}-columns` : undefined}>
          <View style={s.tableColumns}>{table}</View>
        </ScrollRegion>
      ) : table}
    </View>
  );
}

const s = StyleSheet.create({
  block: { flex: 1, minHeight: 0, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, overflow: "hidden" },
  vehicleBlock: { borderColor: vehicleColors.border, backgroundColor: vehicleColors.base },
  vehicleHead: { backgroundColor: vehicleColors.header, borderBottomColor: vehicleColors.border,
    ...(Platform.OS === "web" && { backgroundImage: vehicleColors.headGradient }) },
  vehicleHeading: { paddingVertical: 0, minHeight: 43, justifyContent: "center" },
  vehicleSort: { flexGrow: 1, gap: 2, paddingHorizontal: 3 },
  vehicleText: { fontSize: 13, lineHeight: 19, color: C.white },
  vehicleCell: { paddingVertical: 8, alignSelf: "stretch" },
  vehicleRow: { borderBottomColor: vehicleColors.rowLine },
  vehicleSurface: { backgroundColor: vehicleColors.surface,
    ...(Platform.OS === "web" && { backgroundImage: vehicleColors.rowGradient }) },
  focused: { outlineStyle: "solid", outlineWidth: 1, outlineColor: C.green, outlineOffset: -1 },
  divider: { position: "absolute", left: 0, top: "20%", bottom: "20%", width: 1, backgroundColor: vehicleColors.divider },
  flat: { flex: 1, minHeight: 0 },
  // Above the rows, so a heading's ⓘ tooltip (#726) opens over them, not under them.
  header: { flexShrink: 0, zIndex: 3 },
  head: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: C.mist },
  th: { paddingVertical: 8, justifyContent: "flex-end" },
  thText: { fontSize: 12, lineHeight: 18, color: C.sand },
  thSpacious: { paddingVertical: 12 },
  thTextSpacious: { fontSize: 14, lineHeight: 20, color: C.paper },
  tipRow: { flexDirection: "row", alignItems: "center", zIndex: 2 },
  // The ⓘ's own padding (a bigger target) taken back, so the heading keeps its height and the ⓘ sits by its label.
  tipIcon: { marginVertical: -6, marginLeft: -4, marginRight: -6 },
  sortBtn: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "stretch" },
  sortHover: { backgroundColor: C.wash },
  sortRight: { justifyContent: "flex-end" },
  sortCenter: { justifyContent: "center" },
  sortLabel: { flexShrink: 1 },
  sortIcon: { flexShrink: 0 },
  sortActive: { color: C.white },
  body: { flex: 1, minHeight: 0 },
  tableColumns: { flex: 1, minHeight: 0 },
  tr: { flexDirection: "row", alignItems: "center" },
  xrow: { flexDirection: "row", paddingHorizontal: 7, paddingTop: 6, paddingBottom: 8, backgroundColor: C.head },
  line: { borderBottomWidth: 1, borderBottomColor: C.mist },
  td: { paddingVertical: 10, justifyContent: "center" },
  tdText: { ...body(400), fontSize: 14, lineHeight: 21, color: C.white },
  tdSpacious: { paddingVertical: 16 },
  tdTextSpacious: { fontSize: 16, lineHeight: 24 },
  expandedRow: { backgroundColor: C.greenTint, borderBottomColor: C.green, outlineStyle: "solid", outlineWidth: 1, outlineColor: C.green, outlineOffset: -1, borderTopLeftRadius: 6, borderTopRightRadius: 6 },
});
