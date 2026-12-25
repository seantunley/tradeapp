/**
 * Saved Give cover searches (Car Feed #478, app.js gsave / `.gfilters`): Save this search opens a dialog to name it
 * and choose Push, Email or WhatsApp alerts (none means no alerts, #235), with the saved searches to turn alerts on or
 * off or delete; each saved search is a chip that applies it. Preview an alert shows what a ping looks like.
 */
import { carName } from "@/src/utils/carName";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { km } from "../format";
import { body, heading, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Sheet } from "../Sheet";
import { C, useDesk } from "../tokens";
import { Btn, Chip, Chips, Field, Labelled, Row, Rows, TextLink, Toggle } from "../ui";
import { NO_FILTERS, savedMessage, yearOf, type GiveCar } from "./filters";
import type { Give } from "./useGiveCover";
import { autoName, type Channel, type Saved } from "./useSaved";

const CHANNELS: Channel[] = ["Push", "Email", "WhatsApp"];

export type Ping = { s: Saved; car: GiveCar } | null;

export function SaveSearch({ g, onPing, showChips = true }: { g: Give; onPing?: (p: Ping) => void; showChips?: boolean }) {
  const desk = useDesk();
  const sv = g.saved;
  const [form, setForm] = useState<{ name: string; channels: Channel[] } | null>(null);
  const btn = desk ? { minWidth: 140 } : null;
  const save = async () => {
    if (!form) return;
    // As chosen: no channel means a search saved without alerts, never a quiet fallback to Push (#235).
    if (await sv.save(form.name.trim() || autoName(g.f), form.channels)) {
      setForm(null);
      g.flash(savedMessage(form.channels));
    }
  };
  return (
    <>
      <Btn small kind={desk ? "graphite" : "ghost"} label={desk ? "Save search" : "Save this search"} icon={desk ? "plus" : undefined}
        style={desk ? s.saveButton : undefined} onPress={() => setForm({ name: autoName(g.f), channels: ["Push"] })} testID="save-search" />
      {showChips && sv.rows?.length ? (
        <>
          <Text style={[TYPE.textSm, { color: C.sand }]}>Saved searches</Text>
          {sv.rows.map((x) => (
            <Chip key={x.id} label={`${x.name}${x.alerts && x.channels?.length ? "" : " · alerts off"}`} on={sv.isCurrent(x)}
              onPress={() => g.setAll({ ...NO_FILTERS, ...x.filters })} testID={`saved-${x.name}`} />
          ))}
        </>
      ) : null}
      <Sheet open={!!form} onClose={() => setForm(null)} title="Save this search" testID="save-sheet" accent={C.sky} icon="bookmark"
        actions={<>
          <Btn kind="info" block={!desk} style={btn} label={sv.saving ? "Saving…" : "Save"} onPress={save} disabled={!sv.canSave || sv.saving} testID="saved-save" />
          <Btn block={!desk} style={btn} label="Cancel" onPress={() => setForm(null)} />
        </>}>
        {form ? (
          <View style={{ gap: 14 }}>
            {sv.hint ? <Text style={[TYPE.textSm, { color: C.amber }]}>{sv.hint}</Text> : null}
            <Labelled label="Name"><Field value={form.name} onChangeText={(name) => setForm({ ...form, name })} testID="saved-name" /></Labelled>
            <Text style={[TYPE.textSm, { color: C.sand }]}>
              {`${g.res.length} car${g.res.length === 1 ? "" : "s"} match today. ${form.channels.length ? "We'll ping you when a new one arrives." : "No alerts: pick how to be pinged, or save it without."}`}
            </Text>
            <View style={{ gap: 6 }}>
              <Text nativeID="ping-by" style={[TYPE.textSm, { color: C.sand }]}>Ping me by</Text>
              <View role="group" aria-labelledby="ping-by">
                <Chips>
                  {CHANNELS.map((c) => (
                    <Chip key={c} label={c} on={form.channels.includes(c)} testID={`channel-${c}`}
                      onPress={() => setForm({ ...form, channels: form.channels.includes(c) ? form.channels.filter((y) => y !== c) : [...form.channels, c] })} />
                  ))}
                </Chips>
              </View>
            </View>
            {sv.rows?.length ? (
              <View>
                <Text style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>Your saved searches</Text>
                <Rows>
                  {sv.rows.map((x) => (
                    <Row key={x.id}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{x.name}</Text>
                        <Text style={[TYPE.textSm, { color: C.sand }]}>{sv.meta(x)}</Text>
                      </View>
                      <Toggle value={x.alerts} onChange={() => sv.toggle(x)} label={`Alerts for ${x.name}`} />
                      <Pressable onPress={() => sv.remove(x.id)} accessibilityRole="button" accessibilityLabel={`Delete ${x.name}`} style={s.del}>
                        <NavIcon name="x" size={16} color={C.sand} />
                      </Pressable>
                    </Row>
                  ))}
                </Rows>
              </View>
            ) : null}
            {onPing ? <TextLink label="Preview an alert" onPress={() => { setForm(null); onPing(sv.preview()); }} testID="preview-alert" /> : null}
          </View>
        ) : null}
      </Sheet>
    </>
  );
}

/** What an alert looks like (the prototype's "Preview an alert"): name, the car, View car / Dismiss. */
export function PingCard({ ping, onView, onClose }: { ping: Ping; onView: (c: GiveCar) => void; onClose: () => void }) {
  if (!ping) return null;
  const c = ping.car;
  const car = carName(yearOf(c), c.make_name, c.model_name);
  return (
    <View style={s.ping} role="status">
      <View style={s.pingIcon}><NavIcon name="bell" size={18} color={C.void} /></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[TYPE.textXs, body(400), { color: C.sand }]}>{`TradeApp · ${ping.s.channels.join(" · ")} · now`}</Text>
        <Text style={[heading(600), { fontSize: 18, lineHeight: 21, marginTop: 2, color: C.white }]}>{`New match · ${ping.s.name}`}</Text>
        <Text style={[TYPE.textSm, { marginTop: 2, color: C.white }]}>{[car, km(c.mileage), c.dealership_province].filter(Boolean).join(" · ")}</Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
          <Btn kind="primary" small label="View car" onPress={() => onView(c)} />
          <Btn small label="Dismiss" onPress={onClose} />
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  saveButton: { borderRadius: 7 },
  del: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  ping: { position: "absolute", top: 70, right: 24, width: 370, maxWidth: "92%", padding: 14, borderRadius: 14, borderWidth: 1, borderColor: C.mist, backgroundColor: C.slate,
    flexDirection: "row", gap: 12, zIndex: 10 },
  pingIcon: { width: 38, height: 38, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: C.white },
});
