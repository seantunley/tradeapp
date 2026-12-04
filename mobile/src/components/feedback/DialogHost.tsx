import { Ionicons } from "@expo/vector-icons";
import { Fragment, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";

import { PopupModal } from "@/src/components/PopupModal";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { popupBackdrop, popupCard } from "@/src/theme/popup";
import { useThemeColors } from "@/src/theme/ThemeContext";

import { cancelDialog, closeDialog, holdDialog, setDialogScope, subscribeDialog, type DialogEntry } from "./dialog";

/** The dialogs from `dialog` (./dialog.ts), one at a time, in the theme's pop-up. Mounted once in app/_layout.tsx,
 * inside AuthProvider: a change of user or acting dealership (sign-out, a revoked session, a switch) closes them all.
 * On the web the modal traps focus and Escape cancels; Android's back button cancels. */
export function DialogHost() {
  const [entry, setEntry] = useState<DialogEntry | null>(null);
  useEffect(() => subscribeDialog(setEntry), []);
  const { user } = useAuth();
  const acting = useActingDealership();
  const scope = user ? `${user.id}|${acting ?? ""}` : "";
  useLayoutEffect(() => setDialogScope(scope), [scope]);
  const colors = useThemeColors();
  return (
    <PopupModal visible={!!entry} transparent onRequestClose={() => entry && cancelDialog(entry.id)}>
      {entry ? (
        <View style={popupBackdrop}>
          <View role="alertdialog" aria-label={entry.title} accessibilityViewIsModal testID="dialog"
                style={popupCard(colors)}>
            {/* Keyed per dialog: the next one (another dealer's reset) never reuses this one's state. */}
            {entry.kind === "custom"
              ? <Fragment key={entry.id}>{entry.render((v) => closeDialog(entry.id, v), (on) => holdDialog(entry.id, on))}</Fragment>
              : <Standard key={entry.id} entry={entry} />}
          </View>
        </View>
      ) : null}
    </PopupModal>
  );
}

function Standard({ entry }: { entry: Exclude<DialogEntry, { kind: "custom" }> }) {
  const [value, setValue] = useState(entry.kind === "prompt" ? entry.defaultValue ?? "" : "");
  const close = (v: unknown) => closeDialog(entry.id, v);
  if (entry.kind === "prompt") {
    return (
      <DialogFrame title={entry.title} message={entry.message} actions={<>
        <DialogButton label={entry.cancelLabel ?? "Cancel"} kind="cancel" onPress={() => close(null)} testID="dialog-cancel" />
        <DialogButton label={entry.confirmLabel ?? "OK"} kind="primary" onPress={() => close(value)} testID="dialog-ok" />
      </>}>
        <DialogField label={entry.title} value={value} onChangeText={setValue} secure={entry.secure}
                     placeholder={entry.placeholder} autoFocus onSubmitEditing={() => close(value)} testID="dialog-input" />
      </DialogFrame>
    );
  }
  // The last plain button is the main choice (filled); cancel and destructive buttons keep their own look.
  const primary = entry.buttons.reduce((p, b, i) => (b.style === "cancel" || b.style === "destructive" ? p : i), -1);
  return (
    <DialogFrame title={entry.title} message={entry.message} actions={entry.buttons.map((b, i) => (
      <DialogButton key={i} label={b.label} onPress={() => close(i)} testID={`dialog-button-${i}`}
                    kind={b.style === "cancel" || b.style === "destructive" ? b.style : i === primary ? "primary" : "default"} />
    ))} />
  );
}

/** A dialog's layout: title, message, content, then the buttons on the right. Custom dialogs use it too. */
export function DialogFrame({ title, message, children, actions }:
  { title: string; message?: string; children?: ReactNode; actions: ReactNode }) {
  const c = useThemeColors();
  return (
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      <Text role="heading" style={[styles.title, { color: c.text }]}>{title}</Text>
      {message ? <Text style={[styles.message, { color: c.textSecondary }]}>{message}</Text> : null}
      {children}
      <View style={styles.actions}>{actions}</View>
    </ScrollView>
  );
}

type ButtonKind = "default" | "cancel" | "primary" | "destructive";

export function DialogButton({ label, onPress, kind = "default", disabled, testID }:
  { label: string; onPress: () => void; kind?: ButtonKind; disabled?: boolean; testID?: string }) {
  const c = useThemeColors();
  const filled = kind === "primary" || kind === "destructive";
  const bg = kind === "primary" ? c.primary : kind === "destructive" ? c.danger : "transparent";
  const fg = kind === "primary" ? c.onPrimary : kind === "destructive" ? c.onDanger : c.text;
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled: !!disabled }}
               testID={testID}
               style={({ pressed }) => [styles.button, { backgroundColor: bg, borderColor: filled ? bg : c.border },
                 (pressed || disabled) && { opacity: 0.6 }]}>
      <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

/** A labelled text field; `secure` masks it and adds a show/hide button. */
export function DialogField({ label, secure, ...input }: TextInputProps & { label: string; secure?: boolean }) {
  const c = useThemeColors();
  const [shown, setShown] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: c.textSecondary }]}>{label}</Text>
      <View style={[styles.inputRow, { backgroundColor: c.inputBg, borderColor: c.border }]}>
        <TextInput accessibilityLabel={label} placeholderTextColor={c.textDisabled} autoCapitalize="none" autoCorrect={false}
                   secureTextEntry={secure && !shown} {...input} style={[styles.input, { color: c.text }]} />
        {secure ? (
          <Pressable onPress={() => setShown((s) => !s)} accessibilityRole="button" hitSlop={8} style={styles.eye}
                     accessibilityLabel={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}>
            <Ionicons name={shown ? "eye-off-outline" : "eye-outline"} size={18} color={c.textSecondary} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 20, gap: 14 },
  title: { fontSize: 18, fontWeight: "700" },
  message: { fontSize: 14, lineHeight: 20 },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 10, marginTop: 4 },
  button: { minHeight: 40, paddingHorizontal: 16, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  buttonText: { fontSize: 14, fontWeight: "700" },
  field: { gap: 6 },
  label: { fontSize: 13, fontWeight: "600" },
  inputRow: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 10, paddingHorizontal: 12 },
  input: { flex: 1, minHeight: 42, fontSize: 15 },
  eye: { padding: 4 },
});
