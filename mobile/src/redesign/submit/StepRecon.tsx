/** Step 3 Recon: the guided inspection, the damaged parts with their costs, other recon lines (category, area, cost,
 * photos) and the estimate. No fee (#209). */
import React from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { panelCosts, MAX_RECON_PHOTOS, manualCategories } from "@/src/features/submit/options";
import { isTouchScreen } from "@/src/features/submit/hooks/usePhotosAndRecon";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { photoUri } from "@/src/utils/vehicle-detail";
import { heading, TYPE } from "../fonts";
import { rand } from "../format";
import { NavIcon } from "../NavIcon";
import { C, useDesk } from "../tokens";
import { Btn, Field, Label } from "../ui";
import { Select } from "./controls";
import { digits, grouped } from "./model";
import { UnseenNote } from "./StepService";
import { ReconSummary } from "./ReconSuggestions";
import { deferScreen } from "@/src/features/admin-shell/deferScreen";
import { PanelMap } from "./PanelMap";
import { DraftAudio } from "../vehicle/InspectionAudio";

// Keep the microphone, camera and conversation UI off the shared startup path.
const GuidedInspection = deferScreen<{ vm: SubmitVehicleVM }>(() =>
  import("./GuidedInspection").then(module => module.GuidedInspection));

/** `.round`: a 44 circle (36 on desktop) with a mist stroke. */
function Round({ name, onPress, label, testID, disabled, size }: { name: "camera" | "gallery" | "x"; onPress: () => void; label: string; testID: string; disabled?: boolean; size: number }) {
  return (
    <Pressable onPress={disabled ? undefined : onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} testID={testID}
      style={({ hovered }: any) => [s.round, { width: size, height: size, opacity: disabled ? 0.4 : 1, borderColor: hovered ? C.sand : C.mist }]}>
      <NavIcon name={name} size={size > 40 ? 22 : 16} color={C.white} />
    </Pressable>
  );
}

export function StepRecon({ vm }: { vm: SubmitVehicleVM }) {
  const desk = useDesk();
  const phoneWeb = Platform.OS === "web" && !desk && isTouchScreen();
  return (
    <View style={{ gap: 16 }}>
      {phoneWeb && !vm.unseen ? <GuidedInspection key={String(vm.formEpoch.current)} vm={vm} /> : null}
      <DraftAudio vm={vm} />
      {vm.unseen ? <UnseenNote what="a recon estimate" /> : (
        <>
          <PanelMap vm={vm} desk={desk} />
          <ReconCosts vm={vm} narrow={!desk} />
        </>
      )}
    </View>
  );
}

export function ReconCosts({ vm, narrow }: { vm: SubmitVehicleVM; narrow: boolean }) {
  const priced = panelCosts(vm.markedPanels);
  const round = narrow ? 44 : 36;
  const touch = isTouchScreen();
  return (
    <View>
      <Label>Reconditioning costs</Label>
      <ReconSummary review />
      <Text style={[TYPE.textSm, { color: C.sand }]}>Add valet and other detailing services under Detailing above.</Text>
      <View style={{ gap: 8, marginTop: 6 }}>
        {priced.length > 0 ? <View style={{ gap: 8, marginBottom: 6 }}>
          <Text style={[TYPE.textSm, { color: C.sand }]}>Already included from Damage and repairs above. Edit those costs there.</Text>
          {priced.map(item => <View key={item.panel} style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}
            testID={"recon-panel-" + item.panel}>
            <Text style={[TYPE.textMd, { color: C.paper, flex: 1 }]}>{item.name}</Text>
            <Text style={[TYPE.textMd, { color: C.white }]}>{rand(item.amount)}</Text>
          </View>)}
        </View> : null}
        {vm.reconItems.map((r, i) => {
          const category = (
            <View style={narrow ? { flex: 1, minWidth: 0 } : { width: 200 }}>
              <Select title="Category" value={r.category} options={manualCategories(r.category)}
                onChange={(c) => vm.updateReconItem(i, { category: c })} testID={`recon-cat-${i}`} />
            </View>
          );
          const area = (
            <View style={{ flex: 1, minWidth: 0 }}>
              <Field value={r.area ?? ""} onChangeText={(v) => vm.updateReconItem(i, { area: v })} placeholder="Area, e.g. front tyres"
                accessibilityLabel="What needs doing" maxLength={60} testID={`recon-area-${i}`} />
            </View>
          );
          const amount = (
            <View style={narrow ? { flex: 1, minWidth: 0 } : { width: 180 }}>
              <Field prefix="R" value={grouped(r.amount)} onChangeText={(v) => vm.updateReconItem(i, { amount: digits(v) })}
                placeholder="0" accessibilityLabel="Cost" keyboardType="number-pad" testID={`recon-amount-${i}`} />
            </View>
          );
          const full = (r.photos?.length ?? 0) >= MAX_RECON_PHOTOS;
          const tools = (
            <>
              {/* The camera on a phone, the file picker on a computer; a phone also gets the gallery beside it (#619). */}
              {r.saved ? null : <Round name="camera" onPress={() => vm.addReconPhoto(i)} label={touch ? "Take a photo" : "Add a photo"} testID={`recon-photo-${i}`} disabled={full} size={round} />}
              {touch && !r.saved ? <Round name="gallery" onPress={() => vm.addReconPhoto(i, "gallery")} label="Choose a photo from your gallery" testID={`recon-gallery-${i}`} disabled={full} size={round} /> : null}
              <Round name="x" onPress={() => vm.removeReconItem(i)} label="Remove line" testID={`recon-remove-${i}`} size={round} />
            </>
          );
          return (
            <View key={i} style={{ gap: 8 }}>
              {narrow ? (
                <>
                  <View style={s.row}>{category}{area}</View>
                  <View style={s.row}>{amount}{tools}</View>
                </>
              ) : (
                <View style={s.row}>{category}{area}{amount}{tools}</View>
              )}
              {r.saved ? <>
                {r.saved.photos.length ? <View style={[s.row, { flexWrap: "wrap" }]}>
                  {r.saved.photos.map((p, pi) => <View key={pi} style={s.thumb}>
                    <Image source={{ uri: photoUri(p) }} style={StyleSheet.absoluteFill} accessibilityLabel="Saved photo" />
                  </View>)}
                </View> : null}
                <Text style={[TYPE.textSm, { color: C.sand }]}>{`Already saved${r.saved.label ? ` as “${r.saved.label}”` : ""}. Add photos on a new line.`}</Text>
              </> : null}
              {r.photos?.length ? (
                <View style={[s.row, { flexWrap: "wrap" }]}>
                  {r.photos.map((p, pi) => (
                    <View key={pi} style={s.thumb}>
                      <Image source={{ uri: p }} style={StyleSheet.absoluteFill} />
                      <Pressable onPress={() => vm.removeReconPhoto(i, pi)} accessibilityRole="button" accessibilityLabel="Remove photo"
                        testID={`recon-photo-remove-${i}-${pi}`} style={s.thumbX}>
                        <View style={s.removeIcon}><NavIcon name="x" size={14} color={C.white} /></View>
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
        <Btn small label={priced.length ? "+ Add other repair" : "+ Add recon line"} onPress={vm.addReconItem} testID="recon-add" style={{ minHeight: 44 }} />
        <Text style={[TYPE.textMd, { color: C.sand }]}>
          {"Recon estimate  "}
          <Text style={[heading(600), { fontSize: 24, lineHeight: 26, color: C.white }]}>{rand(vm.reconTotal)}</Text>
        </Text>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  round: { borderRadius: 999, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  foot: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", marginTop: 12, gap: 12 },
  thumb: { width: 72, height: 48, borderRadius: 8, borderWidth: 1, borderColor: C.mist, overflow: "hidden" },
  thumbX: { position: "absolute", top: 1, right: 1, width: 44, height: 44, alignItems: "flex-end" },
  removeIcon: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: C.overPhoto },
});
