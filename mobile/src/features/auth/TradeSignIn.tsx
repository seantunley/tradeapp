/**
 * Sign in, desktop 1a (brand left, a 480px card right) and phone 1c, docs/design/README.md. The sign-in calls are
 * today's (`login`, `passkeyLogin`); the second step after the password is today's SecondStepForm (authenticator
 * code, email code or passkey set-up), so two-factor behaviour is unchanged.
 */
import React, { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useThemeColors } from "@/src/theme";
import { useAuth, type SecondStep } from "@/src/context/AuthContext";
import SecondStepForm from "@/src/features/auth/SecondStepForm";
import { passkeyCancelled, passkeysAvailable } from "@/src/utils/webauthn";
import { GhostButton, PrimaryButton, SecondaryButton, TradeInput, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import { TradeLogo } from "@/src/features/shell/TradeLogo";

export function TradeSignIn() {
  const c = useThemeColors();
  const s = useTradeStyles();
  const wide = useWindowDimensions().width >= 1024;
  const router = useRouter();
  const { login, passkeyLogin, notice } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [second, setSecond] = useState<SecondStep | null>(null);
  const home = () => router.replace("/(app)");

  const signIn = async () => {
    if (!email.trim() || !password) { setError("Please enter your email and password."); return; }
    setBusy(true); setError(null);
    try {
      const next = await login(email.trim(), password);
      if (next) setSecond(next); else home();
    } catch (e: any) {
      setError(e?.message || "Login failed. Please try again.");
    } finally { setBusy(false); }
  };
  const passkey = async () => {
    setBusy(true); setError(null);
    try { await passkeyLogin(); home(); } catch (e: any) {
      if (!passkeyCancelled(e)) setError(e?.message || "Passkey sign-in failed. Please try again.");
    } finally { setBusy(false); }
  };

  const form = second ? (
    <SecondStepForm step={second} colors={c} onCancel={() => { setSecond(null); setPassword(""); }} onDone={home} />
  ) : (
    <>
      <TradeInput label="Email" value={email} onChangeText={(v) => { setEmail(v); setError(null); }} placeholder="you@dealer.co.za"
        autoCapitalize="none" keyboardType="email-address" autoComplete="email" tall={!wide} testID="login-email-input" />
      <TradeInput label="Password" value={password} onChangeText={(v) => { setPassword(v); setError(null); }} secureTextEntry
        returnKeyType="go" onSubmitEditing={signIn} tall={!wide} testID="login-password-input" />
      {error || notice ? <Text style={{ color: c.tradeDanger }} testID="login-error">{error || notice}</Text> : null}
      <PrimaryButton label="Sign in" onPress={signIn} loading={busy} testID="login-submit-button" style={{ minHeight: wide ? 48 : 52 }} />
      {passkeysAvailable() ? <SecondaryButton label={wide ? "Sign in with a passkey" : "Use Face ID / passkey"} onPress={passkey} disabled={busy} testID="login-passkey-button" style={{ minHeight: wide ? 48 : 52 }} /> : null}
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <GhostButton label="Forgot password?" onPress={() => router.push("/(auth)/forgot-password")} testID="login-forgot-password-link" />
        <GhostButton label={wide ? "Request dealer access" : "Request access"} onPress={() => router.push("/(auth)/register")} testID="login-request-account-link" />
      </View>
    </>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={["top", "bottom"]} testID={wide ? "trade-signin-desktop" : "trade-signin-phone"}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={wide
          ? { flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 64, paddingVertical: 56, paddingHorizontal: 72 }
          : { flexGrow: 1, justifyContent: "center", gap: 14, paddingHorizontal: 20, paddingVertical: 28 }}>
          {wide ? (
            <>
              <View style={{ flex: 1, gap: 18 }}>
                <TradeLogo height={40} />
                <Text style={s.eyebrow}>Dealer portal</Text>
                <Text style={{ fontSize: 64, lineHeight: 64, fontWeight: "800", color: c.text }}>{"Get cover.\nGive cover."}</Text>
                <Text style={[s.muted, { fontSize: 16, maxWidth: 440 }]}>Trade values and blind cover between verified South African dealerships.</Text>
              </View>
              <View style={[s.card, { width: 480, padding: 32, gap: 14, borderRadius: 14 }]}>
                <Text style={[s.h2, { marginBottom: 4 }]}>{second ? "Verify it's you" : "Sign in"}</Text>
                {form}
              </View>
            </>
          ) : (
            <>
              <TradeLogo height={30} />
              <Text style={{ fontSize: 40, lineHeight: 40, fontWeight: "800", color: c.text, marginTop: 6, marginBottom: 10 }}>{"Get cover.\nGive cover."}</Text>
              {form}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
