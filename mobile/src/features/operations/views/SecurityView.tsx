import { DesktopRegister } from "./DesktopRegister";
import React, { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { useAuth } from "@/src/context/AuthContext";
import { fonts } from "@/src/theme";
import { formatClock, formatDateTime, parseTime, type Level } from "../model";
import { Button, Card, DesktopConsole, Empty, Row, Segmented, StatusLabel, useLayout, useOpsStyles } from "../ui";
import { useSecurityData, type SecurityEvent, type Target, type UserAction } from "../useSecurityData";
import { ConfirmAction, MFA_UNAVAILABLE } from "./ConfirmAction";
import { FixForm, remediate } from "../remediation";

const SIGNAL: Record<SecurityEvent["signal"], { title: string; detail: string }> = {
  honeypot: { title: "Tripwire hit", detail: "Opened a path no screen ever uses. Only something exploring the system finds it." },
  probing: { title: "Probing other records", detail: "Many requests refused in a few minutes: guessing at data it may not see." },
  breadth: { title: "Too many records", detail: "Opened far more records than a person could read in the time." },
  rate: { title: "Request flood", detail: "A sustained request rate no person produces." },
  budget: {
    title: "Read budget used up",
    detail: "Read more cars, photos, lists or reports in an hour than a person does. Answered 429 until the hour ends.",
  },
  automation: {
    title: "Script or AI agent",
    detail: "Signed in with a script's or an AI agent's user agent. Recorded only: a user agent alone proves nothing.",
  },
  dropped: {
    title: "Findings not recorded",
    detail: "More low or medium findings in a minute than are kept; only how many were dropped was recorded.",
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
  const desktop = React.useContext(DesktopConsole);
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
  const events = sec.events.filter((e) => show === "all" || e.status === "open");
  const restrictedTotal = d.summary.locked_users + d.summary.held_users;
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
      {d.mode === "observe" ? (
        <Text style={s.meta}>Observe mode: threat detection records findings without automatic throttling, holds or locks. Independent sign-in and API protections still apply.</Text>
      ) : null}
      {sec.needsMfa ? (
        <Text accessibilityLiveRegion="polite" style={[s.meta, { color: c.danger }]}>
          {`Actions need a passkey or authenticator-code sign-in in the last 10 minutes. ${MFA_UNAVAILABLE}`}
        </Text>
      ) : null}
      {sec.outcome ? (
        <Text accessibilityLiveRegion="polite" style={[s.body, sec.outcome.tone !== "ok" && { color: c.danger }]}>
          {sec.outcome.text}
        </Text>
      ) : null}
      {desktop ? <DesktopRegister title="Security activity" panel="Review access" icon="shield-outline"
        columns={["Control","Count","Period","Review"]} period={updated} stale={sec.failing}
        guide="Review findings by time and account. Confirm the account owner before deciding whether to release a hold."
        link={["runbooks","Runbooks"]} rows={tiles.map(([name,value],i) => ({
          id:name,values:[i ? name : "Findings",value,i ? "Current" : "7 days",value ? "Review" : "None"],accent:3,level:value ? "warn" : "none"
        }))}/> : <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {tiles.map(([label, value, alert]) => (
          <View key={label} style={[s.card, { padding: 14, minWidth: wide ? 170 : 140, flexGrow: 1 }, alert && { borderColor: c.danger }]}>
            <Text style={[s.number, { fontSize: 24, fontWeight: "700" }, alert && { color: c.danger }]}>
              {sec.failing ? "Unavailable" : value}
            </Text>
            <Text style={s.meta}>{label}</Text>
          </View>
        ))}
      </View>}

      <Card
        title="Findings"
        hint={d.mode === "enforce" ? "Threat detection can throttle, hold or lock accounts automatically. Close a finding once reviewed." : "Threat detection records findings without automatic enforcement. Independent sign-in and API rate limits still apply."}
        right={
          <Segmented label="Which findings" value={show} onChange={setShow}
            options={[{ value: "open", label: "Open", badge: d.summary.open || undefined }, { value: "all", label: "All" }]} />
        }
      >
        {d.summary.events > sec.events.length ? (
          <Text style={s.meta}>{`Showing the latest ${sec.events.length} of ${d.summary.events}.`}</Text>
        ) : null}
        {events.length ? (
          <View style={{ marginTop: -6 }}>
            {events.map((e, i) => (
              <Row key={e.id} first={i === 0}>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <StatusLabel level={LEVEL[e.severity]} label={`${SIGNAL[e.signal]?.title ?? e.signal} · ${e.severity}`} />
                  {e.signal !== "dropped" ? (
                    <Text style={s.body}>{e.email ? `${e.email}${e.role ? ` (${e.role})` : ""}` : "Not signed in"} · {e.ip}</Text>
                  ) : null}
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
                    <Button label="Close" disabled={off} testID={`sec-close-${e.id}`}
                      onPress={() => setConfirming({ kind: "event", id: e.id, label: SIGNAL[e.signal]?.title ?? e.signal })} />
                  ) : (
                    <Text style={s.meta}>Closed</Text>
                  )}
                </View>
              </Row>
            ))}
          </View>
        ) : (
          <Empty icon="shield-checkmark-outline" title={show === "open" ? (sec.hasMore ? "No open findings in those loaded" : "No open findings") : "No findings in the last 7 days"} />
        )}
        {sec.hasMore ? (
          <View style={{ alignItems: "flex-start", marginTop: 8 }}>
            <Button label="Load more" icon="chevron-down-outline" disabled={off} testID="sec-load-more" onPress={() => void sec.loadMore()} />
          </View>
        ) : null}
      </Card>

      <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
        <Card title="Locked or held accounts" hint="A hold lapses after 15 minutes. A lock stays until it is lifted here."
          style={wide ? { flex: 1 } : undefined}>
          {d.truncated?.restricted_users ? (
            <Text style={s.meta}>{`Showing ${d.restricted_users.length} of ${restrictedTotal}.`}</Text>
          ) : null}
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
          {d.truncated?.blocked_addresses ? (
            <Text style={s.meta}>{`Showing ${d.blocked_addresses.length} of ${d.summary.blocked_addresses}.`}</Text>
          ) : null}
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
          <BlockAddress disabled={off} onDone={sec.refresh} />
        </Card>
      </View>
    </View>
  );
}

/** Block an address by hand (#96): signed-out requests from it are refused for 1, 4 or 24 hours. */
function BlockAddress({ disabled, onDone }: { disabled: boolean; onDone: () => void }) {
  const { s, c } = useOpsStyles();
  const [open, setOpen] = useState(false);
  const [ip, setIp] = useState("");
  const [hours, setHours] = useState<1 | 4 | 24>(1);
  if (!open) return <View style={{ alignItems: "flex-start", marginTop: 10 }}>
    <Button testID="sec-block-open" label="Block an address" disabled={disabled} onPress={() => setOpen(true)} />
  </View>;
  return (
    <View style={{ gap: 8, marginTop: 10 }}>
      <TextInput testID="sec-block-ip" accessibilityLabel="Address to block" value={ip} onChangeText={setIp} maxLength={45}
        autoCapitalize="none" placeholder="For example 41.0.0.7" placeholderTextColor={c.textDisabled}
        style={[s.body, { fontFamily: fonts.mono, minHeight: 40, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1,
          borderColor: c.borderLight, backgroundColor: c.inputBg }]} />
      <Segmented label="How long" value={hours} onChange={setHours}
        options={[{ value: 1, label: "1 hour" }, { value: 4, label: "4 hours" }, { value: 24, label: "1 day" }]} />
      <FixForm testID="sec-block"
        intro="Signed-out requests from this address are refused until then. Signed-in people are never refused by address: lock the account instead. Private addresses and your own can't be blocked."
        placeholder="For example: tripwire hits from this address every few minutes"
        actions={[{ label: "Block address", primary: true, run: (reason) => ip.trim()
          ? remediate(`/api/operations/security/addresses/${encodeURIComponent(ip.trim())}/block`, { reason, hours })
          : Promise.resolve("Enter the address first.") }]}
        onDone={() => { setOpen(false); setIp(""); onDone(); }} onCancel={() => setOpen(false)} />
    </View>
  );
}

function userTarget(id: string, action: UserAction, email?: string | null, role?: string | null): Target {
  return { kind: "user", id, action, label: email || id, admin: role === "admin" };
}
