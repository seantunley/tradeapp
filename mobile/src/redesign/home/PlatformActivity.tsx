import React, { useCallback, useEffect, useRef, useState } from "react";
import { Animated, AppState, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { manualMonitoring } from "@/src/features/operations/economy";
import { sastDay, sastLocaleTimeString, sastStartOfDay } from "@/src/utils/sast";
import { body, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Sheet } from "../Sheet";
import { C, radius, useDesk } from "../tokens";
import { useReduceMotion } from "../useReduceMotion";
import { useScopedLoad } from "../useScopedLoad";

type Entry = {
  id: string; first_name: string; dealership_name: string; year: number; make: string; model: string;
  action: "cover" | "trade" | "evaluation"; created_at: string; submission_id?: string;
};
type Feed = { day: string; covers_today: number; entries: Entry[] };
const limit = 50;
const clock = (at: string) => sastLocaleTimeString(at, "en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false });
function message(e: Entry) {
  const who = [e.first_name, e.dealership_name].filter(Boolean).join(" at ") || "A dealer";
  const car = [e.year, e.make, e.model].join(" ");
  if (e.action === "evaluation") return `A public enquiry came in for a ${car}.`;
  return e.action === "cover" ? `${who} is looking for cover on a ${car}.` : `${who} submitted a ${car} for trade.`;
}
function foreground() {
  return Platform.OS === "web" ? typeof document === "undefined" || document.visibilityState !== "hidden"
    : AppState.currentState === "active";
}

export function PlatformActivity() {
  const router = useRouter();
  const wide = useDesk();
  const reduce = useReduceMotion();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const opacity = useRef(new Animated.Value(1)).current;
  const { data, error, reload } = useScopedLoad<Feed>(signal =>
    apiFetch(`/api/dealer/recent-submissions-ticker?today=true&limit=${limit}`, { signal }), { clearOnDenied: true });
  const [, setDay] = useState(() => sastDay(Date.now()));
  useFocusEffect(useCallback(() => {
    const untilMidnight = () => sastStartOfDay(new Date()).getTime() + 86400000 - Date.now() + 1;
    function rollover() {
      setDay(sastDay(Date.now()));
      if (foreground()) reload();
      midnight = setTimeout(rollover, untilMidnight());
    }
    let midnight = setTimeout(rollover, untilMidnight());
    const poll = manualMonitoring() ? null : setInterval(() => { if (foreground()) reload(); }, 60000);
    return () => { clearTimeout(midnight); if (poll) clearInterval(poll); };
  }, [reload]));
  const today = data?.day === sastDay(Date.now()) ? data : null;
  const entries = today?.entries ?? [];
  const covers = today?.covers_today ?? 0;
  const summary = `${covers} cover${covers === 1 ? "" : "s"} placed across TradeApp today.`;
  const count = entries.length + Number(covers > 0);
  useFocusEffect(useCallback(() => {
    if (reduce || open || count < 2) return;
    const timer = setInterval(() => { if (foreground()) setIndex(i => (i + 1) % count); }, 8000);
    return () => clearInterval(timer);
  }, [count, reduce, open]));
  const entry = entries[index % Math.max(count, 1)];
  const fallback = error ? "Activity could not be refreshed." : today ? "No platform activity yet today." : "Checking today’s activity…";
  const line = entry ? message(entry) : covers ? summary : fallback;
  useEffect(() => {
    if (reduce) { opacity.setValue(1); return; }
    opacity.setValue(0.3);
    const fade = Animated.timing(opacity, { toValue: 1, duration: 220, useNativeDriver: Platform.OS !== "web" });
    fade.start();
    return () => fade.stop();
  }, [line, reduce, opacity]);
  const visit = (e?: Entry) => {
    if (!e?.submission_id) { setOpen(true); return; }
    setOpen(false);
    router.push(`/vehicle/${encodeURIComponent(e.submission_id)}` as never);
  };
  return (
    <>
      <View testID="platform-activity" style={[styles.strip, wide && styles.horizontal]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Show today’s platform activity"
          onPress={() => setOpen(true)} style={[styles.label, wide && styles.divider]}>
          <View style={styles.dot} /><Text style={styles.title}>Live on TradeApp</Text>
          {!wide && <NavIcon name="chevron" size={14} color={C.sand} />}
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => visit(entry)} style={[styles.event, wide && styles.grow]}>
          <Animated.Text numberOfLines={wide ? 1 : 2} style={[styles.copy, styles.grow, { opacity }]}>{line}</Animated.Text>
          {entry && wide && <Text style={styles.time}>{clock(entry.created_at)}</Text>}
          {wide && <NavIcon name="chevron" size={16} color={C.sand} />}
        </Pressable>
      </View>
      <Sheet open={open} title="Today on TradeApp" onClose={() => setOpen(false)}>
        {today && <Text style={styles.copy}>{summary}</Text>}
        {error && <Pressable accessibilityRole="button" onPress={reload}><Text style={styles.copy}>Refresh activity ↻</Text></Pressable>}
        {!entries.length && <Text style={styles.time}>{today ? "No submissions yet today." : fallback}</Text>}
        {entries.length === limit && <Text style={styles.time}>Latest {limit} submissions today</Text>}
        {entries.map((e, i) => {
          const row = <><Text style={styles.time}>{clock(e.created_at)}</Text><Text style={[styles.copy, styles.grow]}>{message(e)}</Text></>;
          const key = `${e.id}-${i}`;
          return e.submission_id ? <Pressable key={key} style={styles.row} accessibilityRole="button" onPress={() => visit(e)}>
            {row}<NavIcon name="chevron" size={16} color={C.sand} /></Pressable> : <View key={key} style={styles.row}>{row}</View>;
        })}
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  strip: { paddingHorizontal: 14, paddingVertical: 8, backgroundColor: C.ink, borderColor: C.mist, borderWidth: 1, borderRadius: radius.thumb },
  horizontal: { flexDirection: "row", alignItems: "center", gap: 15 },
  label: { flexDirection: "row", alignItems: "center", gap: 9, minHeight: 30 },
  divider: { borderRightWidth: 1, borderColor: C.mist, paddingRight: 15 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.green },
  event: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 30 },
  grow: { flex: 1, minWidth: 0 },
  title: { ...TYPE.textSm, ...body(700), color: C.white },
  copy: { ...TYPE.textSm, color: C.paper },
  time: { ...TYPE.textXs, color: C.sand },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, paddingVertical: 8, borderBottomColor: C.mist, borderBottomWidth: 1 },
});
