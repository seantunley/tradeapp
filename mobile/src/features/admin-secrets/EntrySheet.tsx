/**
 * The side panel for one entry of the secrets register (#1163), or for adding an outside account the code does not
 * know about. It shows what the secret is for, where its value lives and how to change it, and lets an admin record
 * who owns it, when its value last changed and where the backup copy is kept.
 *
 * There is no field for the value itself, and the server refuses text that looks like one.
 *
 * A draft belongs to the register as it was when the panel opened: every save carries that revision. If another admin
 * saved first (409), the panel stops saving and the admin reopens the entry, so a retry can never send this panel's
 * older fields over their change. An added account and its details are one request: saved together or not at all.
 */
import React, { useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View, useWindowDimensions, type TextInputProps } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { Badge, Button, useAdminUi } from "@/src/features/admin-shell/ui";
import { MONO, Note } from "@/src/features/admin-notifications/parts";
import { day, errorText, realDay, recordedDay, send, today, type Entry, type RegisterView } from "./api";

type Props = {
  /** The entry to show, or "new" to add one. */
  entry: Entry | "new";
  view: RegisterView;
  onClose: () => void;
  onSaved: (next: RegisterView, message: string) => void;
  /** A save was refused as made from an old copy (409): read the register again. True if the read worked. */
  onStale: () => Promise<boolean>;
};

function Input({ label, hint, mono, testID, ...input }: TextInputProps & { label: string; hint?: string; mono?: boolean }) {
  const { c } = useAdminUi();
  return (
    <View style={{ gap: 5, marginBottom: 12 }}>
      <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "500" }}>{label}</Text>
      <TextInput testID={testID} accessibilityLabel={label} placeholderTextColor={c.textDisabled} autoCorrect={false} {...input}
        style={{ borderWidth: 1, borderColor: c.border, backgroundColor: c.bg, borderRadius: 8, paddingHorizontal: 10,
          paddingVertical: 8, minHeight: input.multiline ? 84 : 36, color: c.text, fontSize: mono ? 12.5 : 14,
          fontFamily: mono ? MONO : undefined, textAlignVertical: input.multiline ? "top" : undefined }} />
      {hint ? <Text style={{ color: c.textSecondary, fontSize: 12, lineHeight: 17 }}>{hint}</Text> : null}
    </View>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const { c } = useAdminUi();
  return (
    <View style={{ marginBottom: 16, gap: 6 }}>
      <Text accessibilityRole="header" style={{ color: c.textDisabled, fontSize: 12, fontWeight: "600" }}>{title}</Text>
      {children}
    </View>
  );
}

export function EntrySheet({ entry, view, onClose, onSaved, onStale }: Props) {
  const { c } = useAdminUi();
  const { width } = useWindowDimensions();
  const adding = entry === "new";
  const e = adding ? null : entry;
  const custom = adding || !!e?.custom;
  const [name, setName] = useState(e?.name || "");
  const [purpose, setPurpose] = useState(e?.purpose || "");
  const [where, setWhere] = useState(e?.where || "");
  const [owner, setOwner] = useState(e?.owner || "");
  const [changed, setChanged] = useState(e?.last_changed || "");
  const [keptIn, setKeptIn] = useState(e?.kept_in || "");
  const [notes, setNotes] = useState(e?.notes || "");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The register's revision when this draft was started. Never moved: a refreshed list must not make an old draft
  // look current.
  const pinned = useRef(view.revision);
  // Another admin saved first: this draft is out of date and can't be saved from this panel any more.
  const [conflict, setConflict] = useState(false);

  const text = (s: string) => s.trim();
  const customChanged = custom && (adding || text(name) !== e!.name || text(purpose) !== e!.purpose || text(where) !== (e!.where || ""));
  const detailsChanged = text(owner) !== (e?.owner || "") || (text(changed) || null) !== (e?.last_changed || null)
    || text(keptIn) !== (e?.kept_in || "") || text(notes) !== (e?.notes || "");

  const fail = async (err: unknown) => {
    if ((err as { status?: number })?.status === 409) {
      setConflict(true);
      setError("Another admin changed the register since you opened this entry. Reading it again…");
      const ok = await onStale();
      setBusy(false);
      setError(ok
        ? "Another admin changed the register since you opened this entry, so nothing was saved. Close this panel and open the entry again to see the current details, then make your change."
        : "Another admin changed the register since you opened this entry, so nothing was saved, and the current register could not be read. Close this panel and reload the register before changing anything.");
      return;
    }
    setBusy(false);
    setError(errorText(err));
  };

  const save = async () => {
    if (conflict) return;
    setError(null);
    if (custom && text(name).length < 2) return setError("Give the entry a name.");
    if (text(changed) && !realDay(text(changed))) return setError("Write the date as a real day, YYYY-MM-DD, for example 2026-12-15.");
    if (!customChanged && !detailsChanged) return setError("Nothing has changed.");
    setBusy(true);
    const details = { owner: text(owner), last_changed: text(changed) || null, kept_in: text(keptIn), notes: text(notes) };
    try {
      // One request each way: an added account goes with its details, so a refusal leaves nothing half saved.
      const next = custom
        ? await send(adding ? "/custom" : `/custom/${e!.id}`, adding ? "POST" : "PUT",
          { revision: pinned.current, name: text(name), purpose: text(purpose), where: text(where), ...details })
        : await send(`/entries/${e!.id}`, "PUT", { revision: pinned.current, ...details });
      onSaved(next, adding ? "Added to the register." : "Saved.");
    } catch (err) {
      await fail(err);
    }
  };

  const remove = async () => {
    if (!e || conflict) return;
    setError(null);
    setBusy(true);
    try {
      onSaved(await send(`/custom/${e.id}?revision=${pinned.current}`, "DELETE"), "Removed from the register.");
    } catch (err) {
      await fail(err);
    }
  };

  const narrow = width < 700;
  const title = adding ? "Add an account or secret" : e!.name;
  const dismiss = () => { if (!busy) onClose(); };
  return (
    <PopupModal visible transparent onRequestClose={dismiss}>
      <Pressable onPress={dismiss} accessibilityLabel="Close" style={{ flex: 1, backgroundColor: c.overlay,
        flexDirection: "row", justifyContent: "flex-end" }}>
        <Pressable onPress={(ev) => ev.stopPropagation?.()} testID="secrets-sheet" accessibilityViewIsModal accessibilityLabel={title}
          style={{ width: narrow ? "100%" : 520, height: "100%", backgroundColor: c.card, borderLeftWidth: 1, borderLeftColor: c.border }}>
          <ScrollView contentContainerStyle={{ paddingHorizontal: narrow ? 18 : 24, paddingVertical: 22 }} keyboardShouldPersistTaps="handled">
            <Text accessibilityRole="header" style={{ color: c.text, fontSize: 18, fontWeight: "700", marginBottom: 4 }}>{title}</Text>
            <Text style={{ color: c.textSecondary, fontSize: 14, lineHeight: 20, marginBottom: 14 }}>
              {adding ? "For an outside account or secret this deployment depends on that is not in the list yet." : e!.purpose}
            </Text>

            {e && !e.confirmed ? (
              <Note tone="warn" testID="secrets-sheet-unconfirmed" style={{ marginBottom: 14 }}>
                {`To confirm: ${e.unconfirmed} Record the answer in the notes.`}
              </Note>
            ) : null}

            {e && !custom ? (
              <>
                <Section title="Where the value lives">
                  {e.lives.map((p) => (
                    <Text key={p} style={{ color: c.text, fontSize: 14 }}>{view.places[p] || p}</Text>
                  ))}
                  {e.installed_in_cockpit != null ? (
                    <Text testID="secrets-sheet-installed" style={{ color: c.textSecondary, fontSize: 13 }}>
                      {e.installed_in_cockpit ? `Installed in the cockpit on ${day(e.installed_at)}.` : "None is installed in the cockpit now."}
                    </Text>
                  ) : null}
                </Section>
                {e.settings.length || e.elsewhere.length ? (
                  <Section title="Settings that carry it">
                    {e.settings.map((s) => (
                      <View key={s} style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                        <Text style={{ color: c.text, fontSize: 12.5, fontFamily: MONO }}>{s}</Text>
                        <Badge testID={`secrets-set-${s}`} tone={e.set_here[s] ? "ok" : "neutral"}
                          label={e.set_here[s] ? "Set on this server" : "Not set on this server"} />
                      </View>
                    ))}
                    {e.elsewhere.map((s) => (
                      <Text key={s} style={{ color: c.text, fontSize: 12.5, fontFamily: MONO }}>{s}</Text>
                    ))}
                  </Section>
                ) : null}
                {e.also.length ? (
                  <Section title="Goes with (not secret)">
                    <Text style={{ color: c.textSecondary, fontSize: 12.5, fontFamily: MONO, lineHeight: 19 }}>{e.also.join("  ")}</Text>
                  </Section>
                ) : null}
                <Section title="How to change it">
                  <Text testID="secrets-sheet-rotate" style={{ color: c.text, fontSize: 14, lineHeight: 21 }}>{e.rotate}</Text>
                </Section>
              </>
            ) : null}

            {custom ? (
              <>
                <Input testID="secrets-name" label="Name" value={name} onChangeText={setName} maxLength={80}
                  placeholder="For example: Business bank account" />
                <Input testID="secrets-purpose" label="What it is for" value={purpose} onChangeText={setPurpose} maxLength={300} multiline />
                <Input testID="secrets-where" label="Where it lives" value={where} onChangeText={setWhere} maxLength={160}
                  placeholder="For example: the bank's own site" />
              </>
            ) : null}

            <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: 16, marginTop: 2 }}>
              <Input testID="secrets-owner" label="Owner" value={owner} onChangeText={setOwner} maxLength={80}
                placeholder="Who can sign in and change it" />
              <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Input testID="secrets-changed" label="Value last changed" mono value={changed} onChangeText={setChanged}
                    maxLength={10} placeholder="YYYY-MM-DD" autoCapitalize="none"
                    hint={changed && recordedDay(changed) ? recordedDay(changed) : "Leave blank if you don't know."} />
                </View>
                <View style={{ marginBottom: 12 + 22 }}>
                  <Button testID="secrets-changed-today" label="Today" onPress={() => setChanged(today())} />
                </View>
              </View>
              <Input testID="secrets-kept-in" label="Where the backup copy is kept" value={keptIn} onChangeText={setKeptIn} maxLength={160}
                placeholder="For example: password manager, vault TradeAPP, entry Railway" />
              <Input testID="secrets-notes" label="Notes" value={notes} onChangeText={setNotes} maxLength={600} multiline
                placeholder="Who to contact, when it expires, what else changes with it" />
            </View>

            <Note tone="dashed" style={{ marginBottom: 14 }}>
              Never type the password, key or token itself here. Say where it is kept.
            </Note>
            {e?.updated_at ? (
              <Text style={{ color: c.textDisabled, fontSize: 12, marginBottom: 12 }}>
                {`Details last saved ${day(e.updated_at)}${e.updated_by ? ` by ${e.updated_by}` : ""}.`}
              </Text>
            ) : null}
            {error ? (
              <Text testID="secrets-sheet-error" accessibilityRole="alert" style={{ color: c.danger, fontSize: 13, marginBottom: 12 }}>{error}</Text>
            ) : null}
            {conflict ? (
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Button testID="secrets-sheet-close" variant="primary" label="Close" disabled={busy} onPress={onClose} />
              </View>
            ) : removing ? (
              <View style={{ gap: 10 }}>
                <Text style={{ color: c.text, fontSize: 14 }}>Remove this entry and its details from the register?</Text>
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                  <Button testID="secrets-sheet-remove-confirm" variant="danger" label="Remove entry" loading={busy} onPress={remove} />
                  <Button label="Keep it" disabled={busy} onPress={() => setRemoving(false)} />
                </View>
              </View>
            ) : (
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Button testID="secrets-sheet-save" variant="primary" label={adding ? "Add to the register" : "Save"} loading={busy} onPress={save} />
                <Button testID="secrets-sheet-cancel" label="Cancel" disabled={busy} onPress={dismiss} />
                {e?.custom ? (
                  <Button testID="secrets-sheet-remove" variant="danger" label="Remove entry" disabled={busy} onPress={() => setRemoving(true)} />
                ) : null}
              </View>
            )}
          </ScrollView>
        </Pressable>
      </Pressable>
    </PopupModal>
  );
}
