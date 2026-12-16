import React, { useMemo, useState } from "react";
import { PanResponder, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { body } from "../fonts";
import { C } from "../tokens";
import { matchMakes, type Picks } from "./picks";
import { PickBubbles } from "./PickBubbles";

const pageSize = 10;
export function MakePicker({ makes, picks, onPick }: {
  makes: string[]; picks: Picks; onPick: (key: string, pass: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const results = useMemo(() => matchMakes(makes, query), [makes, query]);
  const start = page * pageSize;
  const names = useMemo(() => results.slice(start, start + pageSize), [results, start]);
  const last = Math.max(0, Math.ceil(results.length / pageSize) - 1);
  const search = (value: string) => { setQuery(value); setPage(0); };
  // Only the pager swipes between pages. Individual spheres keep their own drag gesture.
  const swipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => last > 0 && Math.abs(g.dx) > Math.max(12, 2 * Math.abs(g.dy)),
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) > 38) setPage(p => Math.min(last, Math.max(0, p + (g.dx < 0 ? 1 : -1))));
    },
  }), [last]);
  return <>
    <View style={s.search}>
      <TextInput accessibilityLabel="Search makes" placeholder="Search all makes" placeholderTextColor={C.paper}
        value={query} onChangeText={search} autoCorrect={false} autoCapitalize="none" style={[s.text, { flex: 1, height: 44 }]} />
      {query ? <Pressable accessibilityRole="button" onPress={() => search("")} style={s.action}>
        <Text style={s.link}>Clear</Text></Pressable> : null}
    </View>
    {results.length ? <View style={{ flex: 1, minHeight: 369 }}>
      <PickBubbles key={page} step={0} names={names} picks={picks} onPick={onPick} />
      <View {...swipe.panHandlers} style={s.pager}>
        <Pressable accessibilityRole="button" disabled={!page} onPress={() => setPage(page - 1)} style={s.action}>
          <Text style={[s.link, !page && s.dim]}>‹ Prev</Text>
        </Pressable>
        <Text accessibilityLiveRegion="polite" style={s.text}>{start + 1}–{start + names.length} of {results.length}</Text>
        <Pressable accessibilityRole="button" disabled={page === last} onPress={() => setPage(page + 1)} style={s.action}>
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
  pager: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  action: { minHeight: 44, minWidth: 56, justifyContent: "center", alignItems: "center" },
  dim: { opacity: .4 },
});
