import React, { useState } from "react";
import { Text, View } from "react-native";
import { fonts } from "@/src/theme";
import { formatDateTime, parseTime, type Level } from "../model";
import { Button, Card, Empty, Row, Segmented, StatusLabel, useLayout, useOpsStyles } from "../ui";
import { useSecurityData, type SecurityEvent } from "../useSecurityData";

const SIGNAL: Record<SecurityEvent["signal"], { title: string; detail: string }> = {
  honeypot: { title: "Tripwire hit", detail: "Opened a path no screen ever uses. Only something exploring the system finds it." },
  probing: { title: "Probing other records", detail: "Many requests refused in a few minutes: guessing at data it may not see." },
  breadth: { title: "Too many records", detail: "Opened far more records than a person could read in the time." },
  rate: { title: "Request flood", detail: "A sustained request rate no person produces." },
  automation: { title: "Script or AI agent", detail: "Signed in, but sent by a script or an AI agent, not the TradeAPP app." },
};
const LEVEL: Record<SecurityEvent["severity"], Level> = { critical: "down", high: "down", medium: "warn" };

/** Operations console → Security: what threat detection found, and the responses an admin can take. */
export function SecurityView({ enabled = true }: { enabled?: boolean }) {
  const { s, c } = useOpsStyles();
  const { wide } = useLayout();
  const sec = useSecurityData(enabled);
  const [show, setShow] = useState<"open" | "all">("open");
  const d = sec.data;
  if (!d) {
    return (
      <Card>
        <Empty icon="shield-outline" title={sec.error || "Loading security findings"} />
      </Card>
    );
  }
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
      {sec.error ? <Text style={[s.body, { color: c.danger }]}>{sec.error}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {tiles.map(([label, value, alert]) => (
          <View key={label} style={[s.card, { padding: 14, minWidth: wide ? 170 : 140, flexGrow: 1 }, alert && { borderColor: c.danger }]}>
            <Text style={[s.number, { fontSize: 24, fontWeight: "700" }, alert && { color: c.danger }]}>{value}</Text>
            <Text style={s.meta}>{label}</Text>
          </View>
        ))}
      </View>

      <Card
        title="Findings"
        hint="Bots and AI agents working through the system are held, signed out or locked automatically. Close a finding once it has been looked at."
        right={
          <Segmented label="Which findings" value={show} onChange={setShow}
            options={[{ value: "open", label: "Open", badge: d.summary.open || undefined }, { value: "all", label: "All" }]} />
        }
      >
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
                      <Button label="Lock" icon="lock-closed-outline" disabled={sec.busy} testID={`sec-lock-${e.id}`}
                        onPress={() => sec.userAction(e.user_id!, "lock")} />
                      <Button label="Sign out" icon="log-out-outline" disabled={sec.busy}
                        onPress={() => sec.userAction(e.user_id!, "sign-out")} />
                    </>
                  ) : null}
                  {e.status === "open" ? (
                    <Button label="Close" disabled={sec.busy} testID={`sec-close-${e.id}`} onPress={() => sec.closeEvent(e.id)} />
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
                <Button label={u.security_locked_at ? "Unlock" : "Release"} disabled={sec.busy} testID={`sec-unlock-${u.id}`}
                  onPress={() => sec.userAction(u.id, u.security_locked_at ? "unlock" : "release")} />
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
                <Button label="Release" disabled={sec.busy} onPress={() => sec.releaseAddress(a.ip)} />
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
