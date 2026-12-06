/**
 * Sign in (10, prototype #1a desktop / #1c phone): email and password, a passkey, Forgot password and Request dealer
 * access. The second step (authenticator code, required in production) is today's SecondStepForm.
 */
import React, { useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth, type SecondStep } from "@/src/context/AuthContext";
import SecondStepForm from "@/src/features/auth/SecondStepForm";
import { signInError } from "@/src/features/auth/signInError";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { passkeyCancelled, passkeysAvailable } from "@/src/utils/webauthn";
import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { COLUMN, useTokens } from "../tokens";
import { Btn, Field, Label, PasswordField } from "../ui";
import { BrandMark, FontGate, Labelled, TextLink, useWide } from "./parts";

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
  // A stale error goes as soon as the dealer retypes (#401).
  const edit = (set: (v: string) => void) => (v: string) => { set(v); setError(null); };
  const passwordInput = useRef<TextInput>(null);
  return { email, setEmail: edit(setEmail), password, setPassword: edit(setPassword), passwordInput, busy, error: error || notice, second,
    setSecond, signIn, passkey, home, router };
}

/** On the web, a real form so password managers pair the email and password (#393); `display: contents` keeps the
 *  layout. No submit button inside, so Enter doesn't submit it: the fields handle Enter themselves. */
function FormTag({ children }: { children: React.ReactNode }) {
  if (Platform.OS !== "web") return <>{children}</>;
  return <form onSubmit={(e) => e.preventDefault()} style={{ display: "contents" }}>{children}</form>;
}

function Form({ phone }: { phone: boolean }) {
  const t = useTokens();
  const colors = useThemeColors();
  const x = useSignIn();
  const tall = phone ? 48 : 44;
  if (x.second) {
    return <SecondStepForm step={x.second} colors={colors} onCancel={() => { x.setSecond(null); x.setPassword(""); }} onDone={x.home} />;
  }
  return (
    <FormTag>
      <Labelled label="Email">
        <Field value={x.email} onChangeText={x.setEmail} placeholder="you@dealer.co.za" autoCapitalize="none" keyboardType="email-address"
          autoComplete="username" returnKeyType="next" onSubmitEditing={() => x.passwordInput.current?.focus()}
          style={[s.input, { minHeight: tall }]} testID="login-email-input" />
      </Labelled>
      <Labelled label="Password">
        <PasswordField ref={x.passwordInput} value={x.password} onChangeText={x.setPassword} onSubmitEditing={x.signIn}
          autoComplete="current-password" returnKeyType="go" style={[s.input, { minHeight: tall }]} testID="login-password-input" />
      </Labelled>
      {x.error ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[body(400), { fontSize: 13, color: t.danger }]}
          testID="login-error">{x.error}</Text>
      ) : null}
      <Btn kind="primary" size={17} onPress={x.signIn} disabled={x.busy} style={{ minHeight: phone ? 52 : 48 }} testID="login-submit-button"
        label={x.busy ? (
          <><ActivityIndicator size="small" color={t.onAccent} /><Text style={[heading(600), { fontSize: 17, lineHeight: 20.4, color: t.onAccent }]}>Signing in…</Text></>
        ) : "Sign in"} />
      {passkeysAvailable() ? (
        <Btn size={16} onPress={x.passkey} disabled={x.busy} style={{ minHeight: phone ? 52 : 48, gap: 8 }} testID="login-passkey-button"
          label={phone ? "Use Face ID / passkey" : (
            <><NavIcon name="key" size={18} color={t.text} /><Text style={[heading(600), { fontSize: 16, color: t.text }]}>Sign in with a passkey</Text></>
          )} />
      ) : null}
      <View style={[s.links, phone && { marginTop: 4 }]}>
        {phone ? (
          <TextLink plain label="Forgot password?" onPress={() => x.router.push("/(auth)/forgot-password")} testID="login-forgot-password-link" />
        ) : (
          <TextLink label="Forgot password?" onPress={() => x.router.push("/(auth)/forgot-password")} testID="login-forgot-password-link" />
        )}
        <TextLink accent label={phone ? "Request access" : "Request dealer access"} onPress={() => x.router.push("/(auth)/register")} testID="login-request-account-link" />
      </View>
    </FormTag>
  );
}

/** Below the form and the code step alike: the Support page's WhatsApp, phone and email (#391). */
function NeedHelp() {
  const router = useRouter();
  return (
    <View style={{ alignSelf: "flex-start" }}>
      <TextLink size={13} label="Need help?" onPress={() => router.push("/support" as never)} testID="login-help-link" />
    </View>
  );
}

function SignIn() {
  const t = useTokens();
  const wide = useWide();
  if (wide) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={s.wide}>
        <View style={{ flex: 1, minWidth: 0, gap: 18 }}>
          <BrandMark height={44} />
          <Label style={{ letterSpacing: 1.54 }}>Dealer portal</Label>
          <Text style={[heading(600), { fontSize: 64, lineHeight: 64, letterSpacing: -0.96, color: t.text }]}>{"Get cover.\nGive cover."}</Text>
          <Text style={[body(400), { fontSize: 16, lineHeight: 24.8, maxWidth: 440, color: t.muted }]}>
            Trade values and blind cover between verified South African dealerships.
          </Text>
        </View>
        <View style={[s.card, { borderColor: t.divider }]}>
          <Text style={[heading(600), { fontSize: 32, lineHeight: 35.84, letterSpacing: -0.48, color: t.text }]}>Sign in</Text>
          <Form phone={false} />
          <NeedHelp />
        </View>
      </ScrollView>
    );
  }
  return (
    <SafeAreaView edges={["top", "bottom"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={s.phone} keyboardShouldPersistTaps="handled">
          <BrandMark height={32} />
          <Text style={[heading(600), { fontSize: 40, lineHeight: 40, letterSpacing: -0.6, marginTop: 6, marginBottom: 10, color: t.text }]}>
            {"Get cover.\nGive cover."}
          </Text>
          <Form phone />
          <NeedHelp />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function SignInRedesign() {
  return <FontGate><SignIn /></FontGate>;
}

const s = StyleSheet.create({
  wide: { flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 64, paddingVertical: 56, paddingHorizontal: 72, minHeight: 680,
    width: "100%", maxWidth: COLUMN.maxWidth, alignSelf: "center" },
  card: { width: 480, padding: 32, borderWidth: 1, borderRadius: 14, gap: 14 },
  phone: { flexGrow: 1, justifyContent: "center", gap: 14, paddingHorizontal: 20, paddingBottom: 28 },
  input: { borderRadius: 8 },
  links: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
});
