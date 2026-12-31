import { capeDev } from "../cape";
import { Ionicons } from "@expo/vector-icons";
import React, { useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { formatDateTime, parseTime } from "../model";
import { FixForm, NEEDS, offered, remediate, useRemediation } from "../remediation";
import { Button, Card, Empty, StatusMark, useLayout, useOpsStyles } from "../ui";

const ELSEWHERE: [string, string, string][] = [
  ["database", "Stop a long query", "Database, Running now: cancel the statement or end its connection."],
  ["security", "Block an address", "Security: refuse an address that is not signed in, for up to a day."],
  ["incidents", "Assign an incident", "Incidents: open one and hand it to an operator."],
];

/**
 * Fixing from the console: kill switches, the other fixes and where they live, and Railway for restarting, rolling
 * back or scaling the API. Every fix needs an operator, a reason and a passkey or authenticator code from the last
 * 10 minutes, which the form asks for in place, and goes in the audit trail.
 */
export function ControlsView({ openView }: { openView: (view: string) => void }) {
  const { s, c } = useOpsStyles();
  const { wide } = useLayout();
  const got = useRemediation();
  const [editing, setEditing] = useState<string | null>(null);
  const d = got.data;
  if (!d) return <Card><Empty icon="construct-outline" title={got.failing ? "Controls unavailable. Retrying." : "Loading controls"} /></Card>;
  const canFix = offered(d.can_act, d.act_needs);

  return (
    <View style={{ gap: 16 }}>
      {!canFix && d.act_needs ? <Text style={[s.meta, { color: c.warning }]}>{NEEDS[d.act_needs]}</Text> : null}
      <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
        <Card title="Kill switches" style={wide ? { flex: 3 } : undefined}
          hint="A kill switch only turns a feature towards safe. Releasing it hands control back to the deployment setting.">
          {d.switches.map((sw, i) => (
            <View key={sw.name} testID={"ops-switch-" + sw.name}
              style={{ paddingVertical: 10, gap: 6, borderTopWidth: i ? 1 : 0, borderColor: c.borderLight }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <StatusMark level={sw.engaged ? "warn" : "ok"} />
                <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
                  <Text style={s.bodyStrong}>{sw.label}</Text>
                  <Text style={s.meta}>{sw.engaged
                    ? `Pulled by ${sw.by ?? "an operator"}, ${formatDateTime(parseTime(sw.at ?? null))}${sw.reason ? `: ${sw.reason}` : ""}`
                    : `Released: ${sw.setting} decides.`}</Text>
                </View>
                {canFix && editing !== sw.name ? (
                  <Button testID={"ops-switch-open-" + sw.name} label={sw.engaged ? "Release" : "Pull"}
                    primary={!sw.engaged} onPress={() => setEditing(sw.name)} />
                ) : null}
              </View>
              <Text style={s.hint}>{sw.effect}</Text>
              {editing === sw.name ? (
                <FixForm testID={"ops-switch-" + sw.name}
                  intro={sw.engaged ? `Releasing hands ${sw.label.toLowerCase()} back to ${sw.setting}.`
                    : "Takes effect on this server at once. Your name, the time and the reason are recorded."}
                  placeholder={sw.engaged ? "For example: the site answers normally again" : "For example: the site is refusing our reads"}
                  actions={[{ label: sw.engaged ? "Release switch" : "Pull switch", primary: true,
                    run: (reason, generation) => remediate(`/api/operations/switches/${sw.name}`, { engage: !sw.engaged, reason }, generation) }]}
                  onDone={() => { setEditing(null); got.reload(); }} onCancel={() => setEditing(null)} />
              ) : null}
            </View>
          ))}
        </Card>
        <Card title="Restart, roll back or scale" style={wide ? { flex: 2 } : undefined}
          hint={capeDev ? "Use the AWS development deployment in Cape Town. Check readiness after a rollback." : "These are done on Railway, where the API runs. The console holds no Railway access that could redeploy it."}>
          {capeDev ? <Text style={s.hint}>Keep the fallback site isolated. Verify database recovery before switching traffic.</Text> : d.railway ? (
            <View style={{ gap: 8, alignItems: "flex-start" }}>
              {d.railway.environment ? <Text style={s.meta}>{"Environment: " + d.railway.environment}</Text> : null}
              <Button testID="ops-railway-deployments" icon="open-outline" label="Deployments: restart or roll back"
                onPress={() => void Linking.openURL(d.railway!.deployments)} />
              <Button icon="open-outline" label="Settings: replicas and resources"
                onPress={() => void Linking.openURL(d.railway!.settings)} />
              <Button icon="open-outline" label="Service overview" onPress={() => void Linking.openURL(d.railway!.service)} />
              <Text style={s.hint}>Roll back only to a build that works with the current database. Check Releases first.</Text>
            </View>
          ) : <Empty icon="cloud-offline-outline" title="Not running on Railway" detail="Railway links appear when the API runs there." />}
        </Card>
      </View>
      <Card title="Other fixes" hint="Each sits beside the reading that calls for it.">
        {ELSEWHERE.map(([view, title, detail], i) => (
          <Pressable key={view} accessibilityRole="button" onPress={() => openView(view)}
            style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10,
              borderTopWidth: i ? 1 : 0, borderColor: c.borderLight }, pressed && s.pressed]}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={s.bodyStrong}>{title}</Text>
              <Text style={s.meta}>{detail}</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={c.textSecondary} />
          </Pressable>
        ))}
      </Card>
    </View>
  );
}
