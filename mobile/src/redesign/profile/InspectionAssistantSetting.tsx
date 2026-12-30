import React, { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { readAppConfig } from "@/src/utils/appConfig";
import { radioKeys } from "../submit/radioKeys";
import { languages, useInspectionMode, type AvaSettings } from "@/src/features/submit/inspectionModePreference";
import { InspectionModeOptions } from "../submit/InspectionModeOptions";
import { TYPE } from "../fonts";
import { C, HOME } from "../tokens";
import { phone as p } from "../Phone";

/** This is the phone-browser preference; keep unavailable/native/production profile layouts unchanged. */
export function InspectionAssistantSetting({ userId }: { userId: string }) {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    let current = true;
    void readAppConfig().then(config => { if (current) setEnabled(config.features?.guided_inspection === true); },
      () => { if (current) setEnabled(false); });
    return () => { current = false; };
  }, []);
  return enabled ? <Preference key={userId} userId={userId} /> : null;
}
function Preference({ userId }: { userId: string }) {
  const preference = useInspectionMode(userId);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  return <View style={[p.edge, { gap: 9, paddingBottom: 12 }]} testID="profile-inspection-assistant">
    <Text style={p.label}>Ava · Automotive Valuation Assistant</Text>
    <Text style={[TYPE.textXs, { color: C.sand }]}>Choose how Ava helps with inspections on your account.</Text>
    <InspectionModeOptions mode={preference.mode} onChange={preference.select} disabled={!preference.ready || editing}
      saving={preference.saving} saveError={!editing && preference.saveError} testID="profile-inspection-mode" />
    {preference.loadError && !editing ? <Pressable accessibilityRole="button" onPress={preference.reload}
      disabled={preference.refreshing || preference.saving} style={s.button}>
      <Text style={s.buttonText}>Retry loading greeting and voice settings</Text>
    </Pressable> : <>
      {editing ? <VoiceSettings preference={preference} close={ok => { setSaved(ok); setEditing(false); }} /> :
        <Pressable style={s.button} accessibilityRole="button" testID="ava-settings" disabled={!preference.ready || preference.refreshing || preference.saving}
          onPress={() => { setSaved(false); setEditing(true); }}>
          <Text style={s.buttonText}>Greeting and voice settings</Text>
        </Pressable>}
      {saved && <Text accessibilityLiveRegion="polite" style={s.help}>Saved for your next inspection.</Text>}
    </>}
  </View>;
}

function VoiceSettings({ preference, close }: { preference: ReturnType<typeof useInspectionMode>; close: (saved: boolean) => void }) {
  const { address, nickname, language, pace, detail, saving } = preference;
  const [draft, setDraft] = useState<AvaSettings>({ address, nickname, language, pace, detail });
  const [error, setError] = useState("");
  const choices = <K extends Exclude<keyof AvaSettings, "nickname">>(
    key: K, title: string, options: readonly AvaSettings[K][], labels: Partial<Record<AvaSettings[K], string>>,
  ) => <View style={{ gap: 6 }}>
    <Text style={p.label}>{title}</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel={title} style={s.wrap}>
      {options.map(value => {
        const checked = draft[key] === value;
        return <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked, disabled: saving }}
          aria-checked={checked} {...radioKeys(checked)} testID={"ava-" + key + "-" + value} disabled={saving}
          onPress={() => { setDraft({ ...draft, [key]: value }); setError(""); }} style={[s.chip, checked && s.selected]}>
          <Text style={[s.help, checked && s.activeText]}>{labels[value] ?? value}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
  const save = async () => {
    const name = draft.nickname.trim();
    if (draft.address === "nickname" && !/^[\p{L}]+(?:['’\-][\p{L}]+)*$/u.test(name)) {
      setError("Use one name with letters, apostrophes or hyphens.");
      return;
    }
    if (await preference.save({ ...draft, nickname: name })) close(true);
    else setError("Couldn’t save your settings. Check the name and try again.");
  };
  return <View style={{ gap: 14 }}>
    {choices("address", "How should Ava greet you?", ["first", "nickname", "none"],
      { first: "First name", nickname: "Nickname", none: "No name" })}
    {draft.address === "nickname" && <TextInput accessibilityLabel="Nickname" placeholder="Nickname" placeholderTextColor={C.sand}
      value={draft.nickname} maxLength={24} autoCorrect={false} editable={!saving}
      onChangeText={text => { setDraft({ ...draft, nickname: text }); setError(""); }} style={[s.chip, s.help, { fontSize: 16 }]} />}
    <Text style={s.help}>Your chosen name is shared with the voice service and may be heard in the vehicle recording.</Text>
    {choices("language", "Starting language", languages, { auto: "Automatic" })}
    <Text style={s.help}>You can switch languages as you speak.</Text>
    {choices("pace", "Speaking pace", ["slower", "normal", "faster"], { slower: "Slower", normal: "Normal", faster: "Faster" })}
    {choices("detail", "Confirmations", ["brief", "detailed"], { brief: "Brief", detailed: "Detailed" })}
    {!!error && <Text accessibilityRole="alert" style={[s.help, { color: C.amber }]}>{error}</Text>}
    <View style={s.wrap}>
      <Pressable accessibilityRole="button" style={[s.chip, s.selected]} disabled={saving} onPress={() => { void save(); }}>
        <Text style={s.activeText}>{saving ? "Saving…" : "Save settings"}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" style={s.button} disabled={saving} onPress={() => close(false)}>
        <Text style={s.buttonText}>Cancel</Text>
      </Pressable>
    </View>
  </View>;
}
const s = StyleSheet.create({
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  help: { ...TYPE.textXs, color: C.sand },
  chip: { minHeight: 44, justifyContent: "center", borderRadius: 12, borderWidth: 1, borderColor: C.mist, paddingHorizontal: 12 },
  selected: { backgroundColor: HOME.surfaces.mint[0], borderColor: HOME.surfaces.mint[0] },
  activeText: { ...TYPE.textXs, color: "#102720", fontWeight: "700" },
  button: { minHeight: 44, justifyContent: "center", paddingHorizontal: 6 },
  buttonText: { ...TYPE.textXs, color: C.paper, textDecorationLine: "underline" },
});
