import React, { useMemo, useState } from "react";
import { FlatList, Modal, PanResponder, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { body } from "../fonts";
import { C } from "../tokens";
import { makeKey, matchMakes, type Picks } from "./picks";
import { PickBubbles } from "./PickBubbles";
import { SafeAreaView } from "react-native-safe-area-context";
import { collections, nextMake } from "./makeDiscovery";
import { darkBadge, pickLogo } from "./pickLogos";
import { Badge } from "./PickerArt";
const horizontal = (dx: number, dy: number) => Math.abs(dx) > Math.max(7, 2 * Math.abs(dy));
export function swipePage(page: number, last: number, dx: number, dy: number) {
  if (!horizontal(dx, dy) || Math.abs(dx) < 38) return page;
  return Math.min(last, Math.max(0, page + (dx < 0 ? 1 : -1)));
}

function pageResponder(last: number, setPage: React.Dispatch<React.SetStateAction<number>>) {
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
      setPage(page => swipePage(page, last, dx, dy));
    },
  });
}

type Props = {
  makes: string[]; popular?: string[]; picks: Picks; onPick: (key: string, pass: boolean, restore?: number) => void;
};

function MiniBadge({ name }: { name: string }) {
  const source = pickLogo(name);
  return <View style={[s.logo, darkBadge(name) && { backgroundColor: "#12212d" }]}>
    {source ? <Badge name={name} source={source} /> : <Text style={{ ...body(700), color: C.void }}>{name[0]}</Text>}
  </View>;
}

function Catalogue({ makes, picks, onPick, close }: Props & { close: () => void }) {
  const [query, search] = useState("");
  const sorted = useMemo(() => [...makes].sort((a, b) => a.localeCompare(b, "en")), [makes]);
  const results = useMemo(() => matchMakes(sorted, query), [sorted, query]);
  return <Modal visible animationType="fade" onRequestClose={close}>
    <SafeAreaView style={s.catalogue}>
      <View style={s.line}>
        <Text style={s.title}>All makes · {makes.length}</Text>
        <Pressable accessibilityRole="button" onPress={close} style={s.action}><Text style={s.link}>Done</Text></Pressable>
      </View>
      <TextInput accessibilityLabel="Search makes" placeholder="Search all makes" placeholderTextColor={C.paper}
        value={query} onChangeText={search} autoCorrect={false} autoCapitalize="none" style={[s.text, s.search]} />
      <Text style={s.hint}>Tap to like · Tap again to favourite · Hold to pass</Text>
      <FlatList key={query} data={results} extraData={picks} keyExtractor={makeKey} keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<Text style={s.text}>No matches. Try another spelling.</Text>}
        renderItem={({ item }) => {
          const key = makeKey(item), vote = picks[key];
          const state = vote === 2 ? "★ Favourite" : vote === 1 ? "♥ Liked" : vote === -1 ? "⊖ Passed" : "＋";
          return <Pressable accessibilityRole="button" accessibilityLabel={item + ", " + state}
            testID={"make-row-" + key} onPress={() => onPick(key, false)} onLongPress={() => onPick(key, true)}
            style={[s.line, s.row]}>
            <MiniBadge name={item} />
            <Text style={[s.text, { flex: 1 }]}>{item}</Text>
            <Text style={[s.link, { color: vote === 2 ? "#ffcf84" : vote === 1 ? "#79ecbc" : C.paper }]}>{state}</Text>
          </Pressable>;
        }} />
    </SafeAreaView>
  </Modal>;
}

export function MakePicker({ makes, popular, picks, onPick }: Props) {
  const groups = useMemo(() => collections(makes, popular ?? []), [makes, popular]);
  const [page, setPage] = useState(0);
  const [explore, showExplore] = useState(false);
  const [all, showAll] = useState(false);
  const [slots, setSlots] = useState(() => groups[0].names.filter(n => picks[makeKey(n)] !== -1).slice(0, 12));
  const [undo, setUndo] = useState<{ slots: string[]; key: string; vote: number } | null>(null);
  const group = groups[page] ?? groups[0];
  const names = useMemo(() => page ? group.names.slice(0, 12) : slots, [page, group, slots]);
  const last = groups.length - 1;
  const swipe = useMemo(() => pageResponder(last, setPage), [last]);
  function choose(key: string, pass: boolean) {
    setUndo(null);
    if (!page && !all && pass && picks[key] !== -1) {
      const replacement = nextMake(groups, slots, picks);
      if (replacement) {
        setUndo({ slots, key, vote: picks[key] ?? 0 });
        setSlots(slots.map(n => makeKey(n) === key ? replacement : n));
      }
    }
    onPick(key, pass);
  }
  return <>
    <View style={s.line}>
      <Pressable accessibilityRole="button" style={s.tab} onPress={() => showExplore(!explore)}>
        <Text style={s.link}>{explore ? "‹ Back" : page ? group.title + "  ▾" : "Explore makes  ▾"}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" style={s.tab} onPress={() => showAll(true)}>
        <Text style={s.text}>Search all {makes.length}</Text>
      </Pressable>
    </View>
    {explore ? <View style={s.groups}>
      {groups.map((g, i) => <Pressable key={g.title} accessibilityRole="button"
        accessibilityState={{ selected: page === i }} style={[s.tile, page === i && s.selected]}
        onPress={() => { setPage(i); showExplore(false); }}>
        <View style={s.logos}>
          {g.names.slice(0, 3).map(n => <MiniBadge key={n} name={n} />)}
        </View>
        <Text style={s.text}>{g.title}</Text>
      </Pressable>)}
    </View> : <View {...swipe.panHandlers} style={s.area}>
      {names.length && !all ? <PickBubbles step={0} names={names} picks={picks} onPick={choose} />
        : <Text style={s.hint}>Use search to review your makes.</Text>}
      {undo && !page ? <Pressable accessibilityRole="button" onPress={() => {
        setSlots(undo.slots);
        onPick(undo.key, true, undo.vote);
        setUndo(null);
      }} style={s.action}><Text style={s.link}>Undo pass · {makes.find(n => makeKey(n) === undo.key)}</Text></Pressable>
        : page ? <Pressable accessibilityRole="button" onPress={() => setPage(0)} style={s.action}>
          <Text style={s.link}>‹ Start here</Text>
        </Pressable> : last ? <View style={s.action}><Text style={s.hint}>Swipe to explore collections</Text></View> : null}
    </View>}
    {all ? <Catalogue makes={makes} picks={picks} onPick={choose} close={() => showAll(false)} /> : null}
  </>;
}

const s = StyleSheet.create({
  catalogue: { flex: 1, backgroundColor: C.void, paddingHorizontal: 18, gap: 10 },
  title: { ...body(700), fontSize: 23, color: C.white },
  search: { height: 46, backgroundColor: C.slate, borderRadius: 12, paddingHorizontal: 12 },
  hint: { ...body(500), color: C.paper, fontSize: 13, paddingVertical: 8 },
  text: { ...body(600), color: C.white, fontSize: 14 },
  link: { ...body(700), color: "#79ecbc", fontSize: 14 },
  line: { flexDirection: "row", alignItems: "center", gap: 8, justifyContent: "space-between" },
  row: { minHeight: 54, borderBottomWidth: 1, borderColor: C.slate },
  tab: { flex: 1, backgroundColor: C.slate, borderRadius: 12, minHeight: 44, alignItems: "center", justifyContent: "center" },
  action: { minHeight: 44, justifyContent: "center" },
  area: { flex: 1, minHeight: 369, paddingTop: 6, ...(Platform.OS === "web" && { touchAction: "pan-y" as const }) },
  groups: { flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 10, paddingTop: 12, alignContent: "center" },
  tile: { flexGrow: 1, flexBasis: "46%", minHeight: 86, gap: 8, alignItems: "center", justifyContent: "center",
    backgroundColor: C.slate, borderRadius: 14, borderWidth: 1, borderColor: C.mist },
  selected: { borderColor: "#79ecbc" },
  logos: { flexDirection: "row", gap: 4 },
  logo: { width: 34, height: 34, borderRadius: 17, backgroundColor: C.white, alignItems: "center", justifyContent: "center" },
});
