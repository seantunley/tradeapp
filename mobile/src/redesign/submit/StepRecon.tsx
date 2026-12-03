/** Step 4 Recon & submit (#5a-4): recon lines (category, area, amount, photos) and the estimate. No fee (#209). */
import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { MAX_RECON_PHOTOS, RECON_CATEGORIES } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body, heading } from "../fonts";
import { rand } from "../format";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { Btn, Field } from "../ui";
import { Box, Select } from "./controls";
import { digits, grouped } from "./model";
import { UnseenNote } from "./StepService";

export function StepRecon({ vm, narrow }: { vm: SubmitVehicleVM; narrow: boolean }) {
  const t = useTokens();
  if (vm.unseen) return <UnseenNote what="a recon estimate" />;
  const iconBtn = (name: "camera" | "x", onPress: () => void, label: string, testID: string, disabled?: boolean) => (
    <Pressable onPress={disabled ? undefined : onPress} accessibilityRole="button" accessibilityLabel={label} testID={testID}
      style={({ hovered }: any) => [s.icon, { opacity: disabled ? 0.4 : 1, backgroundColor: hovered ? t.selected : "transparent" }]}>
      <NavIcon name={name} size={name === "x" ? 12 : 16} color={t.text} />
    </Pressable>
  );
  return (
    <Box label="Reconditioning costs">
      <View style={{ gap: 8 }}>
        {vm.reconItems.map((r, i) => {
          const category = (
            <View style={narrow ? null : { width: 200 }}>
              <Select title="Recon category" value={r.category} options={[...RECON_CATEGORIES]} placeholder="Category"
                onChange={(c) => vm.updateReconItem(i, { category: c })} testID={`recon-cat-${i}`} />
            </View>
          );
          const area = (
            <Field value={r.area ?? ""} onChangeText={(v) => vm.updateReconItem(i, { area: v })} placeholder="Area, e.g. rear bumper"
              maxLength={60} style={[{ borderRadius: 8 }, narrow ? null : { flex: 1, minWidth: 0 }]} testID={`recon-area-${i}`} />
          );
          const amount = (
            <Field value={digits(r.amount) ? `R ${grouped(r.amount)}` : ""} onChangeText={(v) => vm.updateReconItem(i, { amount: digits(v) })}
              placeholder="R 0" keyboardType="number-pad" style={[body(600), { borderRadius: 8 }, narrow ? { flex: 1 } : { width: 160 }]} testID={`recon-amount-${i}`} />
          );
          const full = (r.photos?.length ?? 0) >= MAX_RECON_PHOTOS;
          const tools = (
            <>
              {iconBtn("camera", () => vm.addReconPhoto(i), "Add a photo", `recon-photo-${i}`, full)}
              {iconBtn("x", () => vm.removeReconItem(i), "Remove line", `recon-remove-${i}`)}
            </>
          );
          return (
            <View key={i} style={{ gap: 6 }}>
              {narrow ? (
                <>
                  {category}{area}
                  <View style={s.row}>{amount}{tools}</View>
                </>
              ) : (
                <View style={s.row}>{category}{area}{amount}{tools}</View>
              )}
              {r.photos?.length ? (
                <View style={[s.row, { flexWrap: "wrap" }]}>
                  {r.photos.map((p, pi) => (
                    <View key={pi} style={[s.thumb, { borderColor: t.divider }]}>
                      <Image source={{ uri: p }} style={StyleSheet.absoluteFill} />
                      <Pressable onPress={() => vm.removeReconPhoto(i, pi)} accessibilityLabel="Remove photo" testID={`recon-photo-remove-${i}-${pi}`}
                        style={[s.thumbX, { backgroundColor: t.bg }]}>
                        <NavIcon name="x" size={10} color={t.text} />
                      </Pressable>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
      <View style={s.foot}>
        <Btn label="+ Add recon line" onPress={vm.addReconItem} testID="recon-add" />
        <Text style={[body(400), { fontSize: 13, color: t.muted }]}>
          {"Recon estimate  "}
          <Text style={[heading(600), { fontSize: 22, color: t.text }]}>{rand(vm.reconTotal)}</Text>
        </Text>
      </View>
    </Box>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  icon: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  foot: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 10, gap: 12 },
  thumb: { width: 56, height: 42, borderRadius: 6, borderWidth: 1, overflow: "hidden" },
  thumbX: { position: "absolute", top: 2, right: 2, width: 16, height: 16, borderRadius: 8, alignItems: "center", justifyContent: "center" },
});
