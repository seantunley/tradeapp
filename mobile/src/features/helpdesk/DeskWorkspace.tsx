import React, { useCallback, useEffect, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Headset from "lucide-react-native/icons/headset";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import LogOut from "lucide-react-native/icons/log-out";
import { apiFetch } from "@/src/api";
import NotificationPreferencesSection from "@/src/components/profile/NotificationPreferencesSection";
import { useAuth, type User } from "@/src/context/AuthContext";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { isAppVisible, onAppVisible } from "@/src/utils/appVisible";
import { sastLocaleString } from "@/src/utils/sast";
import { Badge, Button, useAdminUi } from "../admin-shell/ui";
import { YourSignIn } from "../admin-users/YourSignIn";
import { categoryLabels, listTickets, statusLabels, validTicketId, type Ticket, type TicketPage } from "./api";
import { DeskTicket, type Draft } from "./DeskTicket";
import { TicketSelect } from "./TicketSelect";

const views = {
  all: "All tickets", new: "New", unassigned: "Unassigned", mine: "My tickets", open: "Open",
  waiting: "Awaiting dealer", overdue: "Overdue", resolved: "Resolved", closed: "Closed",
  bug: "Bugs", feature: "Features",
};

/** Compare a single server timestamp. Never poll a ticket or replace a draft when an update arrives. */
function QueueNotice({ latest, refresh }: { latest: string | null; refresh: () => void }) {
  const { c } = useAdminUi();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let running = false;
    let changed = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (controller.signal.aborted || running || changed) return;
      clearTimeout(timer);
      if (!isAppVisible()) return; // returning to the foreground starts the next check
      running = true;
      try {
        const result = await apiFetch("/api/helpdesk/updates", { signal: controller.signal });
        if (controller.signal.aborted) return;
        changed = result.latest !== latest;
        setNotice(changed ? "New activity in the ticket queue" : "");
      } catch {
        if (!controller.signal.aborted) setNotice("Couldn’t check for updates");
      } finally {
        running = false;
        if (!controller.signal.aborted && !changed) timer = setTimeout(check, 60000);
      }
    };
    timer = setTimeout(check, 60000);
    const unsubscribe = onAppVisible(() => void check());
    return () => { controller.abort(); clearTimeout(timer); unsubscribe(); };
  }, [latest]);
  if (!notice) return null;
  return <View style={[styles.line, { backgroundColor: c.infoBg, paddingHorizontal: 16, paddingVertical: 8 }]}>
    <Text accessibilityLiveRegion="polite" style={{ color: c.text }}>{notice}</Text>
    <Button label="Refresh queue" size="small" onPress={refresh} />
  </View>;
}

function Row({ ticket: t, current, select }: { ticket: Ticket; current: boolean; select: () => void }) {
  const { c } = useAdminUi();
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: current }} onPress={select}
    testID={"ticket-" + t.id} style={({ pressed }) => [styles.row, { backgroundColor: current || pressed ? c.cardElev : c.card,
      borderBottomColor: c.border, borderLeftColor: current ? c.primary : "transparent" }]}>
    <View style={styles.line}>
      <Badge label={statusLabels[t.status]} tone={t.status === "new" ? "ok" : t.status === "open" ? "info" : "neutral"} />
      {(t.priority === "urgent" || t.priority === "high") && <Badge label={t.priority === "urgent" ? "Urgent" : "High"} tone="danger" />}
      {t.overdue && <Badge label="Overdue" tone="warn" />}
      <Text style={{ color: c.textSecondary, fontSize: 12 }}>{sastLocaleString(t.updated_at, "en-ZA",
        { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</Text>
    </View>
    <Text numberOfLines={2} style={{ color: c.text, fontSize: 16, fontWeight: "700" }}>{t.subject}</Text>
    <Text numberOfLines={1} style={{ color: c.text }}>{t.public ? "Unverified request" : t.dealer || t.requester}</Text>
    <Text style={{ color: c.textSecondary, fontSize: 12 }}>{categoryLabels[t.category]} · {t.assignee || "Unassigned"}</Text>
  </Pressable>;
}

export function DeskWorkspace({ user }: { user: User }) {
  const { c } = useAdminUi();
  const { logout } = useAuth();
  const wide = useWindowDimensions().width >= 940;
  const [settings, setSettings] = useState(false);
  const [queue, setQueue] = useState<{view: keyof typeof views; pages: number[]}>({ view: "all", pages: [0] });
  const { view, pages } = queue;
  const offset = pages[pages.length - 1];
  // An object, so choosing the open ticket again reads it again.
  const [opened, setOpened] = useState<{ id: string }>();
  const selected = opened?.id;
  // What is typed on each ticket, so opening another one doesn't lose it. Only in memory, and only for this sign-in:
  // the page makes a new workspace for the next one.
  const [drafts] = useState(() => new Map<string, Draft>());
  const request = useCallback(() => listTickets(queue.view, queue.pages[queue.pages.length - 1]), [queue]);
  const [page, setPage] = useState<TicketPage>();
  const [error, setError] = useState(false);
  const [changed, setChanged] = useState(false);
  const refresh = useCallback(() => setQueue(q => ({ ...q })), []);
  const loading = useLoadOnOpen(request, {
    apply: next => {
      setChanged(!!page && next.tickets.some(t => !page.tickets.some(p => p.id === t.id && p.version === t.version)));
      setPage(next);
      setError(false);
    },
    fail: (e) => {
      if (e?.status === 403 || e?.status === 401) { setPage(undefined); setOpened(undefined); }
      setError(true);
    },
  });
  // A tapped notification puts its ticket in the address (#1562). It opens at the top of All tickets, whatever was
  // filtered; one that is open already is read again and keeps its draft. Then the address is cleared.
  const router = useRouter();
  const { ticket: tapped } = useLocalSearchParams<{ ticket?: string }>();
  const [seen, setSeen] = useState<string>();
  if (tapped !== seen) {
    setSeen(tapped);
    if (validTicketId(tapped)) {
      setSettings(false);
      setOpened({ id: tapped });
      setQueue({ view: "all", pages: [0] });
    }
  }
  useEffect(() => {
    if (tapped) router.setParams({ ticket: undefined, push_event: undefined });
  }, [tapped, router]);
  const change = (v: keyof typeof views, steps: number[]) => {
    setPage(undefined);
    setOpened(undefined);
    setQueue({ view: v, pages: steps });
  };
  const selectedVersion = page?.tickets.find(t => t.id === selected)?.version;
  const manager = user.role === "helpdesk_manager";
  return <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
    <View style={[styles.header, { borderBottomColor: c.border, backgroundColor: c.paper }]}>
      <View style={styles.line}>
        <Headset color={c.primary} size={26} />
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 23, fontWeight: "700" }}>TradeApp Helpdesk</Text>
        <Badge label={manager ? "Manager" : "Agent"} tone="ok" />
      </View>
      <View style={styles.line}>
        {wide && <Text style={{ color: c.textSecondary }}>{user.email}</Text>}
        <Button label={settings ? "Tickets" : "Settings"} onPress={() => setSettings(!settings)} />
        <Button label="Sign out" variant="ghost" icon={LogOut} onPress={() => void logout()} />
      </View>
    </View>
    {!settings && !loading && page && <QueueNotice latest={page.latest} refresh={refresh} />}
    {settings ? <ScrollView contentContainerStyle={{ padding: 20 }}>
      <NotificationPreferencesSection colors={c} />
      <YourSignIn />
    </ScrollView> :
      <View style={{ flex: 1, flexDirection: "row" }}>
        {(wide || !selected) && <View style={{ width: wide ? 390 : "100%", borderRightColor: c.border, borderRightWidth: 1 }}>
          <ScrollView contentContainerStyle={{ paddingBottom: 20 }} keyboardShouldPersistTaps="handled">
            <View style={{ padding: 16, gap: 12 }}>
              <View style={[styles.line, { justifyContent: "space-between" }]}>
                <Text style={{ fontWeight: "700", color: c.text, fontSize: 18 }}>Ticket queue</Text>
                <Button label="Refresh" size="small" icon={RefreshCw} onPress={refresh} disabled={loading} />
              </View>
              <TicketSelect title="Filter tickets" colors={c} value={view} options={Object.keys(views) as (keyof typeof views)[]}
                label={v => views[v] + (page?.counts[v] != null ? " (" + page.counts[v] + ")" : "")}
                onChange={v => change(v, [0])} />
              <Text accessibilityLiveRegion="polite" style={{ color: error ? c.danger : c.textSecondary, fontSize: 13 }}>
                {loading ? "Checking for updates…" : error ? "Couldn’t load tickets. Refresh to retry." :
                  changed ? "Tickets updated · Latest changes first" : "Latest changes first"}
              </Text>
            </View>
            {page?.tickets.map(ticket => <Row key={ticket.id} ticket={ticket} current={ticket.id === selected}
              select={() => setOpened({ id: ticket.id })} />)}
            {page && !page.tickets.length && <Text style={{ padding: 16, color: c.textSecondary }}>No tickets here.</Text>}
            <View style={[styles.line, { paddingHorizontal: 16, marginTop: 12 }]}>
              {pages.length > 1 && <Button label="Previous" onPress={() => change(view, pages.slice(0, -1))} />}
              {page?.more && <Button label="Next" onPress={() => change(view, [...pages, offset + page.tickets.length])} />}
            </View>
          </ScrollView>
        </View>}
        {opened ? <DeskTicket key={opened.id} opened={opened} drafts={drafts} manager={manager} userId={user.id} latest={selectedVersion}
          onClose={() => setOpened(undefined)} onChange={refresh} /> :
          wide && <View style={{ flex: 1, padding: 30, gap: 10 }}>
            <Text style={{ color: c.text, fontWeight: "700", fontSize: 24 }}>Queue overview</Text>
            {page && <View style={styles.line} accessibilityLiveRegion="polite">
              {(["new", "unassigned", "overdue"] as const).map(v => (
                <Pressable key={v} accessibilityRole="button" onPress={() => change(v, [0])}
                  style={({ pressed }) => ({ flex: 1, minWidth: 120, padding: 18, gap: 6, borderRadius: 12, borderWidth: 1,
                    borderColor: view === v ? c.primary : c.border, backgroundColor: pressed ? c.cardElev : c.card })}>
                  <Text style={{ color: c.textSecondary, fontWeight: "600" }}>{views[v]}</Text>
                  <Text style={{ color: v === "overdue" && page.counts[v] ? c.warn : c.primary, fontSize: 30, fontWeight: "700" }}>
                    {page.counts[v] || 0}
                  </Text>
                </Pressable>
              ))}
            </View>}
            <Text style={{ color: c.textSecondary }}>Choose a ticket from the queue to read the conversation, take ownership or add a private note.</Text>
          </View>}
      </View>}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingVertical: 12, flexDirection: "row", flexWrap: "wrap", alignItems: "center",
    justifyContent: "space-between", gap: 10, borderBottomWidth: 1 },
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  row: { padding: 16, gap: 7, borderBottomWidth: 1, borderLeftWidth: 3 },
});
