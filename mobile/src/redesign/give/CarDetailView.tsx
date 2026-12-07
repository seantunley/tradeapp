/** Give cover car detail: a pop-up on the desktop (#6c), full screen on the phone (#6d). Give or decline moves on. */
import React, { useState } from "react";
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { rand } from "../format";
import { body, heading } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Label, Tag } from "../ui";
import { conditionLabel, serviceLabel } from "../vehicle/model";
import { useMarket } from "../vehicle/useMarket";
import { OFF_FEED, offFeedMine } from "@/src/utils/coverFeed";
import { CoverBox } from "./CoverBox";
import { ConditionService, facts, Identity, Listings, MileageIndicator, Recalls, Recon, Reports, TuValues } from "./DetailSections";
import { timeLeft, yearOf, type GiveCar } from "./filters";
import type { Tab } from "./useGiveCover";
import { useCarDetail } from "./useCarDetail";

const STATUS: Record<Tab, string> = { waiting: "Waiting for your cover", given: "Cover given", declined: "Declined" };

function Photos({ sub, height, thumbs }: { sub: any; height?: number; thumbs: boolean }) {
  const t = useTokens();
  const list = PHOTO_ORDER.map((p) => ({ uri: resolvePhoto(sub?.photos, p.key, p.fallback), label: p.label }));
  const [i, setI] = useState(0);
  const cur = list[i];
  const nav = (d: number) => setI((i + d + list.length) % list.length);
  const round = [s.round, { borderColor: t.divider, backgroundColor: t.bg }];
  return (
    <View style={{ gap: 8 }}>
      <View style={[height ? { height } : { aspectRatio: 16 / 7, borderRadius: 10 }, s.main]}>
        {cur.uri ? <Image source={{ uri: cur.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
        {!cur.uri ? <Label size={12} style={{ color: t.muted }}>{cur.label}</Label> : null}
        <Pressable onPress={() => nav(-1)} style={[...round, { left: 12 }]} accessibilityLabel="Previous photo"><NavIcon name="back" size={18} color={t.text} /></Pressable>
        <Pressable onPress={() => nav(1)} style={[...round, { right: 12 }]} accessibilityLabel="Next photo"><NavIcon name="chevron" size={18} color={t.text} /></Pressable>
        {thumbs ? (
          <View style={[s.pos, { backgroundColor: t.bg, borderColor: t.divider }]}><Text style={[body(600), { fontSize: 12, color: t.text }]}>{`${i + 1} / ${list.length}`}</Text></View>
        ) : (
          <View style={s.dots}>{list.map((p, k) => <View key={p.label} style={{ width: k === i ? 16 : 6, height: 6, borderRadius: 999, backgroundColor: k === i ? t.text : t.divider }} />)}</View>
        )}
      </View>
      {thumbs ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          {list.map((p, k) => (
            <Pressable key={p.label} onPress={() => setI(k)} style={[s.thumb, { borderWidth: k === i ? 2 : 0, borderColor: t.text, opacity: k === i ? 1 : 0.7 }]}>
              {p.uri ? <Image source={{ uri: p.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
              <Text style={[body(600), { fontSize: 9, letterSpacing: 0.72, textTransform: "uppercase", color: t.text }]}>{p.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function CarDetailView({ cars, car, session, tab, wide, onPick, onClose, onProcessed }: {
  /** The queue Previous and Next step through. */
  cars: GiveCar[];
  /** The open car, pinned by identity: a reload that reorders or drops cars never moves it. */
  car: GiveCar | null;
  /** This opening of the detail (user, acting dealership and an open counter): see useCarDetail. */
  session: string; tab: Tab; wide: boolean;
  onPick: (c: GiveCar) => void; onClose: () => void;
  /** A cover was given or the car declined: the caller moves on and reloads the queue. */
  onProcessed: (id: string, message: string) => void;
}) {
  const t = useTokens();
  const now = useNow();
  const insets = useSafeAreaInsets();
  const d = useCarDetail(car?.id ?? null, session);
  const market = useMarket(d.sub, !!d.sub);
  const title = car ? [yearOf(car), car.make_name, car.model_name, car.derivative_name].filter(Boolean).join(" ") : "";
  const closes = car ? timeLeft(car, now) : "";
  const declined = d.mine?.status === "declined"; // the owner declined this dealer's cover (#442)
  const label = declined ? `Give another price · ${rand(d.val)}`
    : d.mine ? `Update cover · ${rand(d.val)}` : d.val ? `Give cover · ${rand(d.val)}` : "Give cover";
  const index = car ? cars.findIndex((c) => c.id === car.id) : -1;
  // A give or decline in flight: no stepping, closing or second write until it answers, so its result lands on its car.
  const locked = d.busy;
  const close = () => { if (!locked && !d.pending()) onClose(); };
  const canStep = (dir: -1 | 1) => !locked && index >= 0 && !!cars[index + dir];
  const step = (dir: -1 | 1) => { if (canStep(dir) && !d.pending()) onPick(cars[index + dir]); };
  const give = () => {
    const id = car?.id, message = `Cover given · ${title} · ${rand(d.val)}`;
    if (id) d.give().then((ok) => { if (ok) onProcessed(id, message); });
  };
  const decline = () => {
    const id = car?.id, message = `Declined · ${title}`;
    if (id) d.decline().then((ok) => { if (ok) onProcessed(id, message); });
  };
  const pos = index >= 0 ? `${index + 1} of ${cars.length}` : "";
  const sub = d.sub;
  const stepBtn = (dir: -1 | 1) => (
    <Btn label={dir < 0 ? "Previous" : "Next"} disabled={!canStep(dir)} onPress={() => step(dir)}
      testID={dir < 0 ? "detail-prev" : "detail-next"} style={{ paddingVertical: 7, paddingHorizontal: 12 }} />
  );
  const status = d.error ? (
    <View testID="detail-error" style={[s.status, { borderColor: t.danger }]}>
      <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>{`Couldn't open this car (${d.error}).`}</Text>
      <Btn label="Retry" onPress={d.retry} testID="detail-retry" />
    </View>
  ) : d.loading ? <Text testID="detail-loading" style={[body(400), { fontSize: 14, color: t.muted }]}>Loading the car…</Text>
    : !d.canPlace && sub ? ( // out of the live feed or concluded (#454): no cover is given or changed
      <View testID="detail-off-feed" style={[s.status, { borderColor: t.divider }]}>
        <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>
          {d.mine ? `${offFeedMine(declined)} Your cover: ${rand(d.mine.price_zar)}.` : OFF_FEED}
        </Text>
      </View>
    ) : declined ? (
      <View testID="detail-declined" style={[s.status, { borderColor: t.divider }]}>
        <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>
          {`The dealer declined your cover of ${rand(d.mine.price_zar)}. You can give another price while the car is in the live feed.`}
        </Text>
      </View>
    ) : null;
  const body1 = sub ? (
    <>
      <Identity sub={sub} columns={wide ? 3 : 2} />
      <MileageIndicator sub={sub} />
      <ConditionService sub={sub} />
      <Recalls sub={sub} />
      <Recon sub={sub} />
      <Reports reports={d.reports} />
    </>
  ) : null;
  return (
    <Modal visible={!!car} transparent animationType={wide ? "fade" : "slide"} onRequestClose={close}>
      <Pressable style={s.scrim} onPress={close} />
      {wide ? (
        <View style={[s.popup, { backgroundColor: t.bg, borderColor: t.divider }]}>
          <View style={[s.top, { borderBottomColor: t.divider }]}>
            {stepBtn(-1)}{stepBtn(1)}
            <Text style={[body(400), { fontSize: 13, marginLeft: 6, color: t.muted }]}>{pos}</Text>
            <View style={{ flex: 1 }} />
            <Pressable onPress={close} disabled={locked} accessibilityLabel="Close" style={s.close}><Text style={[body(400), { fontSize: 20, color: t.text }]}>×</Text></Pressable>
          </View>
          <ScrollView contentContainerStyle={{ paddingVertical: 24, paddingHorizontal: 28, gap: 18 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
              <View style={{ flex: 1 }}>
                <Text style={[body(500), { fontSize: 11, letterSpacing: 1.32, color: t.muted }]}>{[car?.reference, closes].filter(Boolean).join(" · ")}</Text>
                <Text style={[heading(600), { fontSize: 32, lineHeight: 35.84, letterSpacing: -0.48, marginTop: 2, color: t.text }]}>{title}</Text>
                <Text style={[body(400), { fontSize: 14, lineHeight: 21.7, color: t.text65 }]}>
                  {[car?.dealership_province, conditionLabel(car), serviceLabel(car)].filter(Boolean).join(" · ")}
                </Text>
              </View>
              <Tag label={STATUS[tab]} />
            </View>
            {status}
            {sub ? <Photos sub={sub} thumbs /> : null}
            <View style={{ flexDirection: "row", gap: 20, alignItems: "flex-start" }}>
              <View style={{ flex: 1, minWidth: 0, gap: 14 }}>{body1}</View>
              <View style={{ width: 320, gap: 20 }}>
                {sub && d.canPlace ? <CoverBox d={d} label={label} onGive={give} onDecline={decline} /> : null}
                {sub ? <TuValues sub={sub} /> : null}
                {sub ? <Listings sites={market} /> : null}
              </View>
            </View>
          </ScrollView>
        </View>
      ) : (
        <View style={[s.sheet, { backgroundColor: t.bg, borderTopColor: t.divider }]}>
          <View style={[s.top, { borderBottomColor: t.divider, paddingVertical: 10, paddingHorizontal: 12 }]}>
            <Pressable onPress={close} disabled={locked} accessibilityLabel="Close" style={s.icon44}><NavIcon name="down" size={20} color={t.text} /></Pressable>
            <Text style={[body(400), { flex: 1, textAlign: "center", fontSize: 13, color: t.muted }]}>{pos}</Text>
            <Pressable onPress={() => step(-1)} disabled={!canStep(-1)} accessibilityLabel="Previous car" testID="detail-prev"
              style={[s.icon44, s.outline, { borderColor: t.divider, opacity: canStep(-1) ? 1 : 0.45 }]}><NavIcon name="back" size={18} color={t.text} /></Pressable>
            <Pressable onPress={() => step(1)} disabled={!canStep(1)} accessibilityLabel="Next car" testID="detail-next"
              style={[s.icon44, s.outline, { borderColor: t.divider, opacity: canStep(1) ? 1 : 0.45 }]}><NavIcon name="chevron" size={18} color={t.text} /></Pressable>
          </View>
          <ScrollView contentContainerStyle={{ paddingBottom: 16, gap: 14 }}>
            {sub ? <Photos sub={sub} height={220} thumbs={false} /> : null}
            {status ? <View style={{ paddingHorizontal: 16 }}>{status}</View> : null}
            <View style={{ paddingHorizontal: 16, gap: 14 }}>
              <View>
                <Text style={[body(500), { fontSize: 11, letterSpacing: 1.32, color: t.muted }]}>{[car?.reference, closes].filter(Boolean).join(" · ")}</Text>
                <Text style={[heading(600), { fontSize: 24, lineHeight: 26.4, marginTop: 2, color: t.text }]}>{title}</Text>
                <Text style={[body(400), { fontSize: 13, marginTop: 4, color: t.text65 }]}>{[car?.dealership_province, serviceLabel(car)].filter(Boolean).join(" · ")}</Text>
              </View>
              {sub ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {facts(sub, closes).map(([k, v]) => (
                    <View key={k} style={[s.fact, { borderColor: t.divider }]}>
                      <Label size={10} style={{ color: t.mode === "dark" ? "rgba(244,244,242,0.55)" : "rgba(12,12,12,0.55)" }}>{k}</Label>
                      <Text style={[heading(600), { fontSize: 17, color: t.text }]}>{v}</Text>
                    </View>
                  ))}
                </View>
              ) : null}
              {body1}
              {sub ? <TuValues sub={sub} /> : null}
              {sub ? <Listings sites={market} /> : null}
            </View>
          </ScrollView>
          {sub && d.canPlace ? <View style={{ paddingBottom: insets.bottom }}><CoverBox compact d={d} label={label} onGive={give} onDecline={decline} /></View> : null}
        </View>
      )}
    </Modal>
  );
}

const s = StyleSheet.create({
  scrim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.62)" },
  popup: { position: "absolute", top: 20, bottom: 20, alignSelf: "center", width: 1120, maxWidth: "96%", maxHeight: 900, borderWidth: 1, borderRadius: 14, overflow: "hidden" },
  sheet: { position: "absolute", left: 0, right: 0, top: 34, bottom: 0, borderTopLeftRadius: 16, borderTopRightRadius: 16, borderTopWidth: 1, overflow: "hidden" },
  top: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10, paddingHorizontal: 14, borderBottomWidth: 1 },
  close: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  icon44: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  outline: { borderWidth: 1 },
  main: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
  round: { position: "absolute", top: "50%", marginTop: -21, width: 42, height: 42, borderRadius: 21, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  pos: { position: "absolute", bottom: 10, right: 12, paddingVertical: 3, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1 },
  dots: { position: "absolute", bottom: 10, left: 0, right: 0, flexDirection: "row", justifyContent: "center", gap: 5 },
  thumb: { flex: 1, aspectRatio: 4 / 3, borderRadius: 6, overflow: "hidden", justifyContent: "flex-end", padding: 5 },
  status: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14 },
  fact: { width: "48.5%", padding: 10, borderWidth: 1, borderRadius: 8 },
});
