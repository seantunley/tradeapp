import React, { useEffect, useReducer } from "react";
import { Text, View } from "react-native";
import type { ReadMeter } from "../readMeter";
import { formatBytes } from "../model";
import { Button, Card, useOpsStyles } from "../ui";

export function ReadCosts({ meter }: { meter: ReadMeter }) {
  const { s } = useOpsStyles();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => meter.subscribe(redraw), [meter]);
  return (
    <Card
      title="Console traffic"
      hint="Measure dashboard and panel reads on this device. Sizes estimate decoded JSON before compression. Excludes actions, retries inside the network client and one-off history lookups."
    >
      <View style={{ gap: 10 }}>
        <Button label={meter.active ? "Stop measuring" : "Start new measurement"} onPress={() => meter.toggle()} />
        {Array.from(meter.totals, ([name, r]) => (
          <View key={name} style={{ gap: 4 }}>
            <Text style={s.bodyStrong}>{name}</Text>
            <Text style={s.meta}>
              {r.reads} reads · {r.failed} failed or cancelled · {Math.round(r.ms / r.reads)} ms average ·{" "}
              {r.sized ? formatBytes(r.bytes) + " across " + r.sized + " responses" : "size unavailable"}
            </Text>
          </View>
        ))}
        {meter.active && (
          <Text style={s.meta}>
            Measuring until stopped or you leave Operations. Refresh or visit a view, then return here to compare.
          </Text>
        )}
      </View>
    </Card>
  );
}
