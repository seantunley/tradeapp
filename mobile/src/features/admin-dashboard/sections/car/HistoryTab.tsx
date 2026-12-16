import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Button, Card, toneColors, useAdminUi } from "@/src/features/admin-shell/ui";
import { Muted } from "./parts";
import { eventText, eventTone, shortTime, type AuditEntry } from "./model";
import type { Lazy } from "./useLazyRead";

/** The car's audit entries, newest first (the audit trail's own order). */
export const readAudit = (raw: any): AuditEntry[] => (Array.isArray(raw?.items) ? raw.items : []);

/** History: everything that happened to this car, in plain sentences, with the full audit log one click away. */
export function HistoryTab({ carId, audit }: { carId: string; audit: Lazy<AuditEntry[]> }) {
  const { c } = useAdminUi();
  const router = useRouter();
  const items = audit.value ?? [];
  return (
    <Card
      title="History"
      description="Everything that happened to this car, newest first"
      testID="admin-history"
      actions={(
        <Button size="small" label="Full audit log" testID="admin-history-button"
          onPress={() => router.push({ pathname: "/(app)/governance", params: { tab: "audit", collection: "submissions", entity_id: carId } })} />
      )}
    >
      {audit.loading ? <Muted>Loading the history…</Muted> : audit.failed ? <Muted>The history could not be read just now. Open the full audit log instead.</Muted>
        : !items.length ? <Muted>Nothing has been recorded for this car yet.</Muted> : (
          <View>
            {items.map((e, i) => {
              const dot = toneColors(c, eventTone(e.event)).fg;
              return (
                <View key={e.seq ?? i} style={{ flexDirection: "row", gap: 12, paddingVertical: 9 }}>
                  <Text style={{ color: c.textSecondary, fontSize: 12.5, width: 110, fontVariant: ["tabular-nums"] }}>{shortTime(e.at)}</Text>
                  <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: dot, marginTop: 5 }} />
                  <Text style={{ color: c.text, fontSize: 14, flex: 1 }}>{eventText(e)}</Text>
                </View>
              );
            })}
          </View>
        )}
    </Card>
  );
}
