import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { MarkedPanel } from "@/src/features/submit/options";
import { body, TYPE } from "../fonts";
import { dayMonthTime } from "../format";
import { Sheet } from "../Sheet";
import { PanelDiagram, PanelReadings } from "../submit/PanelMap";
import { C, useDesk } from "../tokens";
import { Btn, Row } from "../ui";
import { EditPanelsSheet } from "./ConditionEditor";
import type { ConditionOwner } from "./useConditionEdit";

export function BodyPanels({ panels, unseen, compact, owner, editedAt }: {
  panels?: MarkedPanel[] | null; unseen?: boolean; compact?: boolean; owner?: ConditionOwner; editedAt?: string;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const desk = useDesk();
  const marks = Array.isArray(panels) && (!unseen || panels.length || editedAt) ? panels : null;
  const summary = marks ? (marks.length ? `${marks.length} marked` : "None marked") : "—";

  return (
    <>
      <Row compact={compact} label="Body panels" testID="recon-panels" value={
        <View style={s.action}>
          <Text style={s.summary}>{summary}</Text>
          <Btn small kind="graphite" icon="eye" label="View panels" onPress={() => setOpen(true)} testID="view-body-panels" />
        </View>
      } />
      {editing && owner ? <EditPanelsSheet owner={owner} onClose={() => setEditing(false)} /> : (
      <Sheet open={open} onClose={() => setOpen(false)} title="Body panel details" width={740} accent={C.sky} testID="body-panel-details"
        actions={owner ? <Btn kind="graphite" icon="edit" label="Edit panels" onPress={() => setEditing(true)} /> : undefined}>
        {marks ? (
          <View style={desk ? s.sideBySide : s.stacked}>
            <PanelDiagram marks={marks} centered={!desk} />
            <View style={s.readings}>
              <Text accessibilityRole="header" style={s.heading}>{editedAt ? "Current body panel details" : "Recorded at submission"}</Text>
              {editedAt ? <Text style={s.note}>Updated {dayMonthTime(editedAt)}</Text> : null}
              <PanelReadings marks={marks} empty={editedAt ? "No panels marked." : "No panels were marked during capture."} />
            </View>
          </View>
        ) : <Text style={s.note}>No body panel details were captured for this vehicle.</Text>}
      </Sheet>
      )}
    </>
  );
}

const s = StyleSheet.create({
  action: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8, flexShrink: 1 },
  summary: { ...body(600), fontSize: 14, lineHeight: 21, color: C.white },
  sideBySide: { flexDirection: "row", alignItems: "flex-start", gap: 24 },
  stacked: { gap: 16 },
  readings: { flex: 1, minWidth: 0, paddingTop: 4 },
  heading: { ...body(700), fontSize: 16, lineHeight: 23, color: C.white },
  note: { ...TYPE.textMd, color: C.sand },
});
