import React from "react";
import { Text, View } from "react-native";
import { formatDateTime, parseTime } from "../model";
import { useInsight } from "../noc/useInsight";
import { Button, Card, useOpsStyles } from "../ui";
import { measureName } from "./thresholdReadings";

type Levels = { warn: number; crit: number } | null;
type Change = { at: string; actor?: string; reason: string; revision: number; before: Record<string, Levels>; after: Record<string, Levels> };
const describe = (key: string, v?: Levels) => v ? v.warn + " / " + v.crit : key.startsWith("workflow_") ? "Follows API" : "Default";

export function ThresholdHistory() {
  const { s, c } = useOpsStyles();
  const log = useInsight<{ changes: Change[] }>("/api/operations/thresholds/history", null);
  return <Card title="Recent changes" hint="Last 10 revisions · Warning / critical" right={<Button label="Reload" onPress={log.reload}/>}>
    {log.failing ? <Text style={[s.hint, { color: c.warning }]}>Change history is unavailable.</Text> :
      !log.data ? <Text style={s.meta}>Loading changes…</Text> :
      !log.data.changes.length ? <Text style={s.meta}>No recorded changes.</Text> :
      log.data.changes.map(change => <View key={change.revision} style={{ gap: 5, paddingVertical: 12, borderTopWidth: 1, borderColor: c.border }}>
        <Text style={s.bodyStrong}>Revision {change.revision} · {change.actor || "Unknown operator"}</Text>
        <Text style={s.meta}>{formatDateTime(parseTime(change.at))} SAST</Text>
        <Text style={s.body}>{change.reason}</Text>
        {Object.keys(change.after).map(key => <Text key={key} style={s.hint}>{measureName(key)} · {describe(key, change.before[key])} → {describe(key, change.after[key])}</Text>)}
      </View>)}
  </Card>;
}
