import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { dayMonthTime } from "../format";
import { PanelDiagram, PanelReadings, viewFor } from "../submit/PanelMap";
import { Btn } from "../ui";
import { captured, ConditionSheet, type Captured } from "./BodyPanels";
import { Card } from "./detailDesktop";
import { ds } from "./desktopStyles";

/** The car's condition, open on both desktop car pages (#1543): the body and the cabin with their marked parts lit, the
 *  dashboard's close-up when it has marks, and every mark in a numbered list. The window is only for a closer look and the
 *  photos, which are read then. */
export function ConditionMap(props: Captured) {
  const { valet, editedAt, photoIds, photoSubId } = props;
  const [part, setPart] = useState<string | null | undefined>(undefined); // undefined: closed
  const marks = captured(props);
  if (!marks) return null;
  const views = (["panels", "interior", "dashboard"] as const).filter(view => view !== "dashboard" || marks.some(mark => viewFor(mark.panel) === view));
  const width = views.length === 3 ? 215 : 270;
  const photos = !!photoSubId && !!photoIds?.length;
  return <Card title="Vehicle condition" testID="condition-map" after={<Text style={ds.small}>{marks.length ? `${marks.length} marked` : "None marked"}</Text>}
    right={<Btn small label={photos ? "View photos" : "Look closer"} onPress={() => setPart(null)} testID="condition-map-open"
      accessibilityLabel={photos ? "View condition photos" : "Look closer at the condition"} style={ds.button} textStyle={ds.buttonText} />}>
    <View style={s.map}>
      {views.map(view => <View key={view} style={{ width }} testID={`condition-map-${view}`}><PanelDiagram view={view} marks={marks} fill /></View>)}
      <View style={s.mapList}>
        <PanelReadings marks={marks} onSelect={setPart} empty={editedAt ? "No panels marked." : "No panels were marked during capture."} />
        {editedAt ? <Text style={ds.small}>Updated {dayMonthTime(editedAt)}</Text> : null}
      </View>
    </View>
    <ConditionSheet open={part !== undefined} start={part} onClose={() => setPart(undefined)} valet={valet} marks={marks}
      editedAt={editedAt} photoIds={photoIds} photoSubId={photoSubId} />
  </Card>;
}

const s = StyleSheet.create({
  map: { flexDirection: "row", alignItems: "flex-start", gap: 18, paddingTop: 12 },
  mapList: { flex: 1, minWidth: 0, gap: 6 },
});
