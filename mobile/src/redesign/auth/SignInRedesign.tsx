/**
 * Sign in (app.js vSignin, `.si`): the photo with the logo and "Get cover. Give cover." beside the form on the desktop
 * (above it on the phone). Email and password, a passkey, Forgot password, Request dealer access, Need help and Why
 * TradeAPP. The second step (authenticator or recovery code, required in production) is SecondStepRedesign.
 */
import React, { useRef, useState } from "react";
import { Image, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";

import { useAuth, type SecondStep } from "@/src/context/AuthContext";
import { signInError } from "@/src/features/auth/signInError";
import { passkeyCancelled, passkeysAvailable } from "@/src/utils/webauthn";
import { TYPE } from "../fonts";
import { Logo } from "../TopBar";
import { C } from "../tokens";
import { Btn, Field, PasswordField } from "../ui";
import { FontGate, Labelled, TextLink, useWide } from "./parts";
import { SecondStepRedesign } from "./SecondStepRedesign";

/** The app's own dealership photo: the prototype's stock photos don't ship (its ASSETS.md). */
export const SIGN_IN_PHOTO = require("@/assets/brands/hero_lifestyle.jpg");

function useSignIn() {
  const { login, passkeyLogin, notice } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [second, setSecond] = useState<SecondStep | null>(null);
  // One sign-in at a time, password or passkey: a ref, not `busy`, so a second press or Enter before the re-render
  // (or Enter in the password field, which the disabled button doesn't cover) can't start another (#241).
  const inFlight = useRef(false);
  const once = async (work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(null);
    try { await work(); } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  // Signed in: the root layout navigates, to a scan link opened while signed out or home (one owner, #337).
  const home = () => undefined;
  const signIn = () => {
    if (inFlight.current) return;
    if (!email.trim() || !password) return setError("Enter your email and password.");
    return once(async () => {
      try {
        const next = await login(email.trim(), password);
        if (next) setSecond(next); else home();
      } catch (e: any) {
        setError(signInError(e));
      }
    });
  };
  const passkey = () => once(async () => {
    try { await passkeyLogin(); home(); } catch (e: any) {
      if (!passkeyCancelled(e)) setError(signInError(e, "Passkey sign-in didn't work. Try again, or sign in with your password."));
    }
  });
  return { email, setEmail, password, setPassword, busy, error: error || notice, second, setSecond, signIn, passkey, home, router };
}

/** `.si-form`: 14 apart, every row at most 400 wide. */
function Form() {
  const x = useSignIn();
  if (x.second) {
    return <SecondStepRedesign step={x.second} onCancel={() => { x.setSecond(null); x.setPassword(""); }} onDone={x.home} />;
  }
  return (
    <>
      <Labelled label="Email">
        <Field value={x.email} onChangeText={x.setEmail} placeholder="you@dealer.co.za" autoCapitalize="none" keyboardType="email-address"
          autoComplete="email" testID="login-email-input" />
      </Labelled>
      <Labelled label="Password">
        <PasswordField value={x.password} onChangeText={x.setPassword} onSubmitEditing={x.signIn} autoComplete="password" testID="login-password-input" />
      </Labelled>
      {x.error ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="login-error">{x.error}</Text> : null}
      <Btn kind="primary" block label={x.busy ? "Signing in…" : "Sign in"} onPress={x.signIn} disabled={x.busy} testID="login-submit-button" />
      {passkeysAvailable() ? (
        <Btn block icon="key" label="Use Face ID / passkey" onPress={x.passkey} disabled={x.busy} testID="login-passkey-button" />
      ) : null}
      <View style={s.links}>
        <TextLink label="Forgot password?" onPress={() => x.router.push("/(auth)/forgot-password")} testID="login-forgot-password-link" />
        <TextLink label="Request dealer access" onPress={() => x.router.push("/(auth)/register")} testID="login-request-account-link" />
      </View>
      <View style={s.links}>
        <TextLink label="Need help?" onPress={() => x.router.push("/support" as never)} testID="login-help-link" />
        <TextLink label="Why TradeAPP" onPress={() => x.router.push("/why" as never)} testID="login-why-link" />
      </View>
    </>
  );
}

/** `.si-photo`: the photo under its scrim, the logo and the headline at its foot. */
function Photo({ desk }: { desk: boolean }) {
  const { height } = useWindowDimensions();
  return (
    <View style={[s.photo, desk ? { flex: 1 } : { height: Math.max(280, height * 0.42) }]}>
      {/* Anchored right, full height: the people are on the photo's right; its left is dark showroom. */}
      <Image source={SIGN_IN_PHOTO} style={s.img} resizeMode="cover" accessibilityIgnoresInvertColors />
      <LinearGradient colors={["rgba(10,10,10,0)", "rgba(10,10,10,0.72)", C.void]} locations={[0, 0.45, 1]} style={s.scrim} />
      <View style={[s.brand, desk ? { left: 40, bottom: 40, right: 40 } : { left: 22, bottom: 18, right: 22 }]}>
        <Logo height={26} />
        <Text accessibilityRole="header" style={[desk ? TYPE.displayLg : TYPE.displayMd, { color: C.white, marginTop: 10 }]}>{"Get cover.\nGive cover."}</Text>
      </View>
    </View>
  );
}

function SignIn() {
  const desk = useWide();
  if (desk) {
    return (
      <View style={s.si}>
        <Photo desk />
        <ScrollView style={{ flex: 1 }} contentContainerStyle={s.formDesk} keyboardShouldPersistTaps="handled">
          <View style={s.col}><Form /></View>
        </ScrollView>
      </View>
    );
  }
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: C.void }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
        <Photo desk={false} />
        <View style={s.formPhone}><Form /></View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export function SignInRedesign() {
  return <FontGate><SignIn /></FontGate>;
}

const s = StyleSheet.create({
  si: { flex: 1, flexDirection: "row", backgroundColor: C.void },
  photo: { overflow: "hidden", backgroundColor: C.slate },
  img: { position: "absolute", top: 0, bottom: 0, right: 0, height: "100%", aspectRatio: 1376 / 768 },
  scrim: { position: "absolute", left: 0, right: 0, bottom: 0, height: "75%" },
  brand: { position: "absolute", alignItems: "flex-start" },
  formDesk: { flexGrow: 1, justifyContent: "center", paddingVertical: 40, paddingHorizontal: 56 },
  col: { width: "100%", maxWidth: 400, gap: 14 },
  formPhone: { padding: 22, gap: 14 },
  links: { flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", columnGap: 16 },
});
