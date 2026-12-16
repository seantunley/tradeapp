import { DesktopRegister } from "./DesktopRegister";
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { RUNBOOKS, runbookViews } from "../noc/runbooks";
import { Button, Card, DesktopConsole, useOpsStyles } from "../ui";

/** The security and operations runbook: what each incident looks like and the steps, linked to the view that shows it. */
export function RunbooksView({ openView, focus }: { openView: (view: string) => void; focus?: string | null }) {
  const { s, c } = useOpsStyles();
  const [open, setOpen] = useState<string | null>(focus ?? null);
  if (React.useContext(DesktopConsole)) return <DesktopRegister title="Runbook library"
    initial={focus} panel="Investigation steps" icon="book-outline" period={RUNBOOKS.length + " procedures"}
    columns={["Procedure","Area","Steps","Opens"]} rows={RUNBOOKS.map(r => ({
      id: r.id, testID: "runbook-" + r.id,
      values: [r.title, r.id.replace(/_/g, " "), r.steps.length, runbookViews[r.view]],
      note: r.seen,
      details: <View style={{ gap: 14 }}>
        {r.steps.map((step,i) => <View key={i} style={{ flexDirection: "row", gap: 10 }}>
          <Text style={[s.meta, { color: c.primary }]}>{i+1}.</Text><Text style={[s.body, { flex: 1 }]}>{step}</Text>
        </View>)}
        <Button label={"Open " + runbookViews[r.view]} icon="open-outline" onPress={() => openView(r.view)}/>
      </View>
    }))}/>;
  return (
    <View style={{ gap: 10 }}>
      <Text style={s.meta}>For checks by symptom, see section 8 of the Operations Centre technical document.</Text>
      {RUNBOOKS.map((r) => {
        const expanded = open === r.id;
        return (
          <Card key={r.id}>
            <Pressable testID={`runbook-${r.id}`} accessibilityRole="button" accessibilityState={{ expanded }}
              onPress={() => setOpen(expanded ? null : r.id)} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Ionicons name={expanded ? "chevron-down" : "chevron-forward"} size={16} color={c.textSecondary} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={s.bodyStrong}>{r.title}</Text>
                <Text style={s.meta}>{`Seen as: ${r.seen}`}</Text>
              </View>
            </Pressable>
            {expanded ? (
              <View style={{ marginTop: 10, gap: 6, paddingLeft: 26 }}>
                {r.steps.map((step, i) => (
                  <Text key={i} style={s.body}>{`${i + 1}. ${step}`}</Text>
                ))}
                <View style={{ alignItems: "flex-start", marginTop: 6 }}>
                  <Button label={`Open ${runbookViews[r.view]}`} icon="open-outline" onPress={() => openView(r.view)} />
                </View>
              </View>
            ) : null}
          </Card>
        );
      })}
    </View>
  );
}
