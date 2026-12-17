import React, { useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { body } from "../fonts";
import { C } from "../tokens";
import { makeKey } from "./picks";
import type { Give } from "./useGiveCover";

const actions = [[2, "★  Favourite this make"], [1, "♥  Show me more"], [-1, "⊖  Show me fewer"], [0, "Clear preference"]] as const;

export function MakeMenu({ g, name }: { g: Give; name: string }) {
  const flight = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => flight.current?.abort(), []);
  const current = g.picks?.[makeKey(name)] ?? 0;
  const close = () => { if (!flight.current) g.tune(null); };
  async function save(vote: number) {
    if (flight.current) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch("/api/cover/preferences/make", {
        method: "PATCH", signal: controller.signal, body: JSON.stringify({ make: name, vote }),
      });
      if (!controller.signal.aborted) g.savePicks(response.picks, response.learning === true, true);
    } catch (err) {
      if (!controller.signal.aborted) setError((err as { status?: number }).status === 422
        ? "This make is unavailable. Check My picks." : "Couldn’t save your choice. Try again.");
    } finally {
      flight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <Modal transparent animationType="fade" onRequestClose={close}>
    <View style={s.veil}>
      <ScrollView style={s.dialog} contentContainerStyle={{ padding: 20, gap: 6 }}>
        <Text accessibilityRole="header" style={[s.text, { fontSize: 24 }]}>{name}</Text>
        <Text style={{ ...body(400), color: C.paper, marginBottom: 10 }}>Change where this make appears in your feed.</Text>
        {actions.map(([vote, title]) => <Pressable key={vote} disabled={busy || vote === current}
          accessibilityRole="button" accessibilityState={{ selected: vote === current }} onPress={() => void save(vote)}
          style={[s.option, vote === current && { borderColor: C.brandGreen }]}>
          <Text style={s.text}>{title}{vote === current ? "   ✓" : ""}</Text>
        </Pressable>)}
        {error ? <Text accessibilityRole="alert" style={s.text}>{error}</Text> : null}
        <Pressable accessibilityRole="button" disabled={busy} onPress={close} style={s.cancel}>
          <Text style={[s.text, { color: C.brandGreen }]}>{busy ? "Saving…" : "Cancel"}</Text>
        </Pressable>
      </ScrollView>
    </View>
  </Modal>;
}

const s = StyleSheet.create({
  veil: { flex: 1, justifyContent: "center", alignItems: "center", padding: 18, backgroundColor: "#000a" },
  dialog: { flexGrow: 0, backgroundColor: C.slate, width: "100%", maxWidth: 410, borderRadius: 20 },
  option: { padding: 14, backgroundColor: C.void, borderRadius: 12, borderWidth: 1, borderColor: C.mist },
  cancel: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  text: { ...body(600), fontSize: 16, color: C.white },
});
