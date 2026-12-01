import React, { useState } from "react";
import { Text, View } from "react-native";
import { useAuth } from "@/src/context/AuthContext";
import { fonts } from "@/src/theme";
import { formatClock, formatDateTime, parseTime, type Level } from "../model";
import { Button, Card, Empty, Row, Segmented, StatusLabel, useLayout, useOpsStyles } from "../ui";
import { useSecurityData, type SecurityEvent, type Target, type UserAction } from "../useSecurityData";
import { ConfirmAction } from "./ConfirmAction";

const SIGNAL: Record<SecurityEvent["signal"], { title: string; detail: string }> = {
  honeypot: { title: "Tripwire hit", detail: "Opened a path no screen ever uses. Only something exploring the system finds it." },
  probing: { title: "Probing other records", detail: "Many requests refused in a few minutes: guessing at data it may not see." },
  breadth: { title: "Too many records", detail: "Opened far more records than a person could read in the time." },
  rate: { title: "Request flood", detail: "A sustained request rate no person produces." },
  automation: {
    title: "Script or AI agent",
    detail: "Signed in with a script's or an AI agent's user agent. Recorded only: a user agent alone proves nothing.",
  },
};
const LEVEL: Record<SecurityEvent["severity"], Level> = { critical: "down", high: "down", medium: "warn", low: "none" };

/** Operations console → Security: what threat detection found, and the responses an admin can take. */
export function SecurityView({ enabled = true }: { enabled?: boolean }) {
  const { user } = useAuth();
  // A different signed-in user starts from nothing: the old reading, outcome and any open dialog are gone.
  return <SecurityPanel key={user?.id ?? ""} enabled={enabled} />;
}

function SecurityPanel({ enabled }: { enabled: boolean }) {
  const { s, c } = useOpsStyles();
  const { wide } = useLayout();
  const sec = useSecurityData(enabled);
  const [show, setShow] = useState<"open" | "all">("open");
  const [confirming, setConfirming] = useState<Target | null>(null);
  const d = sec.data;
  if (!d) {
    return (
      <Card>
        <Empty icon="shield-outline" title={sec.failing ? "Security findings are unavailable. Retrying." : "Loading security findings"} />
      </Card>
    );
  }
  const off = sec.busy || sec.stale; // no actions on a reading that may be out of date
  const updated = formatClock(sec.receivedAt, true);
  const events = d.events.filter((e) => show === "all" || e.status === "open");
  const tiles: [string, number, boolean][] = [
    ["Findings, 7 days", d.summary.events, false],
    ["Open", d.summary.open, d.summary.open > 0],
    ["Locked accounts", d.summary.locked_users, d.summary.locked_users > 0],
    ["Accounts on hold", d.summary.held_users, false],
    ["Blocked addresses", d.summary.blocked_addresses, false],
  ];

  return (
    <View style={{ gap: 16 }}>
      {confirming ? (
        <ConfirmAction target={confirming} busy={off} onSubmit={sec.submit} onCancel={() => setConfirming(null)} />
      ) : null}
      <Text accessibilityLiveRegion="polite" style={[s.meta, sec.failing && { color: c.danger }]}>
        {sec.failing
          ? `Security findings are unavailable. Showing what was known at ${updated}; actions are off until they load again.`
          : `Last updated ${updated}`}
      </Text>
      {sec.outcome ? (
        <Text accessibilityLiveRegion="polite" style={[s.body, sec.outcome.tone !== "ok" && { color: c.danger }]}>
          {sec.outcome.text}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {tiles.map(([label, value, alert]) => (
          <View key={label} style={[s.card, { padding: 14, minWidth: wide ? 170 : 140, flexGrow: 1 }, alert && { borderColor: c.danger }]}>
            <Text style={[s.number, { fontSize: 24, fontWeight: "700" }, alert && { color: c.danger }]}>
              {sec.failing ? "Unavailable" : value}
            </Text>
            <Text style={s.meta}>{label}</Text>
          </View>
        ))}
      </View>

      <Card
        title="Findings"
        hint="Scripts and AI agents that probe or sweep records are slowed down automatically; only a tripwire locks an account. Close a finding once it has been looked at."
        right={
          <Segmented label="Which findings" value={show} onChange={setShow}
            options={[{ value: "open", label: "Open", badge: d.summary.open || undefined }, { value: "all", label: "All" }]} />
        }
      >
        {d.summary.events > d.events.length ? (
          <Text style={s.meta}>{`Showing the latest ${d.events.length} of ${d.summary.events}.`}</Text>
        ) : null}
        {events.length ? (
          <View style={{ marginTop: -6 }}>
            {events.map((e, i) => (
              <Row key={e.id} first={i === 0}>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <StatusLabel level={LEVEL[e.severity]} label={`${SIGNAL[e.signal]?.title ?? e.signal} · ${e.severity}`} />
                  <Text style={s.body}>{e.email ? `${e.email}${e.role ? ` (${e.role})` : ""}` : "Not signed in"} · {e.ip}</Text>
                  <Text style={s.meta}>{SIGNAL[e.signal]?.detail}</Text>
                  <Text style={[s.meta, { fontFamily: fonts.mono }]} numberOfLines={1}>{`${e.method ?? ""} ${e.path}`}</Text>
                  <Text style={s.meta} numberOfLines={1}>{e.user_agent || "No user agent"}</Text>
                  <Text style={s.meta}>{formatDateTime(parseTime(e.at))} · {e.action}</Text>
                </View>
                <View style={{ gap: 6, alignItems: "flex-end" }}>
                  {e.user_id ? (
                    <>
                      <Button label="Lock" icon="lock-closed-outline" disabled={off} testID={`sec-lock-${e.id}`}
                        onPress={() => setConfirming(userTarget(e.user_id!, "lock", e.email, e.role))} />
                      <Button label="Sign out" icon="log-out-outline" disabled={off} testID={`sec-signout-${e.id}`}
                        onPress={() => setConfirming(userTarget(e.user_id!, "sign-out", e.email, e.role))} />
                    </>
                  ) : null}
                  {e.status === "open" ? (
                    <Button label="Close" disabled={off} testID={`sec-close-${e.id}`} onPress={() => void sec.closeEvent(e.id)} />
                  ) : (
                    <Text style={s.meta}>Closed</Text>
                  )}
                </View>
              </Row>
            ))}
          </View>
        ) : (
          <Empty icon="shield-checkmark-outline" title={show === "open" ? "No open findings" : "No findings in the last 7 days"} />
        )}
      </Card>

      <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
        <Card title="Locked or held accounts" hint="A hold lapses after 15 minutes. A lock stays until it is lifted here."
          style={wide ? { flex: 1 } : undefined}>
          {d.restricted_users.length ? (
            d.restricted_users.map((u, i) => (
              <Row key={u.id} first={i === 0}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={s.body}>{u.email}</Text>
                  <Text style={s.meta}>
                    {u.security_locked_at ? `Locked ${formatDateTime(parseTime(u.security_locked_at))}`
                      : `On hold until ${formatDateTime(parseTime(u.security_hold_until))}`}
                  </Text>
                </View>
                <Button label={u.security_locked_at ? "Unlock" : "Release"} disabled={off} testID={`sec-unlock-${u.id}`}
                  onPress={() => setConfirming(userTarget(u.id, u.security_locked_at ? "unlock" : "release", u.email, u.role))} />
              </Row>
            ))
          ) : (
            <Empty icon="person-outline" title="No accounts locked or on hold" />
          )}
        </Card>
        <Card title="Blocked addresses" hint="Addresses that tripped a check while signed out." style={wide ? { flex: 1 } : undefined}>
          {d.blocked_addresses.length ? (
            d.blocked_addresses.map((a, i) => (
              <Row key={a.ip} first={i === 0}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[s.body, { fontFamily: fonts.mono }]}>{a.ip}</Text>
                  <Text style={s.meta}>Until {formatDateTime(parseTime(a.until))}</Text>
                </View>
                <Button label="Release" disabled={off} testID={`sec-address-${a.ip}`}
                  onPress={() => setConfirming({ kind: "address", ip: a.ip, label: a.ip })} />
              </Row>
            ))
          ) : (
            <Empty icon="globe-outline" title="No addresses blocked" />
          )}
        </Card>
      </View>
    </View>
  );
}

function userTarget(id: string, action: UserAction, email?: string | null, role?: string | null): Target {
  return { kind: "user", id, action, label: email || id, admin: role === "admin" };
}
