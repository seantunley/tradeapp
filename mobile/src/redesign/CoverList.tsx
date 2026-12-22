/** Shared vehicle identity, deadlines and actions for dealer lists. Each screen owns its data and navigation. */
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Wrench from "lucide-react-native/icons/wrench";
import { MeasuredImage } from "@/src/components/MeasuredImage";
import type { Target } from "@/src/utils/clientPerformance";
import { carNameParts, modelName } from "@/src/utils/carName";
import { parseTime, sastDay, sastParts } from "@/src/utils/sast";
import { body, tabular } from "./fonts";
import { dayMonthTime, dayMonthYear, km } from "./format";
import { Hatch } from "./Hatch";
import { ListPhoto, type ListPicture } from "./ListPhoto";
import { NavIcon } from "./NavIcon";
import { C, radius, vehicleColors } from "./tokens";
import type { VehicleListIdentity } from "./VehicleListName";

type Vehicle = VehicleListIdentity & { mileage?: number | null; reference?: string | null };

type VehicleProps = {
  car: Vehicle; photo?: ListPicture; plate?: string | null; target: Target; children?: React.ReactNode;
};

export function CoverVehicle({ car, photo, plate, target, compact, children }: VehicleProps & { compact: boolean }) {
  const year = car.year_registered ?? car.year ?? car.year_of_production;
  const { yearAndMake, modelAndDerivative } = carNameParts(year, car.make_name, car.model_name, car.derivative_name);
  const model = modelName(car.model_name, car.derivative_name, car.make_name);
  const split = model && (modelAndDerivative.toUpperCase() + " ").startsWith(model.toUpperCase() + " ");
  const title = [yearAndMake, split ? model : ""].filter(Boolean).join(" ");
  const detail = split ? modelAndDerivative.slice(model.length).trim() : modelAndDerivative;
  const reference = [car.mileage != null ? km(car.mileage) : null, title ? car.reference : null, plate?.trim()].filter(Boolean).join(" · ");
  return (
    <View style={[s.identity, compact && s.tight]}>
      <View style={[s.photo, compact && s.small]} testID="vehicle-row-photo">
        <ListPhoto photo={photo}>
          {uri => uri ? <MeasuredImage target={target} source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" aria-hidden /> : <Hatch />}
        </ListPhoto>
      </View>
      <View style={s.name} testID="vehicle-list-name">
        <Text style={s.title} numberOfLines={2}>{title || car.reference || "Vehicle"}</Text>
        {detail ? <Text style={[s.detail, compact && s.smallDetail]} numberOfLines={2}>{detail}</Text> : null}
        {reference ? <Text style={s.secondary}>{reference}</Text> : null}
        {children}
      </View>
    </View>
  );
}

/** Keep the year for earlier submissions, especially in History's all-time view. */
export function submittedTime(value?: string | null) {
  const date = parseTime(value);
  if (!date) return "—";
  return sastParts(date).year === sastParts(new Date()).year ? dayMonthTime(value).replace(" · ", " ") : dayMonthYear(value);
}

export function localClock(value: unknown) {
  const date = parseTime(value);
  if (!date) return "";
  const { hours, minutes } = sastParts(date);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")} SAST`;
}

/** "09:48 SAST" today, "9 Dec · 09:48 SAST" on any other day: a car stays listed for days. */
export const activityTime = (value: string, now: number) =>
  sastDay(value) === sastDay(now) ? localClock(value) : `${dayMonthTime(value)} SAST`;

export function CoverDeadline({ until, now, ended, clock, showFeedLabel }: {
  until?: string | number | null; now: number; ended?: boolean; clock?: boolean; showFeedLabel?: boolean;
}) {
  const end = parseTime(until);
  if (!end || ended || end.getTime() <= now) return <Text style={s.secondary}>{ended || end ? "Covers closed" : "—"}</Text>;
  const minutes = Math.ceil((end.getTime() - now) / 60000);
  const hours = Math.floor(minutes / 60);
  const text = hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours ? `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ""}` : `${minutes}m`;
  const urgent = end.getTime() - now < 3_600_000;
  const color = urgent ? vehicleColors.feedUrgent : vehicleColors.feed;
  return (
    <View style={s.stack} accessible={showFeedLabel} accessibilityLabel={showFeedLabel ? `Open for covers, ${text} left` : undefined}>
      {showFeedLabel ? <Text style={s.secondary}>Open for covers</Text> : null}
      <View style={s.countdown}>
        <NavIcon name="clock" color={color} size={14} />
        <Text style={[s.strong, urgent && body(700), { color }]}>{text} left</Text>
      </View>
      {clock ? <Text style={s.secondary}>{localClock(end)}</Text> : null}
    </View>
  );
}

type Status = { label: string; tone: "green" | "dim" | "line" | "amber" | "white" };

export function CoverStatus({ label, tone }: Status) {
  return (
    <View style={[s.badge, { backgroundColor: vehicleColors.badge[tone] }]}>
      <Text style={[s.badgeText, tone === "green" && { color: C.void }, tone === "amber" && { color: vehicleColors.badgeAmberText }]}>{label}</Text>
    </View>
  );
}

/** The entire row is the action, including this visual label. */
export function OpenLabel({ expanded, label, testID }: { expanded?: boolean; label?: string; testID?: string }) {
  return (
    <View style={s.open} testID={testID}>
      {!label ? <Wrench color={C.white} size={15} aria-hidden /> : null}
      <Text style={s.strong}>{label ?? (expanded ? "Close" : "Open")}</Text>
    </View>
  );
}

/** Edit beside Open on a dealer's own car (#1117): the same look as Open, but its own button inside the row. */
export function EditAction({ onPress, label, testID }: { onPress: () => void; label: string; testID?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} testID={testID}
      style={({ hovered }: any) => [s.open, hovered && { borderColor: C.sand }]}>
      <NavIcon name="edit" size={15} color={C.white} />
      <Text style={s.strong}>Edit</Text>
    </Pressable>
  );
}

export function VehicleListCard({ status, feed, amount, footer, action, onPress, testID, ...vehicle }: VehicleProps & {
  status: Status; feed?: React.ReactNode; amount?: { label: string; value: string }; footer?: string; action?: string; onPress: () => void; testID: string;
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="link" testID={testID} style={({ pressed }) => [s.card, pressed && { opacity: 0.85 }]}>
      <CoverVehicle {...vehicle} compact />
      <View style={[s.between, s.metrics]}>
        <CoverStatus {...status} />
        {feed}
        {amount ? (
          <View style={s.figure} accessible accessibilityLabel={`${amount.label} ${amount.value}`}>
            <Text style={s.secondary}>{amount.label}</Text>
            <Text style={s.amount}>{amount.value}</Text>
          </View>
        ) : null}
      </View>
      <View style={s.between}>
        <Text style={[s.secondary, { flex: 1 }]}>{footer}</Text>
        <OpenLabel label={action} />
      </View>
    </Pressable>
  );
}

export const coverList = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 16, gap: 16 },
  stack: { gap: 4 },
  countdown: { flexDirection: "row", alignItems: "center", gap: 5 },
  strong: { ...body(600), fontSize: 13, lineHeight: 18, color: C.white },
  secondary: { ...body(400), fontSize: 12, lineHeight: 17, color: C.paper },
  figure: { alignItems: "flex-end", gap: 2 },
  amount: { ...body(700), ...tabular, fontSize: 15, lineHeight: 21, color: C.white, textAlign: "right" },
  identity: { flexDirection: "row", gap: 12, alignItems: "center", alignSelf: "stretch" },
  tight: { gap: 9 },
  smallDetail: { fontSize: 12, lineHeight: 17 },
  name: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...body(700), fontSize: 14, lineHeight: 19, color: C.white, textTransform: "uppercase" },
  detail: { ...body(400), fontSize: 13, lineHeight: 18, color: C.white },
  photo: { width: 126, height: 73, borderRadius: 6, overflow: "hidden", backgroundColor: C.slate },
  small: { width: 96, height: 64 },
  badge: { maxWidth: "100%", paddingVertical: 5, paddingHorizontal: 8, borderRadius: 5 },
  badgeText: { ...body(700), fontSize: 12, lineHeight: 17, color: C.white, textAlign: "center" },
  open: { alignSelf: "stretch", flexDirection: "row", gap: 7, minHeight: 36, paddingHorizontal: 9, alignItems: "center", justifyContent: "center",
    borderRadius: radius.nav, backgroundColor: vehicleColors.button, borderWidth: 1, borderColor: vehicleColors.buttonBorder,
    ...(Platform.OS === "web" && { backgroundImage: vehicleColors.buttonGradient, boxShadow: vehicleColors.buttonShadow }) },
  cards: { gap: 10 },
  card: { padding: 11, gap: 10, borderRadius: 9, borderWidth: 1, borderColor: vehicleColors.cardBorder, backgroundColor: vehicleColors.surface,
    ...(Platform.OS === "web" && { backgroundImage: vehicleColors.cardGradient }) },
  between: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "space-between", gap: 6 },
  metrics: { borderTopWidth: 1, borderTopColor: vehicleColors.divider, paddingTop: 10 },
});
const s = coverList;
