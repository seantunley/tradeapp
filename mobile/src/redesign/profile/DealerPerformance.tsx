import React from "react";
import { Text, View } from "react-native";
import { format, metrics, useRegionalPerformance } from "@/src/features/dealers/useRegionalPerformance";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { Back, Btn, Callout, Card, Empty, Panel, Row, Rows, Seg } from "../ui";

export function DealerPerformance({ onClose }: { onClose: () => void }) {
  const { days, setDays, data, loading, error, load } = useRegionalPerformance();
  const muted = [TYPE.textSm, { color: C.sand }];
  return <View style={{ gap: 16 }}>
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
      <Back label="Dealerships" onPress={onClose} />
      <Btn small label="Refresh" disabled={loading} onPress={() => void load()} />
    </View>
    <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Network performance</Text>
    <Seg options={[30, 60, 90].map(n => ({ key: String(n), label: n + " days" }))}
      value={String(days)} onChange={value => setDays(Number(value) as 30 | 60 | 90)} />
    {error ? <Callout>{error}</Callout> : !data ? <Empty text="Loading performance…" /> : <>
      <Text style={muted}>Last {data.days} days compared with the {data.days} days before.</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {metrics.map(m => <Card key={m.key} style={{ flexGrow: 1, flexBasis: 168, gap: 6 }}>
          <Text style={muted}>{m.label}</Text>
          <Text style={[TYPE.displayMd, { color: C.white }]}>{format(data.current[m.key], m.suffix)}</Text>
          <Text style={muted}>Previous period · {format(data.previous[m.key], m.suffix)}</Text>
        </Card>)}
      </View>
      <Panel title="Dealer network"><Rows>
        <Row label="Active dealerships" value={data.active_dealerships} />
        <Row label="Enabled dealer accounts" value={data.active_users} />
        <Row label="No valuations in this period" value={data.inactive_dealerships} />
      </Rows></Panel>
      <Panel title="Dealership activity">
        <Text style={muted}>Top 20 by valuations · {data.dealerships_with_activity} with activity</Text>
        <Rows>{data.dealerships.map(d => <Row key={d.id}>
          <View style={{ flex: 1, gap: 5 }}>
            <Text style={[TYPE.textMd, { color: C.white }]}>{d.name}</Text>
            <Text style={muted}>{d.submissions} {d.submissions === 1 ? "valuation" : "valuations"} · {d.deals_done} {d.deals_done === 1 ? "deal" : "deals"} · {d.unanswered} without an outcome</Text>
          </View>
        </Row>)}</Rows>
        {!data.dealerships.length && <Empty text="No activity in this period" />}
      </Panel>
      <Text style={muted}>Conversion counts recorded decisions that resulted in a deal. Unanswered valuations are excluded, even after expiry.</Text>
    </>}
  </View>;
}
