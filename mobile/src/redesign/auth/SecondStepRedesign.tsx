/**
 * Sign-in step two in the redesign's look (#396): the same steps, copy and test IDs as SecondStepForm (whose
 * useSecondStep does the work), drawn with the sign-in card's fields, buttons and links.
 */
import React from "react";
import { ActivityIndicator, Linking, Platform, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { SvgXml } from "react-native-svg";

import type { SecondStep } from "@/src/context/AuthContext";
import { useSecondStep } from "@/src/features/auth/SecondStepForm";
import type { TotpSetup } from "@/src/features/auth/mfaUi";
import { body, mono } from "../fonts";
import { radius, useTokens, type Tokens } from "../tokens";
import { Btn, Field } from "../ui";
import { Labelled, TextLink } from "./parts";

const textStyle = (t: Tokens) => [body(400), { fontSize: 14, lineHeight: 21.7, color: t.text }];
const subStyle = (t: Tokens) => [body(400), { fontSize: 13, lineHeight: 20.15, color: t.muted }];
const monoStyle = (t: Tokens) => [mono, { fontSize: 15, letterSpacing: 1, color: t.text }];
const boxStyle = (t: Tokens) => ({ borderWidth: 1, borderColor: t.divider, borderRadius: radius.input, padding: 14, gap: 8 });

function SetupBlock({ setup }: { setup: TotpSetup }) {
  const t = useTokens();
  const grouped = setup.secret.match(/.{1,4}/g)?.join(" ") ?? setup.secret;
  return (
    <View style={boxStyle(t)}>
      {setup.qr_svg ? (
        <View style={{ alignItems: "center", gap: 6 }}>
          <Text style={subStyle(t)}>Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…):</Text>
          <View testID="totp-qr" accessibilityLabel="QR code for your authenticator app"
            style={{ backgroundColor: "#fff", padding: 8, borderRadius: 8 }}>
            <SvgXml xml={setup.qr_svg.replace(/ class="[^"]*"/g, "")} width={180} height={180} />
          </View>
        </View>
      ) : null}
      <Text style={subStyle(t)}>
        {setup.qr_svg ? "Or add an account with this key:" : "In an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…) add an account with this key:"}
      </Text>
      <Text style={monoStyle(t)} selectable testID="totp-secret">{grouped}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <TextLink size={13} label="Copy key" onPress={() => Clipboard.setStringAsync(setup.secret)} />
        {Platform.OS !== "web" ? (
          <TextLink size={13} label="Open in authenticator app" onPress={() => Linking.openURL(setup.otpauth_uri).catch(() => undefined)} />
        ) : (
          <TextLink size={13} label="Copy set-up link" onPress={() => Clipboard.setStringAsync(setup.otpauth_uri)} />
        )}
      </View>
    </View>
  );
}

export function SecondStepRedesign({ step, phone, onCancel, onDone }: {
  step: SecondStep; phone: boolean; onCancel: () => void; onDone: () => void;
}) {
  const t = useTokens();
  const { code, changeCode, busy, error, setup, session, submit, savedCodes, cancel } = useSecondStep(step, onDone, onCancel);
  const btnHeight = { minHeight: phone ? 52 : 48 };

  if (session) {
    const codes: string[] = session.recovery_codes;
    return (
      <View style={{ gap: 14 }} testID="recovery-codes">
        <Text style={textStyle(t)}>Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone.</Text>
        <Text style={subStyle(t)}>{"They won't be shown again."}</Text>
        <View style={boxStyle(t)}>
          {codes.map((c) => <Text key={c} style={monoStyle(t)} selectable>{c}</Text>)}
        </View>
        <View style={{ alignItems: "flex-start" }}>
          <TextLink label="Copy all" onPress={() => Clipboard.setStringAsync(codes.join("\n"))} />
        </View>
        {error ? <Text accessibilityRole="alert" style={[body(400), { fontSize: 13, color: t.danger }]} testID="mfa-error">{error}</Text> : null}
        <Btn kind="primary" size={17} onPress={savedCodes} disabled={busy} style={btnHeight} testID="recovery-codes-done"
          accessibilityLabel="I've saved them" label={busy ? <ActivityIndicator color={t.onAccent} /> : "I've saved them"} />
      </View>
    );
  }

  return (
    <View style={{ gap: 14 }} testID="second-step">
      {step.method === "enrol" ? (
        <>
          <Text style={textStyle(t)}>Your account needs a second sign-in step. Set up an authenticator app to continue.</Text>
          {setup ? <SetupBlock setup={setup} /> : !error ? <ActivityIndicator color={t.text} /> : null}
          <Text style={subStyle(t)}>Then enter the 6-digit code it shows.</Text>
        </>
      ) : (
        <Text style={textStyle(t)}>Enter the 6-digit code from your authenticator app, or one of your recovery codes.</Text>
      )}
      <Labelled label="Code">
        <Field value={code} onChangeText={changeCode} onSubmitEditing={submit} placeholder="123456"
          accessibilityLabel="Authenticator or recovery code" autoCapitalize="none" autoCorrect={false}
          autoComplete="one-time-code" textContentType="oneTimeCode" returnKeyType="go" maxLength={24}
          style={{ minHeight: phone ? 48 : 44, borderRadius: radius.input, fontSize: 18, letterSpacing: 2 }} testID="mfa-code-input" />
      </Labelled>
      {error ? <Text accessibilityRole="alert" style={[body(400), { fontSize: 13, color: t.danger }]} testID="mfa-error">{error}</Text> : null}
      <Btn kind="primary" size={17} onPress={submit} disabled={busy} style={btnHeight} testID="mfa-submit"
        accessibilityLabel="Verify" label={busy ? <ActivityIndicator color={t.onAccent} /> : "Verify"} />
      <View style={{ alignItems: "flex-start" }}>
        <TextLink label="Back to sign in" onPress={cancel} testID="mfa-back" />
      </View>
    </View>
  );
}
