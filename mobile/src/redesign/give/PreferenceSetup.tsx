/** The first visit to Give cover, and My picks. Draft choices never change the feed before Save. */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Image, Modal, Pressable, ScrollView, Switch, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { apiFetch } from "@/src/api";
import { body, heading } from "../fonts";
import { C, CONTROL } from "../tokens";
import type { GiveCar } from "./filters";
import { availablePicks, bands, bodies, changePick, orderMakes, makeKey, points, preferred, type Picks } from "./picks";
import { PickBubbles } from "./PickBubbles";
import { MakePicker } from "./MakePicker";
import { warmPickerArt } from "./PickerArt";
import { useBubblePop } from "./useBubblePop";

const mint = "#79ecbc";
const gold = "#ffcf84";
const muteKey = "giveCover.bubbles.muted";
const titles = ["Pick your makes", "What’s your type?", "How many kilometres?"];

function Action({ label, onPress, primary, disabled }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => [s.button, primary && s.primary, (pressed || disabled) && { opacity: .55 }]}>
    <Text style={[s.text, primary && { color: C.void, ...body(700) }]}>{label}</Text>
  </Pressable>;
}

export function PreferenceSetup({ initial, cars, cancel, saved, learn }: {
  learn: boolean; initial: Picks | null; cars: GiveCar[]; cancel: () => void; saved: (picks: Picks, learning: boolean) => void;
}) {
  const [step, setStep] = useState(initial === null ? -1 : 0);
  useEffect(() => { warmPickerArt(false); }, []);
  useEffect(() => { if (step === 0) warmPickerArt(true); }, [step]);
  const [draft, setDraft] = useState<Picks>(initial ?? {});
  const [learning, setLearning] = useState(initial === null || learn);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [muted, setMuted] = useState<boolean | null>(null);
  const pop = useBubblePop();
  useEffect(() => {
    void AsyncStorage.getItem(muteKey).then(value => setMuted(value === "1")).catch(() => setMuted(false));
  }, []);
  const toggleSound = () => {
    setMuted(!muted);
    void AsyncStorage.setItem(muteKey, muted ? "0" : "1").catch(() => {});  // silent-ok: a sound preference: the toggle already shows it, only the next start forgets it
  };
  function choose(key: string, pass: boolean, restore?: number) {
    const next = changePick(draft, key, pass);
    if (restore === 1 || restore === 2) next[key] = restore;
    setDraft(next);
    if (muted === false) pop(next[key]);
  }
  const [popular, setPopular] = useState<string[]>([]);
  const [reset, setReset] = useState(0);
  const [openingCars] = useState(cars);
  const [makes, setMakes] = useState<string[] | null>(null);
  const [attempt, retry] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void apiFetch("/api/cover/preferences/makes", { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      const choices = orderMakes(data.makes, openingCars);
      setPopular(data.popular ?? []);
      setMakes(choices);
      setDraft(previous => availablePicks(previous, choices));
    }).catch(() => { if (!controller.signal.aborted) setUnavailable(true); });
    return () => controller.abort();
  }, [attempt, openingCars]);
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => { flight.current?.abort(); }, []);
  const { width, height } = useWindowDimensions();
  const wide = width >= 920;
  const votes = Object.values(draft);
  const liked = votes.filter(v => v > 0).length;
  const stars = votes.filter(v => v === 2).length;
  const { res, recommendations, matches } = useMemo(() => preferred(cars, draft, learning), [cars, draft, learning]);
  const preview = res.slice(0, 3);
  async function save(picks: Picks, enable = learning) {
    if (flight.current) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setError(false);
    try {
      await apiFetch("/api/cover/preferences", { method: "PUT", body: JSON.stringify({ picks, learning: enable }), signal: controller.signal });
      if (!controller.signal.aborted) saved(picks, enable);
    } catch (err) {
      if (controller.signal.aborted) return;
      if ((err as { status?: number }).status === 422 && Object.keys(picks).length) {
        setChanged(true);
        setStep(0);
        setMakes(null);
        retry(n => n + 1);
      } else setError(true);
    } finally {
      flight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const close = () => {
    if (busy) return;
    if (initial === null && !error) void save({}, false);
    else cancel();
  };
  const next = () => {
    setChanged(false);
    if (step < 2) setStep(step + 1);
    else void save(draft);
  };
  const welcome = step === -1;
  const selected = (makes ?? []).filter(n => draft[makeKey(n)] > 0)
    .sort((a, b) => draft[makeKey(b)] - draft[makeKey(a)]);
  const summary = selected.slice(0, 3).map(n => (draft[makeKey(n)] === 2 ? "★ " : "♥ ") + n).join("  ");
  const examples = <View style={wide ? s.side : undefined}>
    {wide ? <Text style={s.head}>Your trading profile</Text> : null}
    {summary ? <Text numberOfLines={2} style={[s.text, { color: gold }]}>{summary}{selected.length > 3 ? "  +" + (selected.length - 3) : ""}</Text> : null}
    {liked ? <Text accessibilityLiveRegion="polite" style={[s.text, { color: mint }]}>
      {matches} of {cars.length} loaded cars match your picks
    </Text> : null}
    {wide && preview.map((c, i) => {
      const score = points(c, draft);
      const title = [c.year_registered ?? c.year_of_production, c.make_name, c.model_name].filter(Boolean).join(" ");
      if (wide && i === 0 && c.thumbnail) {
        const match = recommendations.get(c.id);
        return <View key={c.id} style={[s.top, { height: Math.min(height * .29, 260) }]}>
          <Image source={{ uri: c.thumbnail }} style={StyleSheet.absoluteFill} resizeMode="cover" />
          {match ? <View style={s.caption}>
            <Text style={[s.small, { color: match.top ? gold : mint }]}>{match.top ? "★ " : "♥ "}{match.title}</Text>
            <Text style={s.small}>{match.detail}</Text>
          </View> : <View />}
          <Text numberOfLines={2} style={[s.caption, heading(700), { color: C.white, fontSize: 24 }]}>{title || c.reference || "Vehicle"}</Text>
        </View>;
      }
      return <View key={c.id} style={s.preview}>
        {c.thumbnail ? <Image source={{ uri: c.thumbnail }} style={s.image} /> : null}
        <View style={{ flex: 1 }}>
          <Text style={[s.small, { color: score >= 16 ? gold : mint }]}>{score >= 16 ? "★ FAVOURITE" : score > 0 ? "♥ LIKED" : "GIVE COVER"}</Text>
          <Text numberOfLines={1} style={s.text}>{title || c.reference || "Vehicle"}</Text>
        </View>
      </View>;
    })}
    {wide || !liked ? <Text style={s.text}>Favourites come first, then cars you like. Passing moves cars down the list.</Text> : null}
  </View>;
  return <Modal visible animationType="fade" onRequestClose={close}>
    <SafeAreaView style={s.frame}>
      {welcome ? <>
        <Image source={require("@/assets/images/stock/hilux-white.jpg")} resizeMode="cover"
          style={wide ? s.cover : [s.phoneCover, { width, height: Math.min(width * 1.35, height * .64) }]} />
        <View style={[StyleSheet.absoluteFill, { backgroundColor: "#05080977" }]} />
      </> : null}
      <View style={s.bar}>
        <Image source={require("@/assets/picker/tradeapp.png")} resizeMode="contain" style={{ width: Math.min(122, width * .235), height: 41 }} />
        <Action disabled={muted === null} label={muted ? "Sound off" : "Sound on"} onPress={toggleSound} />
        <Action disabled={busy} label={initial === null ? (error ? "Skip for now" : "Skip setup") : "Cancel"} onPress={close} />
      </View>
      <ScrollView contentContainerStyle={[s.page, { minHeight: Math.min(height - 80, 600) }]} keyboardShouldPersistTaps="handled">
        {welcome ? <View style={s.welcome}>
          <Text style={[s.text, { color: mint }]}>Welcome to TradeApp</Text>
          <Text style={[s.head, { fontSize: wide ? 64 : 40 }]}>Make your feed{"\n"}<Text style={{ color: mint }}>your own.</Text></Text>
          <Text style={s.text}>Pick the cars you love to trade. We’ll show your favourites first in Give cover.</Text>
        </View> : <View style={{ flexGrow: 1, flexDirection: wide ? "row" : "column", gap: 12 }} pointerEvents={busy ? "none" : "auto"}>
          <View style={{ flexGrow: 1, flexBasis: wide ? "60%" : "auto" }}>
            <View style={s.progress}>
              {titles.map((title, i) => <View key={title} style={{ width: 26, height: 4, borderRadius: 2, backgroundColor: i <= step ? mint : C.mist }} />)}
              <Text style={[s.small, { color: mint }]}> 0{step + 1} / 03   {["GIVE COVER", "BODY TYPE", "MILEAGE"][step]}</Text>
            </View>
            <Text accessibilityRole="header" style={[s.head, { fontSize: wide ? 40 : Math.min(36, width * .078) }]}>{titles[step]}</Text>
            <View style={[s.bar, { flexWrap: "wrap", justifyContent: wide ? "flex-start" : "space-between", gap: wide ? 26 : 6, marginVertical: 8 }]}>
              <Text style={[s.small, { color: mint }]}>♥ Tap to like</Text>
              <Text style={[s.small, { color: gold }]}>★ Tap again to favourite</Text>
              <Text style={s.small}>⊖ Hold to pass</Text>
            </View>
            {changed ? <Text accessibilityRole="alert" style={s.text}>The catalogue changed. Check your makes before saving.</Text> : null}
            {step > 0 ? <PickBubbles names={step === 1 ? bodies : bands} step={step} picks={draft} onPick={choose} />
              : makes ? <MakePicker key={reset} popular={popular} makes={makes} picks={draft} onPick={choose} />
              : unavailable ? <>
                <Text style={s.text}>Couldn’t load makes.</Text>
                <Action label="Try again" onPress={() => { setUnavailable(false); retry(n => n + 1); }} />
              </> : <Text style={s.text}>Loading makes…</Text>}
            <View style={s.bar}>
              <Text style={s.small}>{votes.length ? `${liked} picked · ${stars} favourite${stars === 1 ? "" : "s"} · ${votes.length - liked} passed` : "Pick as many as you like"}</Text>
              <Action label="Reset" disabled={!votes.length && !learning} onPress={() => { setDraft({}); setLearning(false); setReset(n => n + 1); }} />
            </View>
          </View>
          {examples}
        </View>}
        {step === 2 ? <View style={[s.bar, { maxWidth: wide ? 530 : undefined }]}>
          <Text style={[s.small, { flex: 1, paddingRight: 10 }]}>Learn from cars I’ve viewed or covered in the last 90 days</Text>
          <Switch accessibilityLabel="Learn from views and covers" disabled={busy} value={learning} onValueChange={setLearning} trackColor={{ false: CONTROL.surface, true: CONTROL.selected }} thumbColor={learning ? CONTROL.selectedText : CONTROL.inactiveThumb} />
        </View> : null}
        {error ? <Text accessibilityRole="alert" style={s.text}>Couldn’t save your picks. Try again.</Text> : null}
        <View style={{ flexDirection: "row", gap: 10, maxWidth: wide ? 530 : undefined }}>
          {step > 0 ? <Action disabled={busy} label="Back" onPress={() => setStep(step - 1)} /> : null}
          <Action primary disabled={busy || (step === 0 && !makes)} label={busy ? "Saving…" : ["Let’s go  →", "Happy with my picks  →", "Next · Mileage  →", "Show my feed  →"][step + 1]} onPress={next} />
        </View>
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}

const s = StyleSheet.create({
  frame: { flex: 1, backgroundColor: C.void, paddingHorizontal: 18, paddingTop: 6 },
  page: { flexGrow: 1, paddingTop: 12, paddingBottom: 18, gap: 14 },
  cover: { position: "absolute", top: 0, bottom: 0, left: -18, right: -18 },
  phoneCover: { position: "absolute", top: 0, left: 0 },
  welcome: { flexGrow: 1, justifyContent: "flex-end", gap: 12, paddingBottom: 14, maxWidth: 490 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  progress: { flexDirection: "row", alignItems: "center", gap: 5, marginBottom: 6 },
  head: { ...heading(700), fontSize: 32, color: C.white },
  text: { ...body(600), color: C.white, fontSize: 15 },
  small: { ...body(600), fontSize: 12, color: C.paper },
  button: { minHeight: 44, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: mint, flex: 1, minHeight: 54, borderRadius: 12 },
  side: { flexBasis: "34%", padding: 18, justifyContent: "center", gap: 12 },
  top: { padding: 14, overflow: "hidden", borderRadius: 16, justifyContent: "space-between" },
  caption: { alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 6, backgroundColor: "#090b0ee6", borderRadius: 8 },
  preview: { flexDirection: "row", gap: 12, alignItems: "center", borderRadius: 12, backgroundColor: C.slate, padding: 10, minHeight: 62 },
  image: { width: 68, height: 44, borderRadius: 7 },
});
