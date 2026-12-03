/**
 * Get cover (02, desktop #4a): the 4-step strip, "Scan with your phone" (an SMS link through BulkSMS; the details land
 * here), "Enter it yourself", the draft to resume; on the right, Current covers. No R50: billing is removed (#209).
 */
import React, { useEffect, useRef, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { ago, expiry, rand } from "../format";
import { body, heading, mono } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Card, Field, Label, Tag } from "../ui";
import { SHORT_STAGE } from "../submissions/board";
import { stageOf } from "../vehicle/model";

const STEPS = ["Vehicle · scan or type", "Service history & plans", "Condition & photos", "Recon & submit"];

type Link = { id: string; url: string; sent: boolean; to: string };

function useScanLink() {
  const router = useRouter();
  const [link, setLink] = useState<Link | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  const send = async () => {
    try {
      const l: Link = await apiFetch("/api/scan-links", { method: "POST" });
      setLink(l);
      if (timer.current) clearInterval(timer.current);
      timer.current = setInterval(async () => {
        try {
          const s = await apiFetch(`/api/scan-links/${l.id}`);
          if (s?.status === "scanned") {
            if (timer.current) clearInterval(timer.current);
            router.push(`/submit?link=${l.id}` as never);
          }
        } catch {
          if (timer.current) clearInterval(timer.current); // expired or gone
        }
      }, 3000);
    } catch (e: any) {
      toast.error("Couldn't send the scan link", e);
    }
  };
  return { link, send };
}

function useLists() {
  const [cars, setCars] = useState<any[]>([]);
  const [drafts, setDrafts] = useState<any[]>([]);
  const [phone, setPhone] = useState<string>("");
  useEffect(() => {
    let live = true;
    apiFetch("/api/submissions/my").then((r: any) => live && setCars((Array.isArray(r) ? r : r?.submissions ?? [])
      .filter((s: any) => !s.retracted && ["await", "decide"].includes(stageOf(s))))).catch(() => {});
    apiFetch("/api/drafts").then((r: any) => live && setDrafts(r?.drafts ?? [])).catch(() => {});
    apiFetch("/api/auth/me").then((r: any) => live && setPhone((r?.user ?? r)?.dealer_info?.phone ?? "")).catch(() => {});
    return () => { live = false; };
  }, []);
  return { cars, drafts, phone };
}

const maskPhone = (p: string) => { const d = p.replace(/\D/g, ""); return d.length >= 7 ? `${d.slice(0, 3)} ••• ${d.slice(-4)}` : ""; };
const draftTitle = (d: any) => d?.title || [d?.data?.year_registered, d?.data?.make, d?.data?.model].filter(Boolean).join(" ") || "your draft";

export function GetCoverDesktop() {
  const t = useTokens();
  const router = useRouter();
  const now = useNow();
  const { link, send } = useScanLink();
  const { cars, drafts, phone } = useLists();
  const [reg, setReg] = useState("");
  const [vin, setVin] = useState("");
  const label = (text: string) => <Text style={[body(400), { fontSize: 12, marginBottom: 5, color: t.text70 }]}>{text}</Text>;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={s.page}>
      <View style={{ flex: 1, minWidth: 0, gap: 20 }}>
        <View>
          <Text style={[heading(600), { fontSize: 52, lineHeight: 52, letterSpacing: -0.78, color: t.text }]}>Get cover</Text>
          <Text style={[body(400), { fontSize: 15, lineHeight: 23.25, marginTop: 6, color: t.text70 }]}>Scan the disc. TradeAPP values the car and the network places blind covers.</Text>
        </View>
        <Card style={{ padding: 28, gap: 16 }}>
          <View style={[s.strip, { borderColor: t.divider }]}>
            {STEPS.map((x, i) => (
              <View key={x} style={[s.step, i < 3 && { borderRightWidth: 1, borderRightColor: t.divider }, i === 0 && { backgroundColor: t.selected }]}>
                <Label size={10}>{`Step ${i + 1}`}</Label>
                <Text style={[heading(600), { fontSize: 15, color: t.text }]}>{x}</Text>
              </View>
            ))}
          </View>
          <View style={{ flexDirection: "row", gap: 16 }}>
            {/* Padding-free half, so the two halves split evenly as the prototype's 1fr 1fr grid does. */}
            <View style={{ flex: 1, flexBasis: 0, minWidth: 0 }}>
            <View style={[s.scan, { borderColor: t.divider }]}>
              <NavIcon name="getCover" size={40} color={t.text} />
              <Text style={[heading(600), { fontSize: 20, color: t.text }]}>Scan with your phone</Text>
              {link ? (
                link.sent ? (
                  <Text style={[body(400), s.l13, { textAlign: "center", color: t.text65 }]}>{`Sent to ${link.to}. Open it on your phone and scan the disc; the details land here.`}</Text>
                ) : (
                  <View style={{ gap: 6, alignItems: "center" }}>
                    <Text style={[body(400), s.l13, { textAlign: "center", color: t.text65 }]}>{"SMS isn't set up yet. Open this link on your phone, signed in:"}</Text>
                    <Text selectable style={[mono, { fontSize: 12, textAlign: "center", color: t.text }]}>{link.url}</Text>
                  </View>
                )
              ) : (
                <Text style={[body(400), s.l13, { textAlign: "center", color: t.text65 }]}>
                  {`We'll text a scan link to ${maskPhone(phone) || "your phone"}. The details land here.`}
                </Text>
              )}
              <Btn kind="primary" size={16} label={link ? "Send again" : "Send scan link"} onPress={send} style={{ paddingVertical: 11, paddingHorizontal: 20 }} testID="send-scan-link" />
              <Btn kind="ghost" size={13} label="or upload a photo of the disc" onPress={() => router.push("/scan" as never)} />
            </View>
            </View>
            <View style={{ flex: 1, flexBasis: 0, minWidth: 0, gap: 12, paddingVertical: 4 }}>
              <Text style={[heading(600), { fontSize: 20, color: t.text }]}>Enter it yourself</Text>
              <View>{label("Registration")}<Field value={reg} onChangeText={setReg} placeholder="e.g. CA 482-913" style={{ borderRadius: 8 }} /></View>
              <View>{label("VIN")}<Field value={vin} onChangeText={(v) => setVin(v.toUpperCase())} placeholder="17 characters" style={[mono, { borderRadius: 8 }]} /></View>
              <Btn size={15} label="Continue to vehicle details" style={{ paddingVertical: 11 }} testID="enter-continue"
                onPress={() => router.push(`/submit?reg=${encodeURIComponent(reg.trim())}&vin=${encodeURIComponent(vin.trim())}` as never)} />
              {drafts.length ? (
                <Text style={[body(400), { fontSize: 12, color: t.mode === "dark" ? "rgba(244,244,242,0.55)" : "rgba(12,12,12,0.55)" }]}>
                  {`${drafts.length} draft${drafts.length > 1 ? "s" : ""} saved · `}
                  <Text onPress={() => router.push(`/submit?draft=${drafts[0].id}` as never)} style={{ color: t.accentLink, textDecorationLine: "underline" }}>{`Resume ${draftTitle(drafts[0])}`}</Text>
                </Text>
              ) : null}
            </View>
          </View>
        </Card>
      </View>
      <View style={{ width: 440, gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" }}>
          <Text style={[heading(600), { fontSize: 22, color: t.text }]}>Current covers</Text>
          <Text onPress={() => router.push("/submissions" as never)} style={[body(400), { fontSize: 13, color: t.accentLink, textDecorationLine: "underline" }]}>All submissions →</Text>
        </View>
        {cars.map((c) => {
          const n = c.cover_count ?? 0;
          const exp = expiry(c.next_cover_expires_at, now);
          const muted = t.muted;
          return (
            <Pressable key={c.id} onPress={() => router.push(`/covers/${c.id}` as never)} testID={`current-${c.id}`}
              style={({ hovered }: any) => [s.car, { borderColor: hovered ? t.text : t.divider }]}>
              <View style={[s.thumb, { borderColor: t.divider }]}>{c.thumbnail ? <Image source={{ uri: c.thumbnail }} style={StyleSheet.absoluteFill} /> : <Hatch />}</View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[heading(600), { fontSize: 16, lineHeight: 18.4, color: t.text }]}>{[c.year_registered ?? c.year, c.make_name, c.model_name].filter(Boolean).join(" ")}</Text>
                <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: muted }]}>{n ? `${n} cover${n === 1 ? "" : "s"}` : "No covers yet"}</Text>
                {n ? (
                  <>
                    <View style={{ flexDirection: "row", gap: 10, marginTop: 6 }}>
                      {[["Highest cover", rand(c.highest_cover_zar), c.highest_cover_by || ""],
                        ["Last cover", ago(c.last_cover_at, now), [c.last_cover_by, c.last_cover_zar ? rand(c.last_cover_zar) : null].filter(Boolean).join(" · ")]].map(([k, v, w]) => (
                        <View key={k} style={{ flex: 1, minWidth: 0 }}>
                          <Label size={9.5}>{k}</Label>
                          <Text numberOfLines={1} style={[heading(600), { fontSize: 15, color: t.text }]}>{v}</Text>
                          <Text numberOfLines={1} style={[body(400), { fontSize: 11, color: muted }]}>{w}</Text>
                        </View>
                      ))}
                    </View>
                    {exp.text && !exp.expired ? (
                      <Text style={[body(600), { fontSize: 11.5, marginTop: 6, color: exp.warn ? t.warning : muted }]}>{exp.text.replace("Expires in", "Next cover expires in")}</Text>
                    ) : null}
                  </>
                ) : null}
              </View>
              <Tag label={SHORT_STAGE[stageOf(c)]} />
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { flexDirection: "row", gap: 40, paddingTop: 40, paddingHorizontal: 40, paddingBottom: 48 },
  l13: { fontSize: 13, lineHeight: 20.15 },
  strip: { flexDirection: "row", borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  step: { flex: 1, paddingVertical: 10, paddingHorizontal: 12 },
  scan: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 28, borderWidth: 1, borderStyle: "dashed", borderRadius: 8 },
  car: { flexDirection: "row", alignItems: "flex-start", gap: 12, padding: 12, borderWidth: 1, borderRadius: 8 },
  thumb: { width: 64, height: 46, borderRadius: 4, borderWidth: 1, overflow: "hidden" },
});
