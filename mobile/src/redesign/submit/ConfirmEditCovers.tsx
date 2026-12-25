/** Editing a car that has active covers (#1117): the same confirmation as a condition change (#873). Nothing is saved until
 *  the dealer agrees; Go back keeps the covers and the form as it is. */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { TYPE } from "../fonts";
import { Sheet } from "../Sheet";
import { C } from "../tokens";
import { Btn } from "../ui";

export function ConfirmEditCovers({ count, busy, onCancel, onConfirm }: {
  count: number | null; busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  if (!count) return null;
  const covers = count === 1 ? "1 active cover" : `all ${count} active covers`;
  const save = `Save and cancel ${count === 1 ? "1 cover" : `${count} covers`}`;
  return <Sheet open title="Vehicle details changed" icon="info" accent={C.amber} width={490}
    onClose={() => { if (!busy) onCancel(); }} testID="confirm-edit-covers" actions={<>
      <Btn kind="graphite" label="Go back" disabled={busy} onPress={onCancel} testID="edit-keep-covers" />
      <Btn kind="primary" label={busy ? "Saving…" : save} disabled={busy} onPress={onConfirm}
        testID="edit-cancel-covers" />
    </>}>
    <View style={{ gap: 12 }}>
      <Text style={s.item}>Changing this will cancel {covers} on this vehicle. The covering dealers will be told to check the vehicle again.</Text>
      <Text style={s.note}>The vehicle is saved as a new version and is open for covers again for its days. Each cancellation will appear in the deal log.</Text>
    </View>
  </Sheet>;
}

const s = StyleSheet.create({
  item: { ...TYPE.textSm, fontWeight: "700", color: C.white },
  note: { ...TYPE.textSm, color: C.sand },
});
