import React, { useMemo, useState } from "react";
import { PanResponder, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { body } from "../fonts";
import { C } from "../tokens";
import { matchMakes, type Picks } from "./picks";
import { PickBubbles } from "./PickBubbles";

// Target a larger bubble on tablets and desktops. Bound the animated collision work on very large screens.
export function makeGrid(width: number, height: number) {
  const pitch = width >= 560 ? 104 : 80;
  const columns = Math.max(1, Math.min(10, Math.floor(width / pitch)));
  const rows = Math.max(1, Math.min(Math.floor(32 / columns), Math.floor(height / pitch)));
  return { columns, pageSize: rows * columns };
}

const horizontal = (dx: number, dy: number) => Math.abs(dx) > Math.max(7, 2 * Math.abs(dy));
export function swipePage(page: number, last: number, dx: number, dy: number) {
  if (!horizontal(dx, dy) || Math.abs(dx) < 38) return page;
  return Math.min(last, Math.max(0, page + (dx < 0 ? 1 : -1)));
}

function pageResponder(last: number, pageSize: number, setAnchor: React.Dispatch<React.SetStateAction<number>>) {
  // PanResponder resets dx/dy on grant. Include the first movement for quick flicks.
  let initialX = 0, initialY = 0;
  return PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => {
      if (!last || g.numberActiveTouches !== 1 || !horizontal(g.dx, g.dy)) return false;
      initialX = g.dx;
      initialY = g.dy;
      return true;
    },
    onPanResponderRelease: (_, g) => {
      const dx = initialX + g.dx, dy = initialY + g.dy;
      setAnchor(index => swipePage(Math.floor(index / pageSize), last, dx, dy) * pageSize);
    },
  });
}

export function MakePicker({ makes, picks, onPick }: {
  makes: string[]; picks: Picks; onPick: (key: string, pass: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  // Retain the current make when rotating or resizing, even when the page size changes.
  const [anchor, setAnchor] = useState(0);
  const [{ columns, pageSize }, setGrid] = useState(() => makeGrid(320, 325));
  const results = useMemo(() => matchMakes(makes, query), [makes, query]);
  const touch = Platform.OS !== "web" || (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0);
  const page = Math.floor(anchor / pageSize);
  const start = page * pageSize;
  const names = useMemo(() => results.slice(start, start + pageSize), [results, start, pageSize]);
  const last = Math.max(0, Math.ceil(results.length / pageSize) - 1);
  const search = (value: string) => { setQuery(value); setAnchor(0); };
  // Claim horizontal movement before a sphere starts dragging at 9 px. Other angles still drag.
  const swipe = useMemo(() => pageResponder(last, pageSize, setAnchor), [last, pageSize]);
  return <>
    <View style={s.search}>
      <TextInput accessibilityLabel="Search makes" placeholder="Search all makes" placeholderTextColor={C.paper}
        value={query} onChangeText={search} autoCorrect={false} autoCapitalize="none" style={[s.text, { flex: 1, height: 44 }]} />
      {query ? <Pressable accessibilityRole="button" onPress={() => search("")} style={s.action}>
        <Text style={s.link}>Clear</Text></Pressable> : null}
    </View>
    {results.length ? <View {...swipe.panHandlers} style={s.pages}>
      <PickBubbles step={0} columns={columns} names={names} picks={picks} onPick={onPick}
        onArea={(w, h) => setGrid(makeGrid(w, h))} />
      <View style={s.pager}>
        <Pressable accessibilityRole="button" disabled={!page} onPress={() => setAnchor(start - pageSize)} style={s.action}>
          <Text style={[s.link, !page && s.dim]}>‹ Prev</Text>
        </Pressable>
        <View style={s.range}>
          {last > 0 && touch ? <Text aria-hidden style={s.text}>Swipe · </Text> : null}
          <Text accessibilityLiveRegion="polite" style={s.text}>{start + 1}–{start + names.length} of {results.length}</Text>
        </View>
        <Pressable accessibilityRole="button" disabled={page === last} onPress={() => setAnchor(start + pageSize)} style={s.action}>
          <Text style={[s.link, page === last && s.dim]}>More ›</Text>
        </Pressable>
      </View>
    </View> : <Text style={[s.text, { paddingVertical: 28 }]}>{makes.length ? "No matching makes. Try another spelling." : "No makes available."}</Text>}
  </>;
}

const s = StyleSheet.create({
  search: { flexDirection: "row", alignItems: "center", backgroundColor: C.slate, borderRadius: 12, paddingHorizontal: 12 },
  text: { ...body(600), color: C.white, fontSize: 15 },
  link: { ...body(700), color: "#79ecbc", fontSize: 15 },
  pages: { flex: 1, minHeight: 369, ...(Platform.OS === "web" && { touchAction: "pan-y" as const }) },
  pager: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  range: { flexDirection: "row", flexShrink: 1, flexWrap: "wrap", justifyContent: "center" },
  action: { minHeight: 44, minWidth: 56, justifyContent: "center", alignItems: "center" },
  dim: { opacity: .4 },
});
