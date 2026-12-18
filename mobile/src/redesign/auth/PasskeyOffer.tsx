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
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { answerOffer, offerAnswered } from "@/src/features/auth/passkeyOffer";
import { popupBackdrop } from "@/src/theme/popup";
import { createPasskey, deviceName, passkeyAlreadyHere, passkeyCancelled, platformPasskeys } from "@/src/utils/webauthn";
import { body, TYPE } from "../fonts";
import { C } from "../tokens";
import { MINT, SignInAction } from "./SignInAction";

export function PasskeyOffer() {
  const { user, passkeyOffer } = useAuth();
  // The session generation goes up on every sign-in, sign-out and session switch (a group manager changing
  // dealership included), so it also changes whenever the account does.
  const [gen, setGen] = useState(authGeneration);
  useEffect(() => subscribeAuthGeneration(() => setGen(authGeneration())), []);
  if (!passkeyOffer || !user?.id) return null;
  // A fresh offer per account and session (#1308 review): nothing of an earlier one (open, busy, a message, a device
  // prompt in flight) carries over, and the pop-up is never left stuck or busy.
  return <Offer key={`${user.id}:${gen}`} userId={user.id} gen={gen} />;
}

function Offer({ userId, gen }: { userId: string; gen: number }) {
  const { endPasskeyOffer } = useAuth();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const flight = useRef(false);
  // `shown` is this offer's account and session. Once it is replaced or gone, nothing still running for it (the
  // capability check, the device prompt, the server's answer) may open, toast, close or record anything.
  type Fence = { userId: string; gen: number };
  const shown = useRef<Fence | null>(null);
  const still = (f: Fence) => shown.current === f && f.gen === authGeneration();

  useEffect(() => {
    const f: Fence = { userId, gen };
    shown.current = f;
    (async () => {
      const show = (await platformPasskeys()) && !(await offerAnswered(userId).catch(() => true));  // silent-ok: unreadable answer means don't ask
      if (shown.current !== f || f.gen !== authGeneration()) return; // still(f), inline for the effect's dependencies
      if (show) setOpen(true);
      else { shown.current = null; endPasskeyOffer(); }
    })();
    return () => { if (shown.current === f) shown.current = null; };
  }, [userId, gen, endPasskeyOffer]);

  const close = (f: Fence, answer: "added" | "declined") => {
    void answerOffer(f.userId, answer).catch(() => undefined);  // silent-ok: at worst asked once more
    shown.current = null;
    setOpen(false);
    setMessage(null);
    endPasskeyOffer();
  };

  const setUp = async () => {
    const f = shown.current;
    if (!f || flight.current || !still(f)) return;
    flight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const { challenge_id, options } = await apiFetch("/api/auth/passkeys/register/options", { method: "POST", generation: f.gen });
      if (!still(f)) return; // signed out or switched meanwhile: no prompt for a session that is gone
      const credential = await createPasskey(options);
      if (!still(f)) return; // the device prompt can stay open for minutes
      await apiFetch("/api/auth/passkeys/register/verify", {
        method: "POST", generation: f.gen, body: JSON.stringify({ challenge_id, credential, name: deviceName() }),
      });
      if (!still(f)) return; // nothing to show for a session that has gone
      toast.success("Passkey added", "Next time, tap Use Face ID / passkey to sign in.");
      close(f, "added");
    } catch (e: any) {
      if (!still(f)) return;
      if (passkeyAlreadyHere(e)) {
        toast.success("Already set up", "This device already has a passkey for your account.");
        close(f, "added");
      } else if (passkeyCancelled(e)) {
        setMessage("Not set up. Try again, or choose Not now.");
      } else if (e?.status === 428) {
        setMessage("This sign-in is too old to add a passkey. Add one from Profile, Sign-in security.");
      } else {
        setMessage(e?.message || "Couldn't set up the passkey. Try again, or add one later from Profile.");
      }
    } finally {
      if (still(f)) { flight.current = false; setBusy(false); } // a newer offer has its own state
    }
  };
  const later = () => { const f = shown.current; if (f && still(f) && !flight.current) close(f, "declined"); };

  return (
    <PopupModal visible={open} transparent animationType="fade" onRequestClose={later}>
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
              of your password.
            </Text>
            {message ? <Text role="status" style={[s.note, { color: C.white }]} testID="passkey-offer-message">{message}</Text> : null}
            <SignInAction label={busy ? "Setting up…" : "Set up now"} onPress={() => { void setUp(); }} disabled={busy}
              testID="passkey-offer-setup" />
            <SignInAction passkey icon={false} label="Not now" onPress={later} disabled={busy}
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
