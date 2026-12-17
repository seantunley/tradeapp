/**
 * Right after a sign-in with password (and code), on a device with Face ID, a fingerprint or a screen lock: offer a
 * passkey once (#1308). Set up now goes straight to the device's prompt; the session is minutes old, so the server's
 * recent-sign-in rule for adding a factor is met. Not now, or a passkey made here, stops the question on this device
 * for this account. Profile, Sign-in security still adds and removes passkeys.
 */
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import ScanFace from "lucide-react-native/icons/scan-face";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { PopupModal } from "@/src/components/PopupModal";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { answerOffer, offerAnswered } from "@/src/features/auth/passkeyOffer";
import { popupBackdrop } from "@/src/theme/popup";
import { createPasskey, deviceName, passkeyAlreadyHere, passkeyCancelled, platformPasskeys } from "@/src/utils/webauthn";
import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { Btn } from "../ui";

export function PasskeyOffer() {
  const t = useTokens();
  const { user, passkeyOffer, endPasskeyOffer } = useAuth();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const flight = useRef(false);
  const userId = user?.id;

  useEffect(() => {
    if (!passkeyOffer || !userId) { setOpen(false); return; }
    let live = true;
    (async () => {
      const show = (await platformPasskeys()) && !(await offerAnswered(userId).catch(() => true));
      if (!live) return;
      if (show) setOpen(true); else endPasskeyOffer();
    })();
    return () => { live = false; };
  }, [passkeyOffer, userId, endPasskeyOffer]);

  const close = (answer?: "added" | "declined") => {
    if (answer && userId) void answerOffer(userId, answer).catch(() => undefined);  // silent-ok: at worst asked once more
    setOpen(false);
    setMessage(null);
    endPasskeyOffer();
  };

  const setUp = async () => {
    if (flight.current || !userId) return;
    flight.current = true;
    setBusy(true);
    setMessage(null);
    const asked = authGeneration();
    try {
      const { challenge_id, options } = await apiFetch("/api/auth/passkeys/register/options", { method: "POST", generation: asked });
      if (asked !== authGeneration()) return; // signed out meanwhile: no prompt for a session that is gone
      const credential = await createPasskey(options);
      if (asked !== authGeneration()) return; // the device prompt can stay open for minutes
      await apiFetch("/api/auth/passkeys/register/verify", {
        method: "POST", generation: asked, body: JSON.stringify({ challenge_id, credential, name: deviceName() }),
      });
      toast.success("Passkey added", "Next time, tap Use Face ID / passkey to sign in.");
      close("added");
    } catch (e: any) {
      if (asked !== authGeneration()) return;
      if (passkeyAlreadyHere(e)) {
        toast.success("Already set up", "This device already has a passkey for your account.");
        close("added");
      } else if (passkeyCancelled(e)) {
        setMessage("Not set up. Try again, or choose Not now.");
      } else if (e?.status === 428) {
        setMessage("This sign-in is too old to add a passkey. Add one from Profile, Sign-in security.");
      } else {
        setMessage(e?.message || "Couldn't set up the passkey. Try again, or add one later from Profile.");
      }
    } finally {
      flight.current = false;
      setBusy(false);
    }
  };

  return (
    <PopupModal visible={open} transparent animationType="fade" onRequestClose={() => { if (!flight.current) close("declined"); }}>
      <View style={popupBackdrop}>
        <View style={[s.pop, { backgroundColor: t.bg, borderColor: t.divider }]} testID="passkey-offer">
          <View style={{ padding: 20, gap: 14 }}>
            <View style={s.head}>
              <ScanFace size={28} color={t.text} />
              <Text style={[heading(700), s.title, { color: t.text }]} accessibilityRole="header">Sign in faster next time?</Text>
            </View>
            <Text style={[body(400), s.note, { color: t.muted }]}>
              Set up a passkey on this device. Next time, sign in with Face ID, your fingerprint or your screen lock instead
              of your password and code.
            </Text>
            {message ? <Text role="status" style={[body(400), s.note, { color: t.text }]} testID="passkey-offer-message">{message}</Text> : null}
            <View style={s.row}>
              <Btn label="Not now" kind="link" onPress={() => close("declined")} disabled={busy} testID="passkey-offer-later" />
              <Btn label={busy ? "Setting up…" : "Set up now"} kind="primary" onPress={() => { void setUp(); }} disabled={busy}
                accessibilityLabel="Set up a passkey on this device" testID="passkey-offer-setup" />
            </View>
          </View>
        </View>
      </View>
    </PopupModal>
  );
}

const s = StyleSheet.create({
  pop: { width: "100%", maxWidth: 440, borderRadius: 14, borderWidth: 1, overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  title: { fontSize: 20, flexShrink: 1 },
  note: { fontSize: 14, lineHeight: 20 },
  row: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 10, marginTop: 4, flexWrap: "wrap" },
});
