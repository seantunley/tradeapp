import React from "react";
import { Text, View } from "react-native";
import { type as typeScale } from "@/src/theme";
import { LatencyChart, Sparkline } from "../LatencyChart";
import { formatClock, issueCount, parseTime, serviceGroups, type Headline, type Issue, type Vital } from "../model";
import type { OperationsData } from "../useOperationsData";
import { Button, Card, DesktopConsole, Row, StatusLabel, StatusMark, tint, useLayout, useOpsStyles, useTone } from "../ui";
import { IssueRow } from "./IssueRow";
import { WorkflowBoard, type WorkflowSelection } from "./WorkflowBoard";
import { DesktopOverview } from "./DesktopOverview";
import { manualMonitoring } from "../economy";

const SHOWN_ISSUES = 4;

function VitalCell({ vital, index, columns }: { vital: Vital; index: number; columns: number }) {
  const roomy = columns > 2;
  const { s, c } = useOpsStyles();
  const alert = vital.level === "warn" || vital.level === "down";
  return (
    <View
      style={{
        width: (100 / columns + "%") as `${number}%`,
        padding: roomy ? 16 : 14,
        gap: 4,
        borderLeftWidth: index % columns ? 1 : 0,
        borderTopWidth: index >= columns ? 1 : 0,
        borderColor: c.border,
      }}
    >
      <Text style={s.meta}>{vital.label}</Text>
      <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 8 }}>
        <Text
          numberOfLines={1}
          style={[
            s.number,
            { fontSize: roomy ? 26 : 22, fontWeight: "700", letterSpacing: -0.4, color: alert ? c.danger : c.text },
          ]}
        >
          {vital.value}
        </Text>
        {roomy ? (
          <View style={{ paddingBottom: 6 }}>
            <Sparkline values={vital.trend} color={alert ? c.danger : c.textSecondary} />
          </View>
        ) : null}
      </View>
      <Text style={[s.meta, alert && { color: c.danger }]}>{vital.note}</Text>
    </View>
  );
}

export function OverviewView({
  ops,
  head,
  issues,
  vitals,
  onOpenIncidents,
  onOpenView,
  ...selection
}: WorkflowSelection & {
  ops: OperationsData;
  head: Headline;
  issues: Issue[];
  vitals: Vital[];
  onOpenIncidents: () => void;
  onOpenView: (view: string) => void;
}) {
  const { s, c } = useOpsStyles();
  const { wide, compact } = useLayout();
  const { data } = ops;
  const desktop = React.useContext(DesktopConsole);
  const [setup, setSetup] = React.useState(false);
  const nowMs = parseTime(data?.observed_at);
  const { monitored, unmonitored } = serviceGroups(data);
  const tone = useTone()(head.level);
  const count = issueCount(data, issues);

  return (
    <View style={{ gap: 16 }}>
      {desktop ? <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <StatusLabel level={head.level} label={head.title}/>
        <Text style={[s.meta, { flexShrink: 1 }]}>{head.detail}</Text>
      </View> : <View style={{ flexDirection: "row", gap: 14, alignItems: "flex-start", paddingVertical: compact ? 10 : 16,
        paddingHorizontal: compact ? 12 : 18, borderRadius: 12, borderLeftWidth: 6, borderLeftColor: tone.color,
        backgroundColor: head.level === "none" ? c.card : tint(tone.color, 0.14) }}>
        <View style={{ paddingTop: compact ? 9 : 12 }}>
          <StatusMark level={head.level} size={14} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text
            accessibilityRole="header"
            style={[
              typeScale.hero,
              { fontSize: compact ? 24 : 30, letterSpacing: -0.5, color: head.level === "none" ? c.text : tone.color },
            ]}
          >
            {head.title}
          </Text>
          <Text style={[s.hint, { fontSize: 14 }]}>{head.detail}</Text>
        </View>
      </View>}

      {ops.notice && <Text accessibilityRole="alert" style={[s.bodyStrong,{color:ops.notice.tone==="ok"?c.success:c.danger}]}>{ops.notice.text}</Text>}
      {data && data.database.tls?.status !== "ok" ? (
        <Card title="Database transport">
          <StatusLabel level={data.database.tls?.status === "fail" ? "down" : "none"}
            label={data.database.tls?.status === "fail" ? "TLS verification failed" : data.database.tls?.status === "not_required" ? "TLS not required by policy" : "TLS not measured"} />
          <Text style={s.meta}>{data.database.tls?.detail ?? "No current client transport reading"}</Text>
          <Button label="Encryption details" onPress={() => onOpenView("protection")} />
        </Card>
      ) : null}
      {data?.alerting && (!data.alerting.store || !data.alerting.webhook) ? (
        <View style={[s.card, { borderColor: tint(c.warning, .35), backgroundColor: tint(c.warning, 0.09), padding: 14, gap: 5 }]}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
          <Text style={[s.bodyStrong, { color: c.warning }]}>
            {!data.alerting.store ? "Alerts are off on this server" : "Problems are recorded, but nobody is alerted"}
          </Text>
          {desktop && <Button label={setup ? "Hide setup" : "Review setup"} onPress={() => setSetup(v => !v)} icon="options-outline"/>}
          </View>
          {!desktop || setup ? <Text style={s.hint}>
            {!data.alerting.store
              ? "The operations store (OPS_DATABASE_URL) is not set: no incident is kept and no alert is sent. What you see here is live only."
              : "No alert webhook is set (OPS_ALERT_WEBHOOK_URL and OPS_ALERT_WEBHOOK_TOKEN): incidents are listed here, but no one is paged."}
          </Text> : !data.alerting.store && <Text style={s.hint}>Incident history is off. Only live readings are available.</Text>}
          {desktop && setup && <Text style={s.hint}>Confirm the store and webhook in Infrastructure. Verify a test alert reaches the operator and keep independent uptime monitoring active.</Text>}
        </View>
      ) : null}

      {(() => {
        const box = data?.shared?.outbox;
        const late = box && (box.oldest_seconds ?? 0) > 120;
        return late ? (
          <View style={[s.card, { borderColor: c.danger, borderLeftWidth: 6, backgroundColor: tint(c.danger, 0.12), padding: 14, gap: 2 }]}>
            <Text style={[s.bodyStrong, { color: c.danger }]}>Alerts are not getting through</Text>
            <Text style={s.hint}>
              {box!.dead ? box!.dead + " alert" + (box!.dead === 1 ? " was" : "s were") + " given up on after repeated failures (kept 90 days; the oldest is " +
                Math.round((box!.oldest_dead_seconds ?? 0) / 86400) + " days old). " : ""}
              {box!.pending ? box!.pending + " waiting, the oldest for " + Math.round((box!.oldest_seconds ?? 0) / 60) + " min. " : ""}
              Check the alert webhook (OPS_ALERT_WEBHOOK_URL) and the receiving service.
            </Text>
          </View>
        ) : box?.dead ? <Text style={[s.hint,{color:c.warning}]}>{box.dead} past alert deliveries failed. Check their history and confirm receipt before replaying.</Text> : null;
      })()}
      {!desktop && data?.alerting?.preview ? (
        <Text style={[s.meta, { color: c.info }]}>
          Preview: these alerts are not yet watched from outside. Keep an independent uptime monitor in place until they are.
        </Text>
      ) : null}

      {ops.phase === "stale" ? (
        <View style={[s.card, { borderColor: c.danger, padding: 14, gap: 2 }]}>
          <Text style={[s.bodyStrong, { color: c.danger }]}>This page has stopped updating</Text>
          <Text style={s.hint}>
            Last received at {formatClock(ops.receivedAt, true)} SAST. {manualMonitoring() ? "Use Refresh to check again." : "Automatic refresh is enabled."}
          </Text>
        </View>
      ) : null}

      {issues.length ? (
        <Card style={{ borderColor: c.danger }}>
          <View style={{ marginTop: -11, marginBottom: -11 }}>
            {issues.slice(0, SHOWN_ISSUES).map((issue, i) => (
              <IssueRow
                key={issue.key}
                issue={issue}
                data={data}
                nowMs={nowMs}
                first={i === 0}
                busy={ops.busy}
                onAction={ops.act}
                onOpenView={onOpenView}
              />
            ))}
            {count > SHOWN_ISSUES ? (
              <Row>
                <Button label={"View all " + count + " problems"} onPress={onOpenIncidents} />
              </Row>
            ) : null}
          </View>
        </Card>
      ) : null}

      {desktop && data ? <DesktopOverview {...selection} ops={ops} data={data} vitals={vitals} onOpenView={onOpenView} /> : data ? (
        <>
          <WorkflowBoard {...selection} data={data} stale={ops.phase==="stale"} onOpenView={onOpenView}/>
          {data.database.tls?.status==="ok" && <View style={{flexDirection:"row",alignItems:"center",gap:12,flexWrap:"wrap"}}>
            <StatusLabel level={ops.phase === "stale" ? "none" : "ok"} label="Verified client TLS"/>
            <Button label="Encryption details" onPress={()=>onOpenView("protection")}/>
          </View>}
          <View style={[s.card, { flexDirection: "row", flexWrap: "wrap" }]}>
            {vitals.map((v, i) => (
              <VitalCell key={v.key} vital={v} index={i} columns={compact ? 2 : 4} />
            ))}
          </View>

          {ops.historyAt && !ops.historyFailed && <Text style={s.meta}>History received at {formatClock(ops.historyAt, true)} SAST</Text>}
          <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
            <View style={wide ? { flex: 5, minWidth: 0 } : { alignSelf: "stretch" }}>
              <LatencyChart history={ops.history} endMs={nowMs} storeOn={data.shared_status === "available"} />
            </View>
            <View style={wide ? { flex: 3, minWidth: 0 } : { alignSelf: "stretch" }}>
              <Card title="Services">
                <View style={{ marginTop: -6 }}>
                  {monitored.map((svc, i) => (
                    <Row key={svc.id} first={i === 0}>
                      <View style={{ flex: 1, gap: 1 }}>
                        <Text style={s.body}>{svc.name}</Text>
                        <Text style={s.meta}>{svc.detail}</Text>
                      </View>
                      <StatusLabel
                        level={ops.phase==="stale" ? "none" : svc.level}
                        label={ops.phase==="stale" ? "Last known" : svc.level === "ok" ? "Working" : svc.level === "warn" ? "Slow" : "Down"}
                      />
                    </Row>
                  ))}
                  {unmonitored.length ? (
                    <Row first={!monitored.length}>
                      <View style={{ flex: 1, gap: 3 }}>
                        <Text style={[s.body, { color: c.textSecondary }]}>{unmonitored.length} not monitored</Text>
                        <Text style={s.meta}>{unmonitored.join(", ")}</Text>
                      </View>
                    </Row>
                  ) : null}
                </View>
              </Card>
            </View>
          </View>
        </>
      ) : null}
    </View>
  );
}
