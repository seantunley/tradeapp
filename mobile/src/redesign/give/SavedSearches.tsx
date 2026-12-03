/** Saved searches in the Give cover sidebar (#6a): rows with alerts and delete, Save this search, Preview an alert. */
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { km } from "../format";
import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { Btn, Field, Label } from "../ui";
import { Chip } from "./FilterSidebar";
import { NO_FILTERS, savedMessage, yearOf, type GiveCar } from "./filters";
import type { Give } from "./useGiveCover";
import { autoName, type Channel, type Saved } from "./useSaved";

const CHANNELS: Channel[] = ["Push", "Email", "WhatsApp"];

export type Ping = { s: Saved; car: GiveCar } | null;

export function SavedSearches({ g, onPing }: { g: Give; onPing: (p: Ping) => void }) {
  const t = useTokens();
  const sv = g.saved;
  const [form, setForm] = useState<{ name: string; channels: Channel[] } | null>(null);
  return (
    <View style={[s.block, { borderBottomColor: t.divider }]}>
      <Label style={{ letterSpacing: 1.32 }}>Saved searches</Label>
      {sv.rows.map((x) => {
        const on = sv.isCurrent(x);
        return (
          <View key={x.id} style={[s.row, { borderColor: on ? t.text : t.divider, backgroundColor: on ? t.selected : "transparent" }]}>
            <Pressable style={{ flex: 1, minWidth: 0 }} onPress={() => g.setAll({ ...NO_FILTERS, ...x.filters })} testID={`saved-${x.name}`}>
              <Text numberOfLines={1} style={[heading(600), { fontSize: 14, color: t.text }]}>{x.name}</Text>
              <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.muted }]}>{sv.meta(x)}</Text>
            </Pressable>
            <Pressable onPress={() => sv.toggle(x)} accessibilityLabel={x.alerts ? "Turn alerts off" : "Turn alerts on"} style={s.icon}>
              <NavIcon name="bell" size={16} color={x.alerts ? t.text : t.muted} fill={x.alerts ? t.text : "none"} />
            </Pressable>
            <Pressable onPress={() => sv.remove(x.id)} accessibilityLabel="Delete" style={s.icon}><NavIcon name="x" size={14} color={t.muted} /></Pressable>
          </View>
        );
      })}
      {form ? (
        <View style={[s.form, { borderColor: t.text }]}>
          <View>
            <Text style={[body(400), { fontSize: 12, marginBottom: 5, color: t.text70 }]}>Name</Text>
            <Field value={form.name} onChangeText={(name) => setForm({ ...form, name })} style={{ borderRadius: 8 }} testID="saved-name" />
          </View>
          <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.muted }]}>
            {`${g.res.length} car${g.res.length === 1 ? "" : "s"} match today. ${form.channels.length ? "We'll ping you when a new one arrives." : "No alerts: pick how to be pinged, or save it without."}`}
          </Text>
          <View>
            <Text style={[body(400), { fontSize: 12, marginBottom: 5, color: t.text70 }]}>Ping me by</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {CHANNELS.map((c) => (
                <Chip key={c} label={c} on={form.channels.includes(c)}
                  onPress={() => setForm({ ...form, channels: form.channels.includes(c) ? form.channels.filter((y) => y !== c) : [...form.channels, c] })} />
              ))}
            </View>
          </View>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <Btn label="Cancel" onPress={() => setForm(null)} style={{ flex: 1 }} />
            <Btn kind="primary" label="Save" testID="saved-save" style={{ flex: 1 }}
              onPress={async () => {
                // As chosen: no channel means a search saved without alerts, never a quiet fallback to Push (#235).
                if (await sv.save(form.name.trim() || autoName(g.f), form.channels)) {
                  setForm(null);
                  g.flash(savedMessage(form.channels));
                }
              }} />
          </View>
        </View>
      ) : (
        <>
          <Btn disabled={!sv.canSave} onPress={() => setForm({ name: autoName(g.f), channels: ["Push"] })} testID="save-search"
            label={<><NavIcon name="bookmark" size={14} color={t.text} /><Text style={[heading(600), { fontSize: 14, color: t.text }]}>Save this search</Text></>} />
          {sv.hint ? <Text style={[body(400), { fontSize: 12, color: t.muted }]}>{sv.hint}</Text> : null}
        </>
      )}
      <Pressable onPress={() => onPing(sv.preview())} style={{ alignSelf: "flex-start" }} testID="preview-alert">
        <Text style={[body(400), { fontSize: 12, color: t.text, textDecorationLine: "underline", textDecorationColor: t.accent }]}>Preview an alert</Text>
      </Pressable>
    </View>
  );
}

/** What an alert looks like (the prototype's "Preview an alert"): name, the car, View car / Dismiss. */
export function PingCard({ ping, onView, onClose }: { ping: Ping; onView: (c: GiveCar) => void; onClose: () => void }) {
  const t = useTokens();
  if (!ping) return null;
  const c = ping.car;
  const car = [yearOf(c), c.make_name, c.model_name].filter(Boolean).join(" ");
  return (
    <View style={[s.ping, { backgroundColor: t.surface, borderColor: t.divider }]}>
      <View style={[s.pingIcon, { backgroundColor: t.accent }]}><NavIcon name="bell" size={18} color={t.onAccent} /></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <Text style={[body(400), { fontSize: 12, color: t.muted }]}>{`TradeApp · ${ping.s.channels.join(" · ")}`}</Text>
          <Text style={[body(400), { fontSize: 12, color: t.muted }]}>now</Text>
        </View>
        <Text style={[heading(600), { fontSize: 16, marginTop: 2, color: t.text }]}>{`New match · ${ping.s.name}`}</Text>
        <Text style={[body(400), { fontSize: 13, marginTop: 2, color: t.text }]}>{[car, km(c.mileage), c.dealership_province].filter(Boolean).join(" · ")}</Text>
        <View style={{ flexDirection: "row", gap: 6, marginTop: 10 }}>
          <Btn kind="primary" label="View car" onPress={() => onView(c)} style={{ paddingVertical: 7, paddingHorizontal: 14 }} />
          <Btn kind="ghost" label="Dismiss" onPress={onClose} />
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  block: { gap: 8, paddingBottom: 14, marginBottom: 12, borderBottomWidth: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 8, paddingLeft: 10, paddingRight: 6, borderRadius: 10, borderWidth: 1 },
  icon: { width: 28, height: 28, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  form: { padding: 12, borderRadius: 10, borderWidth: 1, gap: 10 },
  ping: { position: "absolute", top: 70, right: 24, width: 370, padding: 14, borderRadius: 14, borderWidth: 1, flexDirection: "row", gap: 12,
    shadowColor: "#000", shadowOpacity: 0.22, shadowRadius: 32, shadowOffset: { width: 0, height: 12 }, zIndex: 10 },
  pingIcon: { width: 38, height: 38, borderRadius: 10, alignItems: "center", justifyContent: "center" },
});
