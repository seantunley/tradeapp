import React, { useCallback, useEffect, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Pause from "lucide-react-native/icons/pause";
import Activity from "lucide-react-native/icons/activity";
import Play from "lucide-react-native/icons/play";
import { useFocusEffect, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { manualMonitoring } from "@/src/features/operations/economy";
import { isAppVisible, onAppVisible } from "@/src/utils/appVisible";
import { carName } from "@/src/utils/carName";
import { sastDay, sastLocaleTimeString, sastStartOfDay } from "@/src/utils/sast";
import { body, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Sheet } from "../Sheet";
import { C, radius, useDesk } from "../tokens";
import { useReduceMotion } from "../useReduceMotion";
import { useScopedLoad } from "../useScopedLoad";

type Entry = {
  id: string; first_name: string; dealership_name: string; year: number; make: string; model: string; derivative?: string;
  action: "cover" | "trade" | "evaluation"; created_at: string; submission_id?: string;
};
type Feed = { change_version?: string; clockOffset?: number; day: string; covers_today: number; entries: Entry[] };
const limit = 50;
const clock = (at: string) => sastLocaleTimeString(at, "en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false });
function message(e: Entry) {
  const who = [e.first_name, e.dealership_name].filter(Boolean).join(" at ") || "A dealer";
  const car = carName(e.year, e.make, e.model, e.derivative);
  if (e.action === "evaluation") return `A public enquiry came in for a ${car}.`;
  return e.action === "cover" ? `${who} is looking for cover on a ${car}.` : `${who} submitted a ${car} for trade.`;
}

function ActivityLight({ ready, failed }: { ready: boolean; failed: boolean }) {
  const color = failed ? C.amber : ready ? C.green : C.fog;
  return (
    <LinearGradient colors={["#08090B", "#52565D"]} style={styles.socket} aria-hidden>
      <View style={[styles.lens, { backgroundColor: color, boxShadow: `0 0 7px ${color}80` }]}>
        <LinearGradient colors={["#FFFFFF99", "#FFFFFF00", "#00000040"]} style={styles.glass} />
      </View>
    </LinearGradient>
  );
}

// Start once with the other Home reads, even while the opening mark is visible.
export function usePlatformFeed() {
  return useScopedLoad<Feed>(async signal => {
    const feed = await apiFetch(`/api/dealer/recent-submissions-ticker?today=true&limit=${limit}`, { signal });
    const server = Date.parse(feed?.server_time ?? "");
    return { ...feed, clockOffset: Number.isFinite(server) ? server - Date.now() : 0 };
  }, { clearOnDenied: true, watch: !manualMonitoring(), channel: "activity_version", versionOf: feed => feed.change_version });
}

export function PlatformActivity({ onOpenDetails }: { onOpenDetails?: () => void }) {
  const feed = usePlatformFeed();
  return <ActivityStrip feed={feed} onOpenDetails={onOpenDetails} />;
}

export function ActivityStrip({ feed, onOpenDetails }: {
  feed: ReturnType<typeof usePlatformFeed>; onOpenDetails?: () => void;
}) {
  const router = useRouter();
  const wide = useDesk();
  const reduce = useReduceMotion();
  const [open, setOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const focus = { onFocus: () => setFocused(true), onBlur: () => setFocused(false) };
  const manual = manualMonitoring();
  const [index, setIndex] = useState(0);
  const [opacity] = useState(() => new Animated.Value(1));
  const { data, error, reload } = feed;
  const offset = data?.clockOffset ?? 0;
  const [day, setDay] = useState(() => sastDay(Date.now()));
  useFocusEffect(useCallback(() => {
    // Home can remain mounted across midnight, including in a suspended tab.
    // useScopedLoad already refreshes on focus and normal foreground transitions.
    let midnight: ReturnType<typeof setTimeout>;
    let observed = sastDay(Date.now() + offset);
    setDay(observed);
    function syncDay(resuming: boolean) {
      const now = new Date(Date.now() + offset);
      const next = sastDay(now);
      if (observed !== next) {
        setDay(next);
        setIndex(0);
        if (isAppVisible()) {
          observed = next;
          if (!resuming || manualMonitoring()) reload();
        }
      }
      clearTimeout(midnight);
      const remaining = sastStartOfDay(now).getTime() + 86400000 - now.getTime();
      midnight = setTimeout(() => syncDay(false), remaining + 1);
    }
    syncDay(true);
    const unsubscribe = onAppVisible(() => syncDay(true));
    return () => {
      unsubscribe();
      clearTimeout(midnight);
    };
  }, [reload, offset]));
  const today = data?.day === day ? data : null;
  const entries = today?.entries ?? [];
  const covers = today?.covers_today ?? 0;
  const summary = `${covers} cover${covers === 1 ? "" : "s"} placed across TradeApp today.`;
  const count = entries.length + Number(covers > 0);
  useFocusEffect(useCallback(() => {
    if (hover || focused || reduce || open || paused || count < 2) return;
    const timer = setInterval(() => { if (isAppVisible()) setIndex(i => (i + 1) % count); }, 8000);
    return () => clearInterval(timer);
  }, [count, hover, focused, reduce, open, paused]));
  const entry = entries[index % Math.max(count, 1)];
  const fallback = error ? "Activity could not be refreshed." : today ? "No activity yet today." : "Checking today’s activity…";
  const line = error ? fallback : entry ? message(entry) : covers ? summary : fallback;
  const previousLine = React.useRef(line);
  useEffect(() => {
    const unchanged = previousLine.current === line;
    previousLine.current = line;
    if (reduce || unchanged) { opacity.setValue(1); return; }
    opacity.setValue(0.3);
    const fade = Animated.timing(opacity, { toValue: 1, duration: 220, useNativeDriver: Platform.OS !== "web" });
    fade.start();
    return () => fade.stop();
  }, [line, reduce, opacity]);
  function showActivity() {
    onOpenDetails?.();
    setOpen(true);
  }
  const visit = (e?: Entry) => {
    if (!e?.submission_id) { showActivity(); return; }
    setOpen(false);
    router.push(`/vehicle/${encodeURIComponent(e.submission_id)}` as never);
  };
  function controls() {
    const Icon = paused ? Play : Pause;
    return <View style={[styles.controls, { paddingRight: 8 }]}>
      {!reduce && !error && count > 1 && <Pressable {...focus} accessibilityRole="button" style={styles.button}
        accessibilityLabel={paused ? "Resume activity rotation" : "Pause activity rotation"} onPress={() => setPaused(v => !v)}>
        <View style={styles.key}><Icon size={16} color={C.white} /></View>
      </Pressable>}
      <Pressable {...focus} accessibilityRole="button" style={styles.button} accessibilityLabel="View all activity today" onPress={showActivity}>
        <View style={styles.key}><NavIcon name="chevron" size={16} color={C.white} /></View>
      </Pressable>
    </View>;
  }
  return (
    <>
      <View testID="platform-activity" onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)} style={[styles.strip, wide && styles.horizontal]}>
        <LinearGradient colors={["#26292F", "#191B20", "#121317"]} pointerEvents="none" style={StyleSheet.absoluteFill} />
        <View style={[styles.controls, wide && styles.divider]}>
          <Pressable {...focus} accessibilityRole="button" accessibilityLabel="Show today’s platform activity"
            accessibilityState={{ expanded: open }} onPress={showActivity}
            style={({ pressed }) => [styles.label, !wide && styles.grow, pressed && styles.pressed]}>
            {wide ? <Activity size={19} color={error ? C.amber : C.green} /> : <ActivityLight ready={!!today && !manual} failed={!!error} />}
            <Text style={styles.title}>{error ? "Activity paused" : manual || wide ? "Today on TradeApp" : "Live on TradeApp"}</Text>
          </Pressable>
          {!wide && controls()}
        </View>
        <Pressable {...focus} accessibilityRole="button" onPress={() => visit(error ? undefined : entry)}
          style={({ pressed }) => [styles.event, wide ? styles.grow : styles.phoneEvent, pressed && styles.pressed]}>
          <Animated.Text numberOfLines={wide ? 1 : 2} style={[styles.copy, styles.grow, { opacity }]}>{line}</Animated.Text>
          {entry?.submission_id && !error && wide && <Text style={styles.clock}>{clock(entry.created_at)} SAST</Text>}
        </Pressable>
        {wide && controls()}
      </View>
      <Sheet open={open} title="Today on TradeApp" onClose={() => setOpen(false)}>
        {today && <Text style={styles.summary}>{summary}</Text>}
        {error && <Pressable accessibilityRole="button" onPress={reload}><Text style={styles.copy}>Refresh activity ↻</Text></Pressable>}
        {!entries.length && <Text style={styles.time}>{today ? "No activity yet today." : fallback}</Text>}
        {entries.length === limit && <Text style={styles.time}>Latest {limit} today</Text>}
        {entries.map((e, i) => {
          const row = <>{e.submission_id && <Text style={styles.time}>{clock(e.created_at)}</Text>}<Text style={[styles.copy, styles.grow]}>{message(e)}</Text></>;
          const key = `${e.id}-${i}`;
          return e.submission_id ? <Pressable key={key} style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            accessibilityRole="button" onPress={() => visit(e)}>
            {row}<View style={styles.key}><NavIcon name="chevron" size={15} color={C.white} /></View>
          </Pressable> : <View key={key} style={styles.row}>{row}</View>;
        })}
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  strip: {
    overflow: "hidden", backgroundColor: C.ink, borderColor: "#393C43", borderWidth: 1,
    borderTopColor: "#575B62", borderBottomColor: "#292C32", borderRadius: radius.thumb,
    boxShadow: "0 2px 4px #00000040",
  },
  horizontal: { flexDirection: "row", alignItems: "center", minHeight: 48 },
  controls: { flexDirection: "row", alignItems: "center" },
  button: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  label: { flexDirection: "row", alignItems: "center", gap: 9, minHeight: 40, paddingHorizontal: 14 },
  divider: { borderRightWidth: 1, borderColor: "#3C3F45", minHeight: 34, paddingRight: 18 },
  socket: { width: 18, height: 18, borderRadius: 9, justifyContent: "center", alignItems: "center" },
  lens: { width: 11, height: 11, borderRadius: 6 },
  glass: { flex: 1, borderRadius: 6 },
  event: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, paddingHorizontal: 14 },
  phoneEvent: { paddingBottom: 9 },
  pressed: { backgroundColor: "#00000033" },
  clock: {
    ...TYPE.textXs, color: C.paper, fontVariant: ["tabular-nums"], backgroundColor: "#101114",
    borderRadius: 5, borderWidth: 1, borderColor: "#292B30", borderBottomColor: "#41434A",
    paddingHorizontal: 8, paddingVertical: 3,
  },
  key: {
    width: 32, height: 32, alignItems: "center", justifyContent: "center", borderRadius: 6,
    backgroundColor: "#292C32", borderWidth: 1, borderColor: "#41444B", borderTopColor: "#5C6068",
    boxShadow: "0 2px 2px #00000055",
  },
  grow: { flex: 1, minWidth: 0 },
  title: { ...TYPE.textSm, ...body(700), color: C.white },
  summary: { ...TYPE.textMd, ...body(600), color: C.green },
  copy: { ...TYPE.textSm, color: C.paper },
  time: { ...TYPE.textXs, color: C.sand },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, paddingVertical: 8, borderBottomColor: C.mist, borderBottomWidth: 1 },
});
