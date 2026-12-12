/**
 * Sign in (app.js vSignin, `.si`): the photo with the logo and "Get cover. Give cover." beside the form on the desktop
 * (above it on the phone). Email and password, a passkey, Forgot password, Request dealer access, Need help and Why
 * TradeAPP. The second step (authenticator or recovery code, required in production) is SecondStepRedesign.
 */
import React, { useRef, useState } from "react";
import { Image, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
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
import { useSecurityCheck } from "./securityCheck";
import { SecondStepRedesign } from "./SecondStepRedesign";
import { SIGN_IN_PHOTO } from "./AccessLayout";

/** The prototype's sign-in photo (app.js vSignin: hilux), sized for the web (#622). */
export { SIGN_IN_PHOTO } from "./AccessLayout";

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
  const check = useSecurityCheck("login");
  const signIn = () => {
    if (inFlight.current || !check.ready) return; // the security check's token is still to come (web)
    if (!email.trim() || !password) return setError("Enter your email and password.");
    return once(async () => {
      try {
        const next = await login(email.trim(), password, check.headers);
        if (next) setSecond(next); else home();
      } catch (e: any) {
        setError(signInError(e));
      } finally {
        check.reset(); // a token is good for one attempt
      }
    });
  };
  const passkey = () => once(async () => {
    try { await passkeyLogin(); home(); } catch (e: any) {
      if (!passkeyCancelled(e)) setError(signInError(e, "Passkey sign-in didn't work. Try again, or sign in with your password."));
    }
  });
  // A stale error goes as soon as the dealer retypes (#401).
  const edit = (set: (v: string) => void) => (v: string) => { set(v); setError(null); };
  return { email, setEmail: edit(setEmail), password, setPassword: edit(setPassword), busy, error: error || notice, second, setSecond,
    signIn, passkey, home, router, check };
}

/** On the web, a real form so password managers pair the email and password (#393); `display: contents` keeps the
 *  layout. No submit button inside, so Enter doesn't submit it: the fields handle Enter themselves. */
function FormTag({ children }: { children: React.ReactNode }) {
  if (Platform.OS !== "web") return <>{children}</>;
  return <form onSubmit={(e) => e.preventDefault()} style={{ display: "contents" }}>{children}</form>;
}

/** `.si-form`: 14 apart, every row at most 400 wide on the desktop. Its state is the screen's (useSignIn in SignIn). */
function Form({ x }: { x: ReturnType<typeof useSignIn> }) {
  // Here, not in useSignIn: a ref inside the state object reads as a ref read wherever that object is used in render.
  const passwordInput = useRef<TextInput>(null);
  if (x.second) {
    return <SecondStepRedesign step={x.second} onCancel={() => { x.setSecond(null); x.setPassword(""); }} onDone={x.home} />;
  }
  return (
    <FormTag>
      <Labelled label="Email">
        <Field value={x.email} onChangeText={x.setEmail} placeholder="you@dealer.co.za" autoCapitalize="none" keyboardType="email-address"
          autoComplete="username" returnKeyType="next" onSubmitEditing={() => passwordInput.current?.focus()} testID="login-email-input" />
      </Labelled>
      <Labelled label="Password">
        <PasswordField ref={passwordInput} value={x.password} onChangeText={x.setPassword} onSubmitEditing={x.signIn}
          autoComplete="current-password" returnKeyType="go" testID="login-password-input" />
      </Labelled>
      {x.error ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="login-error">{x.error}</Text> : null}
      {x.check.widget}
      <Btn kind="primary" block label={x.busy ? "Signing in…" : "Sign in"} onPress={x.signIn} disabled={x.busy || !x.check.ready} testID="login-submit-button" />
      {passkeysAvailable() ? (
        <Btn block icon="key" label="Use Face ID / passkey" onPress={x.passkey} disabled={x.busy} testID="login-passkey-button" />
      ) : null}
      <View style={s.links}>
        <TextLink label="Forgot password?" onPress={() => x.router.push("/(auth)/forgot-password")} testID="login-forgot-password-link" style={s.link} />
        <TextLink label="Request dealer access" onPress={() => x.router.push("/(auth)/register")} testID="login-request-account-link" style={s.link} />
      </View>
      <View style={s.links}>
        <TextLink label="Need help?" onPress={() => x.router.push("/support" as never)} testID="login-help-link" style={s.link} />
        <TextLink label="Why TradeAPP" onPress={() => x.router.push("/why" as never)} testID="login-why-link" style={s.link} />
      </View>
    </FormTag>
  );
}

/** `.si-photo`: the photo under its scrim, the logo and the headline at its foot. */
function Photo({ desk }: { desk: boolean }) {
  const { height } = useWindowDimensions();
  return (
    <View style={[s.photo, desk ? { flex: 1 } : { height: Math.max(280, height * 0.42) }]}>
      <Image source={SIGN_IN_PHOTO} style={s.fill} resizeMode="cover" accessibilityIgnoresInvertColors />
      <LinearGradient colors={["rgba(10,10,10,0)", "rgba(10,10,10,0.72)", C.void]} locations={[0, 0.45, 1]} style={s.scrim} />
      <View style={[s.brand, desk ? { left: 40, bottom: 40, right: 40 } : { left: 22, bottom: 18, right: 22 }]}>
        <Logo height={40} />
        <Text accessibilityRole="header" style={[desk ? TYPE.displayLg : TYPE.displayMd, { color: C.white, marginTop: 10 }]}>{"Get cover.\nGive cover."}</Text>
      </View>
    </View>
  );
}

/**
 * One tree for every width (review of #505): the desktop and the phone differ only in styles, so crossing the
 * breakpoint never unmounts the form or the second step. The sign-in state and its in-flight lock (useSignIn) sit
 * here, above the layout, and the second step's own state (set-up, recovery codes) stays mounted with it.
 */
function SignIn() {
  const desk = useWide();
  const x = useSignIn();
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: C.void }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
        <View style={[s.si, desk && s.siDesk]}>
          <Photo desk={desk} />
          <View style={desk ? s.formDesk : s.formPhone}>
            <View style={[s.col, desk && s.colDesk]}><Form x={x} /></View>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export function SignInRedesign() {
  return <FontGate><SignIn /></FontGate>;
}

const s = StyleSheet.create({
  si: { flexGrow: 1, backgroundColor: C.void },
  siDesk: { flexDirection: "row" },
  photo: { overflow: "hidden", backgroundColor: C.slate },
  scrim: { position: "absolute", left: 0, right: 0, bottom: 0, height: "75%" },
  // `.photo` (center/cover): a bundled photo carries its own size, so the box is pinned to the block's, centred crop.
  fill: { position: "absolute", top: 0, left: 0, width: "100%", height: "100%" },
  brand: { position: "absolute", alignItems: "flex-start" },
  formDesk: { flex: 1, justifyContent: "center", paddingVertical: 40, paddingHorizontal: 56 },
  formPhone: { padding: 22 },
  col: { width: "100%", gap: 14 },
  colDesk: { maxWidth: 400 },
  links: { flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap", columnGap: 16 },
  link: { marginVertical: 0 }, // `.link` keeps its 10px padding in the layout (44 tall), as the prototype's links do
});
