/**
 * Right after a sign-in with password (and code), on a device with Face ID, a fingerprint or a screen lock: offer a
 * passkey once (#1308). Set up now goes straight to the device's prompt; the session is minutes old, so the server's
 * recent-sign-in rule for adding a factor is met. Not now, or a passkey made here, stops the question on this device
 * for this account. Profile, Sign-in security still adds and removes passkeys.
 */
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import ScanFace from "lucide-react-native/icons/scan-face";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { PopupModal } from "@/src/components/PopupModal";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { answerOffer, offerAnswered } from "@/src/features/auth/passkeyOffer";
import { popupBackdrop } from "@/src/theme/popup";
import { createPasskey, deviceName, passkeyAlreadyHere, passkeyCancelled, platformPasskeys } from "@/src/utils/webauthn";
import { body, TYPE } from "../fonts";
import { C } from "../tokens";
import { MINT, SignInAction } from "./SignInAction";

export function PasskeyOffer() {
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
        {/* The sign-in panel's look (SignInRedesign): metal rim, dark card, display heading, mint and dark buttons. */}
        <LinearGradient colors={["#eef6fb", "#788790", "#343b40", "#69777e"]} locations={[0, 0.18, 0.55, 1]}
          start={{ x: 0.06, y: 0 }} end={{ x: 0.85, y: 1 }} style={s.rim} testID="passkey-offer">
          <LinearGradient colors={["#262c30", "#15191b", "#0e1012"]} locations={[0, 0.48, 1]}
            start={{ x: 0, y: 0 }} end={{ x: 0.96, y: 0.68 }} style={s.panel}>
            <View style={s.head}>
              <ScanFace size={34} color={MINT} />
              <Text style={[TYPE.displayMd, s.title]} accessibilityRole="header">SIGN IN FASTER</Text>
            </View>
            <Text style={s.note}>
              Set up a passkey on this device. Next time, sign in with Face ID, your fingerprint or your screen lock instead
              of your password and code.
            </Text>
            {message ? <Text role="status" style={[s.note, { color: C.white }]} testID="passkey-offer-message">{message}</Text> : null}
            <SignInAction label={busy ? "Setting up…" : "Set up now"} onPress={() => { void setUp(); }} disabled={busy}
              testID="passkey-offer-setup" />
            <SignInAction passkey icon={false} label="Not now" onPress={() => close("declined")} disabled={busy}
              testID="passkey-offer-later" />
          </LinearGradient>
        </LinearGradient>
      </View>
    </PopupModal>
  );
}


const s = StyleSheet.create({
  rim: { width: "100%", maxWidth: 440, borderRadius: 20, padding: 1.5 },
  panel: { borderRadius: 19, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 20, gap: 14 },
  head: { flexDirection: "row", alignItems: "center", gap: 12, borderBottomWidth: 1, borderColor: "#838e93", paddingBottom: 12 },
  title: { color: C.white, fontSize: 32, lineHeight: 38, flexShrink: 1 },
  note: { ...TYPE.textSm, ...body(400), fontSize: 15, lineHeight: 22, color: "#d2d8da" },
});
