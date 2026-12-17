/**
 * The delivery log: one row per message, newest first, 50 at a time (a keyset page from the server, which leaves out
 * each row's history). Choosing a row reads that one message with its history for the panel beside the list.
 *
 * Speed and cost: the list is read when the tab opens and when a filter changes, never polled. The full record is read
 * only for the row an admin opens.
 */
import React, { useCallback, useRef, useState } from "react";
import { Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import Mail from "lucide-react-native/icons/mail";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { Badge, Button, Card, EmptyState, useAdminUi } from "@/src/features/admin-shell/ui";
import { sastDay, sastLocaleDateString, sastLocaleTimeString } from "@/src/utils/sast";
import {
  BASE, CHANNEL_NAME, EVENT_NAME, PROVIDER_SHORT, badgeOf, errorText, failedTry, held, reasonText,
  type Channel, type Delivery, type DeliveryPage, type DeliveryStatus,
} from "./api";
import { Chip, MONO, Note } from "./parts";

const TIME = { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false } as const;
const DATE = { day: "numeric", month: "short", year: "numeric" } as const;

/** Today's rows show the time; older ones the date too (SAST either way). */
function when(iso: string, today: string): string {
  const t = sastLocaleTimeString(iso, "en-ZA", TIME);
  return sastDay(iso) === today ? t : `${sastLocaleDateString(iso, "en-ZA", { day: "numeric", month: "short" })} ${t}`;
}

const eventName = (e: string) => EVENT_NAME[e] || e.replace(/_/g, " ").replace(/^./, (x) => x.toUpperCase());
/** The provider only once a try reached it: a queued or skipped row went nowhere. */
const providerOf = (d: Delivery) => (d.attempts > 0 ? PROVIDER_SHORT[d.provider] : "—");

const HISTORY_TEXT: Record<DeliveryStatus, string> = {
  queued: "Queued", deferred: "Waiting", sending: "Handed to the provider", accepted: "Accepted by the provider",
  failed: "Refused", uncertain: "Outcome unknown", expired: "Expired", skipped: "Skipped", dead: "Given up",
};

type Filter = { channel: Channel | null; status: DeliveryStatus | null };

function Detail({ row, loading, error }: { row: Delivery | null; loading: boolean; error: string | null }) {
  const { c } = useAdminUi();
  if (error) return <Card testID="notifications-detail"><Text style={{ color: c.danger, fontSize: 13 }}>{error}</Text></Card>;
  if (!row) {
    return (
      <Card testID="notifications-detail">
        <Text style={{ color: c.textSecondary, fontSize: 13 }}>
          {loading ? "Loading the message…" : "Choose a message to see what happened to it."}
        </Text>
      </Card>
    );
  }
  const badge = badgeOf(row);
  const provider = PROVIDER_SHORT[row.provider];
  const history = row.history || [];
  return (
    <Card testID="notifications-detail">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 15, fontWeight: "700" }}>
          {`${eventName(row.event)} · ${CHANNEL_NAME[row.channel]}`}
        </Text>
        <Badge label={badge.label} tone={badge.tone} />
      </View>
      <Text selectable style={{ color: c.textSecondary, fontSize: 12.5, fontFamily: MONO, marginTop: 2 }}>
        {`Ref ${row.id} · ${sastLocaleDateString(row.created_at, "en-ZA", DATE)}`}
      </Text>
      {row.provider_message_id ? (
        <Text selectable style={{ color: c.textSecondary, fontSize: 12.5, fontFamily: MONO, marginTop: 2 }}>
          {`${provider} id ${row.provider_message_id}`}
        </Text>
      ) : null}
      <View testID="notifications-timeline" style={{ borderLeftWidth: 2, borderLeftColor: c.border, marginTop: 16, marginLeft: 6, paddingLeft: 14 }}>
        {history.map((h, i) => {
          // Deferred straight after the hand-over, for a reason from the provider: that try failed on its settings
          // (#1281). A hold such as a pause is not a failed try (#1277 review).
          const failed = h.status === "deferred" && history[i - 1]?.status === "sending" && !held(h.reason);
          const dot = h.status === "accepted" || h.status === "queued" || h.status === "sending" ? c.ok
            : failed || h.status === "failed" || h.status === "dead" ? c.danger : c.warn;
          return (
            <View key={`${h.at}-${i}`} style={{ paddingBottom: 12 }}>
              <View style={{ position: "absolute", left: -21, top: 5, width: 10, height: 10, borderRadius: 5, backgroundColor: dot }} />
              <Text style={{ color: c.text, fontSize: 14 }}>
                {failed ? "Failed" : HISTORY_TEXT[h.status]}{h.reason ? `: ${reasonText(h.reason).replace(/^./, (x) => x.toLowerCase())}` : ""}
              </Text>
              <Text style={{ color: c.textDisabled, fontSize: 12 }}>{`${sastLocaleTimeString(h.at, "en-ZA", TIME)} SAST`}</Text>
            </View>
          );
        })}
      </View>
      {row.status === "uncertain" ? (
        <>
          <Note tone="warn" style={{ marginVertical: 12 }} testID="notifications-detail-uncertain">
            {`${provider === "Mail server" ? "The mail server" : provider} may have accepted this message. It is never sent again on its own, to avoid a second copy${row.channel === "sms" ? " and charge" : ""}.`}
          </Note>
          <Text style={{ color: c.textSecondary, fontSize: 13, lineHeight: 19 }}>
            {"Check the provider's record using the reference above before sending anything again."}
          </Text>
        </>
      ) : failedTry(row) ? (
        <Note tone="warn" style={{ marginTop: 12 }} testID="notifications-detail-failed-try">
          {`${provider === "Mail server" ? "The mail server" : provider} refused it before taking the message, so nothing was sent. Fix the settings in Channels and providers; it goes again on its own once they work.`}
        </Note>
      ) : row.status === "dead" ? (
        <Note style={{ marginTop: 12 }} testID="notifications-detail-dead">
          {`Given up after ${row.attempts} ${row.attempts === 1 ? "attempt" : "attempts"}. Each failure came before the provider took the message, so nothing was sent.`}
        </Note>
      ) : null}
    </Card>
  );
}

function StatusBadge({ d }: { d: Delivery }) {
  const b = badgeOf(d);
  return <Badge label={b.label} tone={b.tone} />;
}

export function DeliveryLogTab() {
  const { c } = useAdminUi();
  const [width, setWidth] = useState(0);
  const [filter, setFilter] = useState<Filter>({ channel: null, status: null });
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Delivery | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const reads = useRef(0);
  const today = sastDay(new Date().toISOString());

  const query = useCallback((f: Filter, next?: string | null) => {
    const q = new URLSearchParams();
    if (f.channel) q.set("channel", f.channel);
    if (f.status) q.set("status", f.status);
    if (next) q.set("cursor", next);
    const s = q.toString();
    return `${BASE}/deliveries${s ? `?${s}` : ""}`;
  }, []);

  // The first page for the current filters; a new filter reads again. State is set only when the answer arrives
  // (useLoadOnOpen), and a "Load more" still running for the old filters is dropped.
  const firstPage = useCallback(() => apiFetch(query(filter)) as Promise<DeliveryPage>, [filter, query]);
  const reading = useLoadOnOpen(firstPage, {
    apply: (p) => { reads.current += 1; setRows(p.deliveries); setCursor(p.next_cursor); setError(null); },
    fail: (e) => { reads.current += 1; setRows(null); setCursor(null); setError(errorText(e)); },
  });

  // A new filter makes any "Load more" still running stale at once: its page, its error and its spinner are dropped,
  // and Load more stays hidden until the new first page is in, so the old cursor is never used with the new filters.
  const pick = (next: (f: Filter) => Filter) => {
    reads.current += 1;
    setMore(false);
    setFilter(next);
  };

  const loadMore = async () => {
    if (!cursor || reading) return;
    setMore(true);
    const n = reads.current;
    try {
      const p = (await apiFetch(query(filter, cursor))) as DeliveryPage;
      if (n === reads.current) { setRows((r) => [...(r || []), ...p.deliveries]); setCursor(p.next_cursor); setError(null); }
    } catch (e) {
      if (n === reads.current) setError(errorText(e));
    } finally {
      if (n === reads.current) setMore(false);
    }
  };

  // Only the message opened last may fill the panel: an earlier answer that lands late is dropped.
  const wanted = useRef<string | null>(null);
  const open = async (id: string) => {
    wanted.current = id;
    setSelected(id);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const d = (await apiFetch(`${BASE}/deliveries/${encodeURIComponent(id)}`)) as Delivery;
      if (wanted.current === id) setDetail(d);
    } catch (e) {
      if (wanted.current === id) setDetailError(errorText(e));
    } finally {
      if (wanted.current === id) setDetailLoading(false);
    }
  };

  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);
  const stacked = width > 0 && width < 1000; // the design's single column: the detail first, then the list
  const cards = width > 0 && width < 640; // phones: each message is a card

  const chips = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
      <Chip testID="notifications-filter-all-channels" label="All channels" on={!filter.channel} onPress={() => pick((f) => ({ ...f, channel: null }))} />
      <Chip testID="notifications-filter-email" label="Email" on={filter.channel === "email"} onPress={() => pick((f) => ({ ...f, channel: "email" }))} />
      <Chip testID="notifications-filter-sms" label="SMS" on={filter.channel === "sms"} onPress={() => pick((f) => ({ ...f, channel: "sms" }))} />
      <Chip testID="notifications-filter-all-statuses" label="All statuses" on={!filter.status} onPress={() => pick((f) => ({ ...f, status: null }))} />
      <Chip testID="notifications-filter-uncertain" label="Needs review" on={filter.status === "uncertain"} onPress={() => pick((f) => ({ ...f, status: "uncertain" }))} />
      <Chip testID="notifications-filter-waiting" label="Waiting" on={filter.status === "deferred"} onPress={() => pick((f) => ({ ...f, status: "deferred" }))} />
      <Chip testID="notifications-filter-dead" label="Dead" on={filter.status === "dead"} onPress={() => pick((f) => ({ ...f, status: "dead" }))} />
    </View>
  );

  const cols: { key: string; label: string; flex: number; render: (d: Delivery) => React.ReactNode }[] = [
    { key: "time", label: "Time", flex: 1.1, render: (d) => <Text style={{ color: c.text, fontSize: 13, fontVariant: ["tabular-nums"] }}>{when(d.created_at, today)}</Text> },
    { key: "event", label: "Event", flex: 1.3, render: (d) => <Text style={{ color: c.text, fontSize: 13, textDecorationLine: "underline" }}>{eventName(d.event)}</Text> },
    { key: "channel", label: "Channel", flex: 0.7, render: (d) => <Text style={{ color: c.text, fontSize: 13 }}>{CHANNEL_NAME[d.channel]}</Text> },
    { key: "to", label: "To", flex: 1.3, render: (d) => <Text numberOfLines={1} style={{ color: c.text, fontSize: 12.5, fontFamily: MONO }}>{d.destination}</Text> },
    { key: "provider", label: "Provider", flex: 1, render: (d) => <Text style={{ color: c.text, fontSize: 13 }}>{providerOf(d)}</Text> },
    { key: "status", label: "Status", flex: 1.2, render: (d) => <StatusBadge d={d} /> },
    { key: "tries", label: "Tries", flex: 0.5, render: (d) => <Text style={{ color: c.text, fontSize: 13, fontVariant: ["tabular-nums"] }}>{d.attempts}</Text> },
  ];

  let list: React.ReactNode;
  if (reading) list = <Card><EmptyState icon={Mail} title="Loading the delivery log…" /></Card>;
  else if (error && !rows) list = <Card><EmptyState icon={Mail} title="Couldn't load the delivery log" detail={error} /></Card>;
  else if (!rows) list = <Card><EmptyState icon={Mail} title="Loading the delivery log…" /></Card>;
  else if (!rows.length) {
    list = (
      <Card>
        <EmptyState icon={Mail} title={filter.channel || filter.status ? "No messages match" : "No messages yet"}
          detail={filter.channel || filter.status ? "Try another filter." : "Send a test from Channels and providers to see it here."} />
      </Card>
    );
  } else if (cards) {
    list = (
      <View style={{ gap: 10 }}>
        {rows.map((d) => (
          <Pressable key={d.id} testID={`notifications-row-${d.id}`} accessibilityRole="button" accessibilityState={{ selected: selected === d.id }}
            onPress={() => void open(d.id)}
            style={{ borderWidth: 1, borderColor: selected === d.id ? c.text : c.border, backgroundColor: selected === d.id ? c.cardElev : c.card,
              borderRadius: 10, padding: 12, gap: 5 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ color: c.text, fontSize: 13, fontWeight: "600", flex: 1 }}>{eventName(d.event)}</Text>
              <Text style={{ color: c.textSecondary, fontSize: 13, fontVariant: ["tabular-nums"] }}>{when(d.created_at, today)}</Text>
            </View>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
              <Text style={{ color: c.textSecondary, fontSize: 13 }}>{CHANNEL_NAME[d.channel]}</Text>
              <StatusBadge d={d} />
            </View>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
              <Text numberOfLines={1} style={{ color: c.text, fontSize: 12.5, fontFamily: MONO, flex: 1 }}>{d.destination}</Text>
              <Text style={{ color: c.textSecondary, fontSize: 13 }}>{providerOf(d)}</Text>
            </View>
            <Text style={{ color: c.textSecondary, fontSize: 13 }}>{`Attempts · ${d.attempts}`}</Text>
          </Pressable>
        ))}
      </View>
    );
  } else {
    list = (
      <Card flush testID="notifications-log-table">
        <View style={{ flexDirection: "row", paddingHorizontal: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: c.border }}>
          {cols.map((col) => (
            <Text key={col.key} style={{ flex: col.flex, color: c.textSecondary, fontSize: 12, fontWeight: "600", paddingHorizontal: 0 }}>{col.label}</Text>
          ))}
        </View>
        {rows.map((d) => (
          <Pressable key={d.id} testID={`notifications-row-${d.id}`} accessibilityRole="button" accessibilityState={{ selected: selected === d.id }}
            onPress={() => void open(d.id)}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
              flexDirection: "row", alignItems: "center", paddingHorizontal: 8, minHeight: 42, paddingVertical: 10,
              borderBottomWidth: 1, borderBottomColor: c.border,
              backgroundColor: selected === d.id || hovered ? c.cardElev : "transparent",
            })}>
            {cols.map((col) => <View key={col.key} style={{ flex: col.flex, minWidth: 0, paddingRight: 8 }}>{col.render(d)}</View>)}
          </Pressable>
        ))}
      </Card>
    );
  }

  const detailPane = <Detail row={detail} loading={detailLoading} error={detailError} />;
  return (
    <View onLayout={onLayout} testID="notifications-log">
      {chips}
      <View style={{ flexDirection: stacked ? "column" : "row", gap: 16, alignItems: "flex-start" }}>
        {stacked ? <View style={{ width: "100%" }}>{detailPane}</View> : null}
        <View style={{ flex: stacked ? undefined : 2.4, width: stacked ? "100%" : undefined, minWidth: 0 }}>
          {list}
          {cursor && !reading ? (
            <View style={{ flexDirection: "row", marginTop: 12 }}>
              <Button testID="notifications-log-more" label="Load more" loading={more} onPress={() => void loadMore()} />
            </View>
          ) : null}
          {error && rows && !reading ? <Text style={{ color: c.danger, fontSize: 13, marginTop: 8 }}>{error}</Text> : null}
        </View>
        {stacked ? null : <View style={{ flex: 1, minWidth: 290 }}>{detailPane}</View>}
      </View>
    </View>
  );
}
