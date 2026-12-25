import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import CarFront from "lucide-react-native/icons/car-front";

import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { OFF_FEED } from "@/src/utils/coverFeed";
import { body, TYPE } from "../fonts";
import { rand, signed } from "../format";
import { NavIcon } from "../NavIcon";
import { Sheet } from "../Sheet";
import { useSideColors } from "../side";
import { C, radius } from "../tokens";
import { Btn, Callout, Plate } from "../ui";
import type { GiveCar } from "./filters";

export function CoverConfirmation({ shown, available, canGive, busy, title, car, amount, previous, onClose, onConfirm }: {
  shown: boolean; available: boolean; canGive: boolean; busy: boolean; previous?: number | null;
  title: string; car: GiveCar | null; amount: number | null; onClose: () => void; onConfirm: () => void;
}) {
  const values = carValues(car);
  const basis = values.trade ? "trade" : "retail";
  const benchmark = values[basis];
  const delta = amount != null && benchmark ? (amount / benchmark - 1) * 100 : null;
  const photo = car?.front_photo ?? car?.thumbnail;
  const benchmarkLabel = valueLabel(basis, values.estimate);
  const comparison = delta == null ? null : Math.abs(delta) < 0.05 ? `Matches the ${benchmarkLabel.toLowerCase()}`
    : `${Math.abs(delta).toFixed(1)}% ${delta < 0 ? "below" : "above"} ${benchmarkLabel.toLowerCase()}`;
  const side = useSideColors();
  const renewal = previous != null && amount === previous;
  const revision = previous != null && !renewal;
  return (
    <Sheet open={shown} onClose={onClose} title={revision ? "Review revised cover" : renewal ? "Review cover renewal" : "Review your cover"} width={575} testID="cover-confirmation" accent={side.accent} icon="giveCover"
      actions={<>
        <Btn kind="graphite" label="Cancel" onPress={onClose} style={s.action} />
        <Btn kind="primary" label={busy ? "Saving cover…" : revision ? "Confirm revised cover" : renewal ? "Confirm renewal" : "Confirm cover"} onPress={onConfirm} disabled={!canGive}
          style={[s.action, s.confirm]} testID="confirm-cover" />
      </>}>
      {available ? (
        <View style={s.body}>
          <View style={s.vehicle}>
            <View style={s.photo} aria-hidden>
              {photo ? <Image source={{ uri: photo }} resizeMode="cover" style={StyleSheet.absoluteFill} /> : <CarFront size={24} color={C.sand} />}
            </View>
            <View style={s.car}>
              <Text style={s.name}>{title}</Text>
              <View style={s.identity}>
                {car?.reference ? <Text style={s.caption}>{car.reference}</Text> : null}
                {car?.license_number ? <Plate small text={car.license_number} /> : null}
              </View>
            </View>
          </View>
          <View style={[s.summary, { backgroundColor: `${side.accent}1F` }]}>
            <View style={s.offer}>
              <Text style={[s.offerLabel, { color: side.accent }]}>{revision ? "Revised cover" : renewal ? "Renewed cover" : "Your cover"}</Text>
              <Text style={s.amount} testID="confirm-cover-amount">{rand(amount).replace(/ /g, "\u00a0")}</Text>
              {amount != null && previous != null ? <Text style={s.caption} testID="confirm-cover-change">
                {`Your previous cover ${rand(previous)} · ${renewal ? "Same amount" : signed(amount - previous)}`}
              </Text> : null}
            </View>
            {benchmark != null ? (
              <View style={s.benchmark}>
                <Text style={s.caption}>{benchmarkLabel}</Text>
                <Text style={s.referenceAmount}>{rand(benchmark).replace(/ /g, "\u00a0")}</Text>
                {comparison ? <Text style={s.comparison} testID="confirm-cover-comparison">{comparison}</Text> : null}
              </View>
            ) : null}
          </View>
          <View style={s.note}>
            <NavIcon name="info" size={17} color={C.sand} />
            <Text style={s.noteText}>Only the submitting dealer can see your cover, name and phone number. Your cover stays open until they record the outcome.</Text>
          </View>
        </View>
      ) : <Callout tone="dim" lead="No longer open for covers" testID="confirm-off-feed">{OFF_FEED}</Callout>}
    </Sheet>
  );
}

const s = StyleSheet.create({
  body: { gap: 14 },
  vehicle: { flexDirection: "row", alignItems: "center", gap: 12 },
  photo: { width: 74, height: 48, borderRadius: radius.nav, overflow: "hidden", backgroundColor: C.slate,
    alignItems: "center", justifyContent: "center" },
  car: { flex: 1, minWidth: 0, gap: 4 },
  name: { ...body(700), fontSize: 16, lineHeight: 21, color: C.white },
  identity: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 8 },
  caption: { ...TYPE.textSm, color: C.sand },
  summary: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 18, rowGap: 12, padding: 14,
    borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav },
  offer: { flexGrow: 1, minWidth: 150, gap: 4 },
  offerLabel: { ...body(700), fontSize: 14, lineHeight: 19 },
  amount: { ...body(700), color: C.white, fontSize: 32, lineHeight: 39, fontVariant: ["tabular-nums"] },
  benchmark: { flexShrink: 1, gap: 3 },
  referenceAmount: { ...body(700), fontSize: 18, lineHeight: 24, color: C.white },
  comparison: { ...TYPE.textXs, color: C.paper },
  note: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  noteText: { ...TYPE.textSm, flex: 1, color: C.sand },
  action: { borderRadius: radius.nav, minWidth: 112 },
  confirm: { minWidth: 150 },
});
