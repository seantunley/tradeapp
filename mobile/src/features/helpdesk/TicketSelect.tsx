import React, { useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Check from "lucide-react-native/icons/check";
import X from "lucide-react-native/icons/x";
import { PopupModal } from "@/src/components/PopupModal";
import { popupBackdrop, popupCard } from "@/src/theme/popup";

type Colors = { inputBg: string; text: string; borderLight: string; primary: string };

/** Keep the submitted key independent of the visible label and changing queue counts. */
export function TicketSelect<T extends string>({ title, value, options, label, onChange, disabled, colors: c, fontFamily }: {
  title: string; value: T; options: T[]; label: (key: T) => string; onChange: (key: T) => void;
  disabled?: boolean; colors: Colors; fontFamily?: string;
}) {
  const [open, setOpen] = useState(false);
  const choose = (key: T) => {
    setOpen(false);
    if (!disabled && key !== value) onChange(key);
  };
  const field = { backgroundColor: c.inputBg, borderRadius: 10, opacity: disabled ? 0.6 : 1 };
  const text = { color: c.text, fontSize: 16, fontFamily };
  const chevron = <ChevronDown size={18} color={c.primary} />;
  if (Platform.OS === "web") {
    return <View style={{ justifyContent: "center" }}>
      {React.createElement("select", {
        "aria-label": title, value, disabled,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
          const key = options.find(k => k === event.target.value);
          if (key !== undefined) choose(key);
        },
        style: { ...field, ...text, appearance: "none", WebkitAppearance: "none", width: "100%", minWidth: 0,
          height: 46, padding: "0 40px 0 13px", border: "1px solid " + c.borderLight, outlineColor: c.primary,
          cursor: disabled ? "default" : "pointer" },
      }, options.map(k => <option key={k} value={k} style={{ backgroundColor: c.inputBg, color: c.text }}>{label(k)}</option>))}
      <View pointerEvents="none" style={{ position: "absolute", right: 13 }}>{chevron}</View>
    </View>;
  }
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityValue={{ text: label(value) }}
      accessibilityState={{ disabled, expanded: open }} disabled={disabled} onPress={() => setOpen(true)}
      style={[s.row, field, { borderWidth: 1, borderColor: c.borderLight }]}>
      <Text style={[text, { flex: 1 }]}>{label(value)}</Text>{chevron}
    </Pressable>
    {open && !disabled && <PopupModal visible transparent onRequestClose={() => setOpen(false)}>
      <View style={popupBackdrop}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
        <View style={popupCard({ card: c.inputBg, popupBorder: c.borderLight })}>
          <View style={s.row}>
            <Text accessibilityRole="header" style={[text, { fontWeight: "700", flex: 1 }]}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Cancel" hitSlop={12} onPress={() => setOpen(false)}>
              <X size={20} color={c.text} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled">
            {options.map(k => <Pressable key={k} accessibilityRole="radio" accessibilityLabel={label(k)}
              accessibilityState={{ checked: k === value }} onPress={() => choose(k)}
              style={[s.row, { borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.borderLight }]}>
              <Text style={[text, { flex: 1 }]}>{label(k)}</Text>
              {k === value && <Check color={c.primary} size={18} />}
            </Pressable>)}
          </ScrollView>
        </View>
      </View>
    </PopupModal>}
  </>;
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12, minHeight: 48 },
});
