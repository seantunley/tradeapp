import { DesktopRegister } from "./DesktopRegister";
import React from "react";
import { ReadCosts } from "./ReadCosts";
import { Text, View } from "react-native";
import { fonts } from "@/src/theme";
import {
  formatClock,
  deploymentState,
  deploymentsNote,
  formatDateTime,
  formatSpan,
  parseTime,
  serviceGroups,
  serviceName,
} from "../model";
import type { OperationsData } from "../useOperationsData";
import { Card, Empty, Row, StatusLabel, useLayout, useOpsStyles } from "../ui";

export function SystemView({ ops }: { ops: OperationsData }) {
  const { s, c } = useOpsStyles();
  const { wide } = useLayout();
  const { data, deployments } = ops;
  if (!data) {
    return (
      <Card>
        <Empty icon="server-outline" title="No readings yet" detail="System details appear once the server answers." />
      </Card>
    );
  }
  const nowMs = parseTime(data.observed_at);
  const instances = data.shared?.instances ?? [];
  const { monitored, unmonitored } = serviceGroups(data);
  const version = data.deployment.version;
  const checks = data.readiness_checks;
  const checklist = checks ? [
    ["MFA test exception", checks.mfa_exception ? "Active · remove before production" : "Off", checks.mfa_exception],
    ["Database economy mode", data.economy?.enabled ? "On · review before production" : "Off", data.economy?.enabled],
    ["Billing", checks.billing==="configured" ? "Configured" : checks.billing==="disabled" ? "Off by design" : "Setup pending", checks.billing==="incomplete"],
    ["Backup reporting", checks.backup_reporting ? "Configured · check restore evidence" : "Setup pending", !checks.backup_reporting],
    ["External monitoring", checks.external_monitor ? "Monitor URL set" : "Setup pending", !checks.external_monitor],
    ["Alert delivery", data.alerting?.store && data.alerting.webhook ? "Settings present" : "Setup pending", !(data.alerting?.store && data.alerting.webhook)],
  ] as const : [];
  const column = wide ? { flex: 1, minWidth: 0, gap: 16 } : { alignSelf: "stretch" as const, gap: 16 };

  return (
    <View style={{ gap: 16 }}>
    <DesktopRegister title="Infrastructure checks" panel="Release checks" icon="cube-outline"
      period="Snapshot" columns={["Component","Status","Scope","Checked"]} stale={ops.phase !== "live"}
      guide="Confirm which version is serving traffic and compare the release time with the first slow reading. Verify external monitoring separately."
      link={["incidents","Incidents"]}
      rows={[
        ["API instance",data.instance?.id ?? "Unknown","Server"],
        ["Database checks",data.economy?.background_database_probes == null ? "Unknown" : data.economy.background_database_probes ? "Automatic" : "On demand","Server"],
        ["Operations store",data.shared_status === "available" ? "Connected" : data.shared_status === "not_configured" ? "Off" : "Unavailable","Shared"],
        ["Alert webhook",!data.alerting ? "Unknown" : data.alerting.webhook ? "Configured" : "Off","Shared"],
        ["External monitor",checks?.external_monitor ? "URL set" : "Unverified","External"],
      ].map(([name,state,scope]) => ({id:name,values:[name,state,scope,formatClock(nowMs)],accent:1,
        level: state === "Connected" ? "ok" : ["Off","Unavailable"].includes(state) ? "warn" : "none"}))}/>
    <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
      <View style={column}>
        {ops.deploymentsAt && !ops.deploymentsFailed && <Text style={s.meta}>Release inventory received at {formatDateTime(ops.deploymentsAt)} SAST</Text>}
        {checks && <Card title="Launch checks" hint={checks.stage+" · These are settings. Verify delivery, restores and external coverage separately."}>
          {checklist.map(([name,value,warn],i)=><Row key={name} first={i===0}>
            <Text style={[s.body,{flex:1}]}>{name}</Text>
            <Text style={[s.meta,{flex:1,textAlign:"right"},warn&&{color:c.warning}]}>{value}</Text>
          </Row>)}
        </Card>}
        {ops.meter && <ReadCosts meter={ops.meter}/>}
        <Card title="Servers" hint="Each running copy of the app reports in every few seconds.">
          {instances.length ? (
            <View style={{ marginTop: -6 }}>
              {instances.map((instance, i) => {
                const seen = parseTime(instance.observed_at);
                return (
                  <Row key={instance.id} first={i === 0}>
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text style={s.body}>Server {i + 1}</Text>
                      <Text style={[s.meta, { fontFamily: fonts.mono }]}>{instance.id.slice(0, 8)}</Text>
                    </View>
                    <Text style={[s.meta, s.number]}>
                      {seen != null && nowMs != null ? "Last reported " + formatSpan(seen, nowMs) + " ago" : ""}
                    </Text>
                    <StatusLabel
                      level={instance.stale ? "warn" : "ok"}
                      label={instance.stale ? "Stopped reporting" : "Reporting"}
                    />
                  </Row>
                );
              })}
            </View>
          ) : (
            <Empty
              icon="server-outline"
              title="Showing one server only"
              detail="Figures on this page come from whichever server answered. Listing every server needs the operations database (OPS_DATABASE_URL)."
            />
          )}
        </Card>
        <Card title="Running version">
          <View style={{ marginTop: -6 }}>
            <Row first>
              <Text style={[s.body, { flex: 1 }]}>Code version</Text>
              <Text selectable style={[s.bodyStrong, { fontFamily: fonts.mono }]}>
                {version ? version.slice(0, 7) : "Unknown"}
              </Text>
            </Row>
            <Row>
              <Text style={[s.body, { flex: 1 }]}>Region</Text>
              <Text style={s.bodyStrong}>{data.deployment.region ?? "Unknown"}</Text>
            </Row>
          </View>
        </Card>
        <Card title="Recent releases">
          {deployments?.items.length ? (
            <View style={{ marginTop: -6 }}>
              {deployments.items.map((item, i) => {
                const state = deploymentState(item.state);
                return (
                  <Row key={item.id} first={i === 0}>
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text style={s.body}>{serviceName(item.target)}</Text>
                      <Text style={[s.meta, s.number]}>{formatDateTime(item.created_at_ms)}</Text>
                    </View>
                    <StatusLabel level={state.level} label={state.label} />
                  </Row>
                );
              })}
            </View>
          ) : (
            <Empty icon="rocket-outline" title={deploymentsNote(deployments)} />
          )}
        </Card>
      </View>
      <View style={column}>
        <Card title="What is being checked">
          <View style={{ marginTop: -6 }}>
            {monitored.map((svc, i) => (
              <Row key={svc.id} first={i === 0}>
                <View style={{ flex: 1, gap: 1 }}>
                  <Text style={s.body}>{svc.name}</Text>
                  <Text style={s.meta}>{svc.detail}</Text>
                </View>
                <StatusLabel
                  level={svc.level}
                  label={svc.level === "ok" ? "Working" : svc.level === "warn" ? "Slow" : "Down"}
                />
              </Row>
            ))}
          </View>
        </Card>
        {unmonitored.length ? (
          <Card
            title="Not monitored"
            hint="Nothing is checking these, so a failure here will not show on this page. Each needs a health check address set on the server (OPS_HEALTH_ENDPOINTS)."
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {unmonitored.map((name) => (
                <View
                  key={name}
                  style={{
                    paddingVertical: 5,
                    paddingHorizontal: 10,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: c.border,
                  }}
                >
                  <Text style={[s.meta, { color: c.textSecondary }]}>{name}</Text>
                </View>
              ))}
            </View>
          </Card>
        ) : null}
      </View>
    </View>
    </View>
  );
}
