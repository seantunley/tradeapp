/** Give cover car detail, full screen on the phone (#6d; the desktop opens a car under its row, #615). Give or decline moves on. */
import { carName } from "@/src/utils/carName";
import React, { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { rand } from "../format";
import { body, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { PoliceVin } from "../PoliceVin";
import { PhotoStage, photoAhead, type StageState } from "../PhotoStage";
import { C, useTokens } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Label } from "../ui";
import { serviceLabel } from "../vehicle/model";
import { useMarket } from "../vehicle/useMarket";
import { OFF_FEED, offFeedMine } from "@/src/utils/coverFeed";
import { CoverBox } from "./CoverBox";
import { ConditionService, facts, Identity, Listings, MileageIndicator, Recalls, Recon, Reports, TuValues } from "./DetailSections";
import { timeLeft, yearOf, type GiveCar } from "./filters";
import { useCarDetail } from "./useCarDetail";

export function Photos({ sub, height = 220 }: { sub: any; height?: number }) {
  const t = useTokens();
  const list = PHOTO_ORDER.map((p) => ({ uri: resolvePhoto(sub?.photos, p.key, p.fallback), label: p.label }));
  const [i, setI] = useState(0);
  const cur = list[i];
  const [ahead, setAhead] = useState(0);
  const [stage, setStage] = useState<StageState>("ready");
  const uris = list.map((p) => p.uri);
  const nav = (d: number) => { setAhead(d); setI((i + d + list.length) % list.length); };
  const round = [s.round, { borderColor: C.mist, backgroundColor: C.overPhoto }];
  return (
    <View style={[{ height }, s.main]}>
      <PhotoStage photos={uris} photo={cur.uri} {...photoAhead(uris, i, ahead, !!ahead)} label={cur.label} onState={setStage} />
      {stage === "loading" ? <Text style={[TYPE.textXs, s.loading, { color: t.text, backgroundColor: C.overPhoto }]}>{`Loading ${cur.label}…`}</Text> : null}
      {!cur.uri ? <Hatch /> : null}
      {!cur.uri ? <Label size={12} style={{ color: t.muted }}>{cur.label}</Label> : null}
      <Pressable onPress={() => nav(-1)} style={[...round, { left: 12 }]} accessibilityLabel="Previous photo"><NavIcon name="back" size={18} color={t.text} /></Pressable>
      <Pressable onPress={() => nav(1)} style={[...round, { right: 12 }]} accessibilityLabel="Next photo"><NavIcon name="chevron" size={18} color={t.text} /></Pressable>
      <View style={s.dots}>{list.map((p, k) => <View key={p.label} style={{ width: k === i ? 16 : 6, height: 6, borderRadius: 999, backgroundColor: k === i ? t.text : t.divider }} />)}</View>
    </View>
  );
}

export function CarDetailView({ cars, car, session, onPick, onClose, onProcessed }: {
  /** The queue Previous and Next step through. */
  cars: GiveCar[];
  /** The open car, pinned by identity: a reload that reorders or drops cars never moves it. */
  car: GiveCar | null;
  /** This opening of the detail (user, acting dealership and an open counter): see useCarDetail. */
  session: string;
  onPick: (c: GiveCar) => void; onClose: () => void;
  /** A cover was given or the car declined: the caller moves on and reloads the queue. */
  onProcessed: (id: string, message: string) => void;
}) {
  const t = useTokens();
  const now = useNow();
  const insets = useSafeAreaInsets();
  const d = useCarDetail(car?.id ?? null, session, true);
  const market = useMarket(d.sub, !!d.sub);
  const title = car ? carName(yearOf(car), car.make_name, car.model_name, car.derivative_name) : "";
  const closes = car ? timeLeft(car, now) : "";
  const declined = d.mine?.status === "declined"; // the owner declined this dealer's cover (#442)
  const cancelled = d.mine?.status === "cancelled";
  const label = declined || cancelled ? `Give another price · ${rand(d.val)}`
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
  const status = d.error ? (
    <View testID="detail-error" style={[s.status, { borderColor: t.danger }]}>
      <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>{`Couldn't open this car (${d.error}).`}</Text>
      <Btn label="Retry" onPress={d.retry} testID="detail-retry" />
    </View>
  ) : d.loading ? <Text testID="detail-loading" style={[body(400), { fontSize: 14, color: t.muted }]}>Loading the car…</Text>
    : !d.canPlace && sub ? ( // out of the live feed or concluded (#454): no cover is given or changed
      <View testID="detail-off-feed" style={[s.status, { borderColor: t.divider }]}>
        <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>
          {cancelled ? "Your cover was cancelled when the vehicle changed." : d.mine ? `${offFeedMine(declined)} Your cover: ${rand(d.mine.price_zar)}.` : OFF_FEED}
        </Text>
      </View>
    ) : declined || cancelled ? (
      <View testID="detail-declined" style={[s.status, { borderColor: t.divider }]}>
        <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>
          {cancelled ? "Your cover was cancelled. Check the updated condition before giving a new price." : `The dealer declined your cover of ${rand(d.mine.price_zar)}. You can give another price while the car is open for covers.`}
        </Text>
      </View>
    ) : null;
  const body1 = sub ? (
    <>
      <Identity sub={sub} columns={2} />
      <PoliceVin vin={sub.vin} />
      <MileageIndicator sub={sub} />
      <ConditionService sub={sub} />
      <Recalls sub={sub} />
      <Recon sub={sub} />
      <Reports reports={d.reports} />
    </>
  ) : null;
  return (
    <Modal visible={!!car} transparent animationType="slide" onRequestClose={close}>
      <Pressable style={s.scrim} onPress={close} />
      <View style={[s.sheet, { backgroundColor: t.bg, borderTopColor: t.divider }]}>
        <View style={[s.top, { borderBottomColor: t.divider, paddingVertical: 10, paddingHorizontal: 12 }]}>
          <Pressable onPress={close} disabled={locked} accessibilityLabel="Close" style={s.icon44}><NavIcon name="down" size={20} color={t.text} /></Pressable>
          <Text style={[TYPE.textSm, { flex: 1, textAlign: "center", color: C.sand }]}>{pos}</Text>
          <Pressable onPress={() => step(-1)} disabled={!canStep(-1)} accessibilityLabel="Previous car" testID="detail-prev"
            style={[s.icon44, s.outline, { borderColor: t.divider, opacity: canStep(-1) ? 1 : 0.45 }]}><NavIcon name="back" size={18} color={t.text} /></Pressable>
          <Pressable onPress={() => step(1)} disabled={!canStep(1)} accessibilityLabel="Next car" testID="detail-next"
            style={[s.icon44, s.outline, { borderColor: t.divider, opacity: canStep(1) ? 1 : 0.45 }]}><NavIcon name="chevron" size={18} color={t.text} /></Pressable>
        </View>
        <ScrollView contentContainerStyle={{ paddingBottom: 16, gap: 14 }}>
          {sub ? <Photos sub={sub} /> : null}
          {status ? <View style={{ paddingHorizontal: 16 }}>{status}</View> : null}
          <View style={{ paddingHorizontal: 16, gap: 14 }}>
            <View>
              <Text style={[TYPE.textSm, { color: C.sand }]}>{[car?.reference, closes].filter(Boolean).join(" · ")}</Text>
              <Text accessibilityRole="header" style={[TYPE.displayMd, { marginTop: 4, color: C.white }]}>{title}</Text>
              <Text style={[TYPE.textMd, { marginTop: 4, color: C.sand }]}>{[car?.dealership_province, serviceLabel(car)].filter(Boolean).join(" · ")}</Text>
            </View>
            {sub ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {facts(sub, closes).map(([k, v]) => (
                  <View key={k} style={[s.fact, { borderColor: t.divider }]}>
                    <Label>{k}</Label>
                    <Text style={[TYPE.displaySm, { color: C.white }]}>{v}</Text>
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
    </Modal>
  );
}

const s = StyleSheet.create({
  scrim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.62)" },
  sheet: { position: "absolute", left: 0, right: 0, top: 34, bottom: 0, borderTopLeftRadius: 16, borderTopRightRadius: 16, borderTopWidth: 1, overflow: "hidden" },
  top: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10, paddingHorizontal: 14, borderBottomWidth: 1 },
  icon44: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  outline: { borderWidth: 1 },
  main: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
  round: { position: "absolute", top: "50%", marginTop: -20, width: 40, height: 40, borderRadius: 20, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  loading: { position: "absolute", bottom: 24, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999, overflow: "hidden" },
  dots: { position: "absolute", bottom: 10, left: 0, right: 0, flexDirection: "row", justifyContent: "center", gap: 5 },
  status: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1.5, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 16 },
  fact: { width: "48.5%", padding: 12, borderWidth: 1, borderRadius: 12 },
});
