/**
 * Sign in (app.js vSignin, `.si`): the photo with "Get cover. Give cover." beside the form on the desktop
 * (above it on the phone). Email and password, a passkey, Forgot password, Request dealer access, Need help and Why
 * TradeAPP. The second step (authenticator or recovery code, required in production) is SecondStepRedesign.
 */
import React, { useRef, useState } from "react";
import { Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";

import { useAuth, type SecondStep } from "@/src/context/AuthContext";
import { warmDealerRoute } from "../nav";
import { signInError } from "@/src/features/auth/signInError";
import { passkeyFirst, preferPasskey } from "@/src/features/auth/passkeyPreference";
import { returningToCover } from "@/src/navigation/returnTo";
import { passkeyCancelled, passkeysAvailable } from "@/src/utils/webauthn";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import Headset from "lucide-react-native/icons/headset";
import Info from "lucide-react-native/icons/info";
import LockKeyhole from "lucide-react-native/icons/lock-keyhole";
import Mail from "lucide-react-native/icons/mail";
import { Wordmark } from "@/src/components/brand/Wordmark";
import { body, TYPE } from "../fonts";
import { C } from "../tokens";
import { Field, FOCUS_ROOM, PasswordField } from "../ui";
import { FontGate, Labelled, useWide } from "./parts";
import { useSecurityCheck } from "./securityCheck";
import { SecondStepRedesign } from "./SecondStepRedesign";
import { SignInImage } from "./SignInImage";
import { SignInAction } from "./SignInAction";
import { signInMotion } from "./signInMotion";

/** Original Hilux for the other signed-out screens. */
export { SIGN_IN_PHOTO } from "./AccessLayout";

function useSignIn(helpdesk: boolean) {
  const { login, passkeyLogin, notice } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Browsers answer "no passkey here" and "cancelled" the same way, on purpose: after either, say how to get one (#1308).
  const [hint, setHint] = useState(false);
  const [second, setSecond] = useState<SecondStep | null>(null);
  // One sign-in at a time, password or passkey: a ref, not `busy`, so a second press or Enter before the re-render
  // (or Enter in the password field, which the disabled button doesn't cover) can't start another (#241).
  const inFlight = useRef(false);
  const once = async (work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(null);
    if (!helpdesk) warmDealerRoute("/"); // Code only while credentials are verified.
    try { await work(); } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  // Signed in: the root layout navigates, to a scan link opened while signed out or home (one owner, #337).
  const home = () => undefined;
  // No credential prompt or passkey challenge until the user asks for it.
  const [quick, setQuick] = useState(() => passkeysAvailable() && passkeyFirst());
  const showPassword = () => {
    if (inFlight.current) return;
    preferPasskey(false);
    setQuick(false);
  };
  const check = useSecurityCheck("login", !quick && !second);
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
      setQuick(false); // A cancelled, missing or removed passkey must never strand a user.
      if (passkeyCancelled(e)) setHint(true);
      else setError(signInError(e, "Passkey sign-in didn't work. Try again, or sign in with your password."));
    }
  });
  // A stale error goes as soon as the dealer retypes (#401).
  const edit = (set: (v: string) => void) => (v: string) => { set(v); setError(null); };
  return { email, setEmail: edit(setEmail), password, setPassword: edit(setPassword), busy, error, hint, notice, second, setSecond,
    signIn, passkey, home, router, check, quick, showPassword, helpdesk };
}

/** On the web, a real form so password managers pair the email and password (#393); `display: contents` keeps the
 *  layout. No submit button inside, so Enter doesn't submit it: the fields handle Enter themselves. */
function FormTag({ children }: { children: React.ReactNode }) {
  if (Platform.OS !== "web") return <>{children}</>;
  return <form onSubmit={(e) => e.preventDefault()} style={{ display: "contents" }}>{children}</form>;
}

const mint = "#7bf1c6";
const silver = "#d2d8da";

function SignInLink({ label, testID, onPress, icon }: {
  label: string; testID: string; onPress: () => void; icon?: "help" | "info" | "access";
}) {
  const footer = icon === "help" || icon === "info";
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={label} testID={testID} onPress={onPress} {...FOCUS_ROOM}
      style={({ pressed }) => [s.link, pressed && { opacity: 0.7 }]}>
      {icon === "help" && <Headset size={18} color={silver} />}
      {icon === "info" && <Info size={18} color={silver} />}
      <Text style={[s.linkText, { color: footer ? C.white : mint }]}>{label}</Text>
      {icon === "access" && <ArrowUpRight size={17} color={mint} />}
    </Pressable>
  );
}

function Form({ x }: { x: ReturnType<typeof useSignIn> }) {
  const desk = useWide();
  if (x.second) {
    return <SecondStepRedesign step={x.second} onCancel={() => { x.setSecond(null); x.setPassword(""); }} onDone={x.home} />;
  }
  return (
    <FormTag>
      <View style={[s.row, s.title]}>
        <Text accessibilityRole="header" style={[TYPE.displayMd, s.heading, desk && { fontSize: 46, lineHeight: 54 }]}>SIGN IN</Text>
        <Wordmark height={desk ? 36 : 28} />
      </View>
      {x.notice && !x.error ? (
        <View style={s.notice} testID="login-notice">
          <Info size={21} color={C.amber} />
          <Text role="status" accessibilityLiveRegion="polite" style={s.noticeText}>{x.notice}</Text>
        </View>
      ) : null}
      {returningToCover() ? (
        <View style={s.notice} testID="login-cover-note">
          <Info size={21} color={C.amber} />
          <Text style={s.noticeText}>Sign in to give cover. You&apos;ll go straight to the shared car.</Text>
        </View>
      ) : null}
      {x.quick ? (
        <>
          <Text style={[TYPE.textMd, { color: silver }]}>Use your face, fingerprint or screen lock to sign in.</Text>
          <SignInAction passkey secondary={false} label={x.busy ? "Signing in…" : "Sign in with a passkey"}
            onPress={x.passkey} disabled={x.busy} />
          <SignInAction secondary icon={false} label="Use email and password" testID="login-use-password"
            onPress={x.showPassword} disabled={x.busy} />
        </>
      ) : (
        <PasswordForm x={x} />
      )}
      {x.helpdesk ? null : (
        <>
          <View style={[s.row, s.access]}>
            <Text style={[TYPE.textSm, { color: silver }]}>New to TradeApp?</Text>
            <SignInLink icon="access" label="Request dealer access" onPress={() => x.router.push("/(auth)/register")} testID="login-request-account-link" />
          </View>
          <View style={[s.row, s.footer]}>
            <SignInLink icon="help" label="Need help?" onPress={() => x.router.push("/support" as never)} testID="login-help-link" />
            <SignInLink icon="info" label="Why TradeApp?" onPress={() => x.router.push("/why" as never)} testID="login-why-link" />
          </View>
        </>
      )}
    </FormTag>
  );
}

function PasswordForm({ x }: { x: ReturnType<typeof useSignIn> }) {
  const passwordInput = useRef<TextInput>(null);
  return (
    <>
      <Labelled label="Email" labelStyle={s.label}>
        <View style={s.field}>
          <Field value={x.email} onChangeText={x.setEmail} placeholder={x.helpdesk ? "you@tradeapp.co.za" : "you@dealer.co.za"} autoCapitalize="none" keyboardType="email-address"
            autoComplete="username" returnKeyType="next" onSubmitEditing={() => passwordInput.current?.focus()} testID="login-email-input"
            style={s.input} placeholderTextColor="#a1a8ae" />
          <View style={s.inputIcon} pointerEvents="none"><Mail size={20} color={silver} /></View>
        </View>
      </Labelled>
      {/* The field comes first in the page (column-reverse draws it under its label), so Tab goes Email, Password,
          then Forgot password (#1276). */}
      <View style={s.password}>
        <View style={s.field}>
          <PasswordField ref={passwordInput} value={x.password} onChangeText={x.setPassword} onSubmitEditing={x.signIn}
            accessibilityLabel="Password" autoComplete="current-password" returnKeyType="go" testID="login-password-input" style={s.input} />
          <View style={s.inputIcon} pointerEvents="none"><LockKeyhole size={19} color={silver} /></View>
        </View>
        <View style={s.row}>
          <Text style={s.label}>Password</Text>
          <SignInLink label="Forgot password?" onPress={() => x.router.push("/(auth)/forgot-password")} testID="login-forgot-password-link" />
        </View>
      </View>
      {x.error ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="login-error">{x.error}</Text> : null}
      {x.check.widget}
      <SignInAction label={x.busy ? "Signing in…" : "Sign in"} onPress={x.signIn} disabled={x.busy || !x.check.ready} />
      {passkeysAvailable() && <SignInAction passkey label="Use Face ID / passkey" onPress={x.passkey} disabled={x.busy} />}
      {x.hint ? (
        <Text role="status" style={[TYPE.textSm, { color: silver }]} testID="login-passkey-hint">
          {`You can try again or sign in with your password. Add a passkey ${x.helpdesk ? "in Settings under Your sign-in" : "in Profile under Sign-in security"}.`}
        </Text>
      ) : null}
    </>
  );
}

/** `.si-photo`: the photo under its scrim, the headline at its foot. */
function Photo({ desk }: { desk: boolean }) {
  const { height } = useWindowDimensions();
  return (
    <View style={[s.photo, desk ? { flex: 1 } : { height: Math.min(268, Math.max(142, height * 0.23)) }]}>
      <SignInImage desk={desk} />
      <LinearGradient colors={["rgba(10,10,10,0)", "rgba(10,10,10,0.72)", C.void]}
        locations={[0, desk ? 0.72 : 0.45, 1]} style={[s.scrim, desk && { height: "55%" }]} />
      <View style={[s.brand, desk ? { left: 40, bottom: 40, right: 40 } : { left: 22, bottom: 18, right: 22 }]}>
        {desk && <View nativeID="signin-accent" style={s.accent} />}
        <Text accessibilityRole="header" style={[desk ? TYPE.displayLg : s.mobileTitle, { color: C.white }]}>
          {desk && Platform.OS === "web"
            ? <><span className="signin-line">Get cover.</span><span className="signin-line">Give cover.</span></>
            : "Get cover.\nGive cover."}
        </Text>
      </View>
    </View>
  );
}

/** The help desk's own app (#1554): its icon and name, where dealers see the car. */
function HelpdeskBrand({ desk }: { desk: boolean }) {
  return (
    <LinearGradient colors={["#0f3a2a", "#0c1a15", C.void]} start={{ x: 0, y: 0 }} end={{ x: 0.9, y: 1 }}
      style={[s.deskBrand, desk ? s.deskBrandWide : s.deskBrandPhone]} testID="login-helpdesk">
      <Image source={{ uri: "/icons/helpdesk/icon.svg" }} accessibilityIgnoresInvertColors aria-hidden
        style={desk ? { width: 168, height: 168, borderRadius: 38 } : { width: 72, height: 72, borderRadius: 17 }} />
      <View style={{ gap: desk ? 10 : 2, flexShrink: 1 }}>
        <Text accessibilityRole="header" style={[desk ? TYPE.displayLg : s.mobileTitle, { color: C.white }]}>TradeApp Helpdesk</Text>
        <Text style={[desk ? TYPE.textMd : TYPE.textSm, { color: silver }]}>Every support ticket in one place.</Text>
      </View>
    </LinearGradient>
  );
}

/**
 * One tree for every width (review of #505): the desktop and the phone differ only in styles, so crossing the
 * breakpoint never unmounts the form or the second step. The sign-in state and its in-flight lock (useSignIn) sit
 * here, above the layout, and the second step's own state (set-up, recovery codes) stays mounted with it.
 */
function SignIn({ helpdesk }: { helpdesk: boolean }) {
  const desk = useWide();
  const { width } = useWindowDimensions();
  const small = !desk && width < 360;
  const x = useSignIn(helpdesk);
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: C.void }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
        <View style={[s.si, desk && s.siDesk]}>
          {desk && Platform.OS === "web" && <style>{signInMotion}</style>}
          {helpdesk ? <HelpdeskBrand desk={desk} /> : <Photo desk={desk} />}
          <View style={desk ? s.formDesk : [s.formPhone, small && { paddingHorizontal: 6 }]}>
            <LinearGradient colors={["#eef6fb", "#788790", "#343b40", "#69777e"]} locations={[0, 0.18, 0.55, 1]}
              start={{ x: 0.06, y: 0 }} end={{ x: 0.85, y: 1 }} style={[s.rim, desk && s.rimDesk]} testID="login-panel" nativeID="signin-panel">
              <LinearGradient colors={["#262c30", "#15191b", "#0e1012"]} locations={[0, 0.48, 1]}
                start={{ x: 0, y: 0 }} end={{ x: 0.96, y: 0.68 }}
                style={[s.panel, desk && s.panelDesk, small && { paddingHorizontal: 12 }]}>
                <Form x={x} />
              </LinearGradient>
            </LinearGradient>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export function SignInRedesign({ helpdesk = false }: { helpdesk?: boolean }) {
  return <FontGate><SignIn helpdesk={helpdesk} /></FontGate>;
}

const s = StyleSheet.create({
  si: { flexGrow: 1, backgroundColor: C.void },
  siDesk: { flexDirection: "row" },
  photo: { overflow: "hidden", backgroundColor: C.slate },
  scrim: { position: "absolute", left: 0, right: 0, bottom: 0, height: "75%" },
  accent: { width: 46, height: 4, borderRadius: 2, backgroundColor: mint, marginBottom: 16 },
  brand: { position: "absolute", alignItems: "flex-start" },
  mobileTitle: { ...TYPE.displayMd, fontSize: 32, lineHeight: 36 },
  deskBrand: { overflow: "hidden" },
  deskBrandWide: { flex: 1, justifyContent: "flex-end", padding: 40, gap: 28 },
  deskBrandPhone: { flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 22, paddingTop: 40, paddingBottom: 24 },
  formDesk: { flex: 1, justifyContent: "center", alignItems: "center", padding: 24 },
  formPhone: { paddingHorizontal: 12, paddingBottom: 22 },
  rim: { width: "100%", borderRadius: 20, padding: 1.5 },
  rimDesk: { maxWidth: 500 },
  panel: { borderRadius: 19, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 8, gap: 13 },
  panelDesk: { paddingHorizontal: 28, paddingTop: 20, paddingBottom: 15, gap: 14 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "space-between", columnGap: 8 },
  title: { borderBottomWidth: 1, borderColor: "#838e93", paddingBottom: 12, rowGap: 8 },
  heading: { color: C.white, lineHeight: 48 },
  notice: { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 10, padding: 12,
    borderWidth: 1, borderColor: "#544c40", backgroundColor: "#ffbb560f" },
  noticeText: { ...TYPE.textSm, fontSize: 15, color: "#f2ede6", flex: 1, maxWidth: 324 },
  label: { ...TYPE.textMd, ...body(700), color: C.white },
  field: { justifyContent: "center" },
  password: { marginTop: -8, flexDirection: "column-reverse" },
  input: { minHeight: 46, borderRadius: 9, borderWidth: 1, paddingLeft: 44, backgroundColor: "#0d1012" },
  inputIcon: { position: "absolute", left: 14 },
  access: { justifyContent: "center", marginVertical: -4 },
  link: { flexDirection: "row", alignItems: "center", minHeight: 44, gap: 6, flexShrink: 1 },
  linkText: { ...TYPE.textSm, ...body(600), flexShrink: 1 },
  footer: { borderTopWidth: 1, borderColor: "#596369", paddingTop: 6 },
});
