/**
 * Saved Give cover searches (Car Feed #478, app.js gsave / `.gfilters`): Save this search opens a dialog to name it
 * and choose Push, Email or WhatsApp alerts (none means no alerts, #235), with the saved searches to turn alerts on or
 * off, edit or delete; each saved search is a chip that applies it. Preview an alert shows what a ping looks like.
 * Edit (#1613) changes a saved search's name and channels, here and in the desktop's table of saved searches.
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
import { NO_FILTERS, reaching, savedMessage, yearOf, type GiveCar } from "./filters";
import type { Give } from "./useGiveCover";
import { autoName, type Channel, type Saved } from "./useSaved";

const CHANNELS: Channel[] = ["Push", "Email", "WhatsApp"];
const QUIET = "No messages: new matches only show in Alerts.";

export type Ping = { s: Saved; car: GiveCar } | null;

/** WhatsApp is offered only when it can reach the dealer (#1613); one already chosen stays in view, to take off. */
function PingBy({ channels, change, whatsappOff }: { channels: Channel[]; change: (channels: Channel[]) => void; whatsappOff?: string | null }) {
  return (
    <View style={{ gap: 6 }}>
      <Text nativeID="ping-by" style={[TYPE.textSm, { color: C.sand }]}>Ping me by</Text>
      <View role="group" aria-labelledby="ping-by">
        <Chips>
          {CHANNELS.filter((c) => c !== "WhatsApp" || whatsappOff === null || channels.includes(c)).map((c) => (
            <Chip key={c} label={c} on={channels.includes(c)} testID={`channel-${c}`}
              onPress={() => change(channels.includes(c) ? channels.filter((y) => y !== c) : [...channels, c])} />
          ))}
        </Chips>
      </View>
      {whatsappOff ? <Text testID="whatsapp-off" style={[TYPE.textSm, { color: C.sand }]}>{whatsappOff}</Text> : null}
    </View>
  );
}

/** A saved search's name and channels; its filters stay as saved. Mounted per search (`key`), so it opens as stored. */
export function EditSearch({ g, search, onClose }: { g: Give; search: Saved; onClose: () => void }) {
  const desk = useDesk();
  const [name, setName] = useState(search.name);
  const [channels, setChannels] = useState<Channel[]>(search.channels ?? []);
  const [busy, setBusy] = useState(false);
  const btn = desk ? { minWidth: 140 } : null;
  const save = async () => {
    setBusy(true);
    const kept = await g.saved.edit(search.id, name.trim(), channels);
    setBusy(false);
    if (kept) onClose();
  };
  return (
    <Sheet open onClose={onClose} title="Edit saved search" testID="edit-search" accent={C.sky} icon="bookmark"
      actions={<>
        <Btn kind="info" block={!desk} style={btn} label={busy ? "Saving…" : "Save"} onPress={save} disabled={busy || !name.trim()} testID="edit-search-save" />
        <Btn block={!desk} style={btn} label="Cancel" onPress={onClose} />
      </>}>
      <View style={{ gap: 14 }}>
        <Labelled label="Name"><Field value={name} onChangeText={setName} maxLength={80} testID="edit-search-name" /></Labelled>
        <PingBy channels={channels} change={setChannels} whatsappOff={g.saved.whatsappOff} />
        {reaching(channels, g.saved.whatsappOff).length ? null : <Text style={[TYPE.textSm, { color: C.sand }]}>{QUIET}</Text>}
      </View>
    </Sheet>
  );
}

export function SaveSearch({ g, onPing, showChips = true, label }: { g: Give; onPing?: (p: Ping) => void; showChips?: boolean; label?: string }) {
  const desk = useDesk();
  const sv = g.saved;
  const [form, setForm] = useState<{ name: string; channels: Channel[] } | null>(null);
  const [editing, setEditing] = useState<Saved | null>(null);
  const btn = desk ? { minWidth: 140 } : null;
  // The server takes names of up to 80 characters, and many filters make a longer one (#1613).
  const suggested = () => autoName(g.f).slice(0, 80).trim();
  // Only with a car to show: with no saved search matching one, the preview opened nothing (#1613).
  const sample = form && onPing ? sv.preview() : null;
  const save = async () => {
    if (!form) return;
    // As chosen: no channel means a search saved without alerts, never a quiet fallback to Push (#235).
    if (await sv.save(form.name.trim() || suggested(), form.channels)) {
      setForm(null);
      g.flash(savedMessage(form.channels));
    }
  };
  return (
    <>
      <Btn small kind={desk ? "graphite" : "ghost"} label={label ?? (desk ? "Save search" : "Save this search")} icon={desk ? "plus" : undefined}
        style={desk ? s.saveButton : undefined} onPress={() => setForm({ name: suggested(), channels: ["Push"] })} testID="save-search" />
      {showChips && sv.rows?.length ? (
        <>
          <Text style={[TYPE.textSm, { color: C.sand }]}>Saved searches</Text>
          {sv.rows.map((x) => (
            <Chip key={x.id} label={`${x.name}${!x.alerts ? " · alerts off" : reaching(x.channels, sv.whatsappOff).length ? "" : " · no messages"}`} on={sv.isCurrent(x)}
              onPress={() => g.setAll({ ...NO_FILTERS, ...x.filters })} testID={`saved-${x.name}`} />
          ))}
        </>
      ) : null}
      {editing ? <EditSearch key={editing.id} g={g} search={editing} onClose={() => setEditing(null)} /> : null}
      <Sheet open={!!form} onClose={() => setForm(null)} title="Save this search" testID="save-sheet" accent={C.sky} icon="bookmark"
        actions={<>
          <Btn kind="info" block={!desk} style={btn} label={sv.saving ? "Saving…" : "Save"} onPress={save} disabled={!sv.canSave || sv.saving} testID="saved-save" />
          <Btn block={!desk} style={btn} label="Cancel" onPress={() => setForm(null)} />
        </>}>
        {form ? (
          <View style={{ gap: 14 }}>
            {sv.hint ? <Text style={[TYPE.textSm, { color: C.amber }]}>{sv.hint}</Text> : null}
            <Labelled label="Name"><Field value={form.name} onChangeText={(name) => setForm({ ...form, name })} maxLength={80} testID="saved-name" /></Labelled>
            <Text style={[TYPE.textSm, { color: C.sand }]}>
              {`${g.res.length} car${g.res.length === 1 ? "" : "s"} match today. ${form.channels.length ? "We'll ping you when a new one arrives." : QUIET}`}
            </Text>
            <PingBy channels={form.channels} change={(channels) => setForm({ ...form, channels })} whatsappOff={sv.whatsappOff} />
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
                      <Pressable onPress={() => { setForm(null); setEditing(x); }} accessibilityRole="button" accessibilityLabel={`Edit ${x.name}`} style={s.del}>
                        <NavIcon name="edit" size={16} color={C.sand} />
                      </Pressable>
                      <Pressable onPress={() => sv.remove(x.id)} accessibilityRole="button" accessibilityLabel={`Delete ${x.name}`} style={s.del}>
                        <NavIcon name="x" size={16} color={C.sand} />
                      </Pressable>
                    </Row>
                  ))}
                </Rows>
              </View>
            ) : null}
            {onPing && sample ? <TextLink label="Preview an alert" onPress={() => { setForm(null); onPing(sample); }} testID="preview-alert" /> : null}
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
        <Text style={[TYPE.textXs, body(400), { color: C.sand }]}>{["TradeApp", ...ping.s.channels, "now"].join(" · ")}</Text>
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
