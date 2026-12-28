/**
 * The alert centre (#449, owner approved the mockup 17 Dec 2026). Desktop: a 440 px panel that slides out at the
 * sidebar's right edge, over a veil on the rest of the page. Phone: the same list full screen, with a close button.
 * Rows are grouped by SAST day, newest first, 30 at a time; an unread one is bold with an amber dot. Opening a row
 * marks it read and goes to its car (only an app path the server sent). Esc, the veil or the close button close it.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import Check from "lucide-react-native/icons/check";
import Info from "lucide-react-native/icons/info";
import Search from "lucide-react-native/icons/search";
import User from "lucide-react-native/icons/user";
import X from "lucide-react-native/icons/x";

import { authGeneration } from "@/src/context/authGeneration";
import { loadAlerts, markRead, useUnreadCount, type Alert } from "@/src/features/alerts/alerts";
import { parseTime, sastDate, sastParts } from "@/src/utils/sast";
import { dayMonth } from "./format";
import { body, heading } from "./fonts";
import { Layer } from "./Layer";
import { C } from "./tokens";

export const ALERTS_PANEL_WIDTH = 440;
const ICON: Record<string, [typeof ArrowUp, string]> = {
  cover: [ArrowUp, C.green], up: [ArrowUp, C.green], down: [ArrowDown, C.amber], accepted: [Check, C.green],
  lost: [X, C.red], valuation: [X, C.red], match: [Search, C.sky], outside: [User, C.sand],
};

const clock = (iso: string) => {
  const d = parseTime(iso);
  if (!d) return "";
  const { hours, minutes } = sastParts(d);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
};

/** "Today", "Yesterday" or "3 Dec", by the SAST calendar. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = parseTime(iso);
  if (!d) return "";
  const day = sastDate(d);
  if (day === sastDate(now)) return "Today";
  if (day === sastDate(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return dayMonth(iso);
}

function Row({ a, onOpen }: { a: Alert; onOpen: (a: Alert) => void }) {
  const [Icon, color] = ICON[a.kind] ?? [Info, C.sand];
  const unread = !a.read;
  return (
    <Pressable role="button" testID={`alert-${a.id}`} accessibilityLabel={`${unread ? "Unread: " : ""}${a.title}. ${a.message}`}
      onPress={() => onOpen(a)} style={({ hovered }) => [s.row, unread && s.rowUnread, hovered && s.rowHover]}>
      <View style={s.icon}><Icon size={16} color={color} strokeWidth={2} aria-hidden /></View>
      <View style={s.text}>
        <View style={s.titleLine}>
          <Text style={[s.title, unread && s.titleUnread]}>{a.title}</Text>
          <Text style={s.time}>{clock(a.created_at)}</Text>
        </View>
        {a.message ? <Text style={[s.message, unread && s.messageUnread]}>{a.message}</Text> : null}
      </View>
      <View style={s.dotCol}>{unread ? <View style={s.dot} testID="alert-unread-dot" /> : null}</View>
    </Pressable>
  );
}

export function AlertsPanel({ desk, left, onClose, onProfile }: {
  desk: boolean; left: number; onClose: () => void; onProfile: () => void;
}) {
  const router = useRouter();
  const insets = useSafeAreaInsets();  // the phone panel is full screen: clear the status bar and home bar (#1336)
  const [items, setItems] = useState<Alert[]>([]);
  const [next, setNext] = useState<string | null>(null);  // the server's cursor for older alerts
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [older, setOlder] = useState(false);
  const unreadTotal = useUnreadCount();
  const opener = useRef<Element | null>(typeof document !== "undefined" ? document.activeElement : null);
  const headRef = useRef<View>(null);

  /** The first page; its answer is dropped if someone else signed in meanwhile (review of #1288). */
  const load = useCallback(() => {
    const gen = authGeneration();
    return loadAlerts().then(r => {
      if (gen !== authGeneration()) return;
      setItems(r.items);
      setNext(r.next);
      setState("ready");
    }, () => { if (gen === authGeneration()) setState("error"); });
  }, []);
  useEffect(() => { void load(); }, [load]);
  /** A failed mark-read: show the server's state again, unless the session has changed since (review of #1288). */
  const reloadIfSame = (gen: number) => () => { if (gen === authGeneration()) void load(); };

  useEffect(() => {  // Esc closes; the focus starts on the heading and goes back to the opener afterwards
    if (Platform.OS !== "web") return;
    (headRef.current as unknown as HTMLElement | null)?.focus?.();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const back = opener.current as HTMLElement | null;
    return () => { document.removeEventListener("keydown", onKey); back?.focus?.(); };
  }, [onClose]);

  const showOlder = async () => {
    setOlder(true);
    try {
      const r = await loadAlerts(next);
      setItems(list => [...list, ...r.items.filter(i => !list.some(j => j.id === i.id))]);
      setNext(r.next);
    } catch {
      // silent-ok: the button stays, to try again
    } finally {
      setOlder(false);
    }
  };

  const open = (a: Alert) => {
    if (!a.read) {
      setItems(list => list.map(i => i.id === a.id ? { ...i, read: true } : i));
      void markRead([a.id]).catch(reloadIfSame(authGeneration()));
    }
    if (a.action_url && a.action_url.startsWith("/") && !a.action_url.startsWith("//")) {
      onClose();
      router.push(a.action_url as Href);
    }
  };

  const readAll = () => {
    setItems(list => list.map(i => ({ ...i, read: true })));
    void markRead().catch(reloadIfSame(authGeneration()));
  };

  const groups: [string, Alert[]][] = [];
  for (const a of items) {
    const label = dayLabel(a.created_at);
    const last = groups[groups.length - 1];
    if (last && last[0] === label) last[1].push(a);
    else groups.push([label, [a]]);
  }
  const anyUnread = unreadTotal > 0;  // the server's total: an unread alert may be past the loaded page

  return (
    <Layer onRequestClose={onClose}>
      {/* The layer lies over the menu too, so a click anywhere outside the panel closes it; only the page is dimmed (#1587). */}
      {desk ? (
        <Pressable testID="alerts-veil" {...{ tabIndex: -1 } as object} onPress={onClose} style={StyleSheet.absoluteFill}>
          <View style={[s.veil, { left }]} />
        </Pressable>
      ) : null}
      <View role="dialog" aria-modal aria-label="Alerts" testID="alerts-panel"
        style={[s.panel, desk ? [s.panelDesk, { left, width: ALERTS_PANEL_WIDTH }]
          : [s.panelPhone, { paddingTop: insets.top, paddingBottom: insets.bottom }]]}>
        <View style={[s.head, !desk && s.headPhone]}>
          <Text ref={headRef as never} accessibilityRole="header" {...{ tabIndex: -1 } as object}
            style={[s.h, { fontSize: desk ? 20 : 24 }]}>Alerts</Text>
          {anyUnread ? (
            <Pressable role="button" testID="alerts-read-all" onPress={readAll}>
              <Text style={s.link}>Mark all read</Text>
            </Pressable>
          ) : null}
          <Pressable role="button" accessibilityLabel="Close alerts" testID="alerts-close" onPress={onClose} style={[s.close, desk && s.closeDesk]}>
            <X size={desk ? 16 : 20} color={C.white} aria-hidden />
          </Pressable>
        </View>
        <ScrollView style={s.scroll}>
          {state === "loading" ? <Text style={s.note}>Loading alerts…</Text> : null}
          {state === "error" ? (
            <View style={s.note}>
              <Text style={s.noteText}>{"Your alerts couldn't load."}</Text>
              <Pressable role="button" onPress={() => { setState("loading"); void load(); }}>
                <Text style={s.link}>Try again</Text>
              </Pressable>
            </View>
          ) : null}
          {state === "ready" && !items.length ? (
            <Text style={[s.note, s.noteText]} testID="alerts-empty">
              No alerts yet. New covers on your cars, and news of your own covers, show here.
            </Text>
          ) : null}
          {groups.map(([label, rows]) => (
            <View key={label}>
              <Text style={s.day}>{label}</Text>
              {rows.map(a => <Row key={a.id} a={a} onOpen={open} />)}
            </View>
          ))}
          {next ? (
            <Pressable role="button" testID="alerts-older" disabled={older} onPress={() => void showOlder()} style={s.older}>
              <Text style={s.link}>{older ? "Loading…" : "Show older alerts"}</Text>
            </Pressable>
          ) : null}
          <Text style={s.foot}>
            Older alerts are kept for 90 days.{" "}
            <Text role="link" style={s.link} onPress={() => { onClose(); onProfile(); }}>Choose what reaches your phone</Text>
            {" "}in Profile.
          </Text>
        </ScrollView>
      </View>
    </Layer>
  );
}

const s = StyleSheet.create({
  veil: { position: "absolute", top: 0, bottom: 0, right: 0, backgroundColor: "rgba(10,10,10,0.6)" },
  panel: { position: "absolute", top: 0, bottom: 0, backgroundColor: C.ink, overflow: "hidden" },
  panelDesk: { borderRightWidth: 1, borderColor: C.mist, boxShadow: "18px 0 48px rgba(0,0,0,0.6)" } as object,
  panelPhone: { left: 0, right: 0 },
  head: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14, paddingHorizontal: 16, borderBottomWidth: 1, borderColor: C.mist },
  headPhone: { paddingVertical: 16, paddingHorizontal: 20 },
  h: { ...heading(600), textTransform: "none", flex: 1, lineHeight: 28, color: C.white, letterSpacing: 0.2 },
  link: { ...body(600), fontSize: 13, lineHeight: 18, color: C.sand, textDecorationLine: "underline" },
  close: { width: 44, height: 44, borderWidth: 1.5, borderColor: C.mist, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  closeDesk: { width: 32, height: 32 },
  scroll: { flex: 1 },
  day: { ...body(600), fontSize: 11, lineHeight: 14, letterSpacing: 0.9, textTransform: "uppercase", color: C.dusk,
    paddingTop: 14, paddingBottom: 8, paddingHorizontal: 16 },
  row: { flexDirection: "row", gap: 12, paddingVertical: 12, paddingHorizontal: 16, borderTopWidth: 1, borderColor: C.mist },
  rowUnread: { backgroundColor: "rgba(255,184,107,0.06)" },
  rowHover: { backgroundColor: C.slate },
  icon: { width: 34, height: 34, borderRadius: 999, backgroundColor: C.slate, borderWidth: 1, borderColor: C.mist,
    alignItems: "center", justifyContent: "center", flexShrink: 0 },
  text: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  title: { ...body(500), flex: 1, fontSize: 14, lineHeight: 20, color: C.paper },
  titleUnread: { ...body(700), color: C.white },
  time: { ...body(500), fontSize: 12, lineHeight: 16, color: C.dusk },
  message: { ...body(400), fontSize: 13, lineHeight: 19, color: C.dusk, marginTop: 2 },
  messageUnread: { color: C.sand },
  dotCol: { width: 8, flexShrink: 0, paddingTop: 6 },
  dot: { width: 8, height: 8, borderRadius: 999, backgroundColor: C.amber },
  note: { padding: 16, gap: 8 },
  noteText: { ...body(400), fontSize: 13, lineHeight: 19, color: C.dusk },
  older: { padding: 16, borderTopWidth: 1, borderColor: C.mist },
  foot: { ...body(400), fontSize: 13, lineHeight: 19, color: C.dusk, padding: 16, borderTopWidth: 1, borderColor: C.mist },
});
