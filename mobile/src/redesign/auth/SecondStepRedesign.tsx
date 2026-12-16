/**
 * Sign-in step two in the Car Feed look (#396, #484): the same steps, copy and test IDs as SecondStepForm (whose
 * useSecondStep does the work), drawn with the sign-in form's fields, buttons and links. The code field's visible
 * label and its accessible name are both "Authenticator or recovery code".
 */
import React, { useMemo, useState } from "react";
import { Linking, Platform, Text, View } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import * as Clipboard from "expo-clipboard";

import type { SecondStep } from "@/src/context/AuthContext";
import { useSecondStep } from "@/src/features/auth/SecondStepForm";
import { SetupQr, type TotpSetup } from "@/src/features/auth/mfaUi";
import { qrGeometry } from "@/src/features/auth/qrGeometry";
import { heading, TYPE } from "../fonts";
import { C, radius } from "../tokens";
import { Btn, Field } from "../ui";
import { Labelled, TextLink } from "./parts";
import { reportCaughtWithoutDetail } from "@/src/utils/reportError";

const text = [TYPE.textMd, { color: C.white }];
const sub = [TYPE.textSm, { color: C.sand }];
const code = [heading(600), { fontSize: 18, lineHeight: 24, letterSpacing: 1.5, color: C.white }];
const box = { borderWidth: 1.5, borderColor: C.mist, backgroundColor: C.ink, borderRadius: radius.field, padding: 14, gap: 8 } as const;

function SetupBlock({ setup }: { setup: TotpSetup }) {
  const qr = useMemo(() => qrGeometry(setup.qr_svg), [setup.qr_svg]);
  const grouped = setup.secret.match(/.{1,4}/g)?.join(" ") ?? setup.secret;
  return (
    <View style={box}>
      {qr ? (
        <View style={{ alignItems: "flex-start", gap: 6 }}>
          <Text style={sub}>Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…):</Text>
          <View testID="totp-qr" accessibilityLabel="QR code for your authenticator app"
            style={{ backgroundColor: C.white, padding: 8, borderRadius: 8 }}>
            <SetupQr geometry={qr} />
          </View>
        </View>
      ) : null}
      <Text style={sub}>
        {qr ? "Or add an account with this key:" : "In an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…) add an account with this key:"}
      </Text>
      <Text style={code} selectable testID="totp-secret">{grouped}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <TextLink size={14} label="Copy key" onPress={() => Clipboard.setStringAsync(setup.secret)} />
        {Platform.OS !== "web" ? (
          <TextLink size={14} label="Open in authenticator app" onPress={() => Linking.openURL(setup.otpauth_uri).catch(reportCaughtWithoutDetail("open the authenticator app"))} />
        ) : (
          <TextLink size={14} label="Copy set-up link" onPress={() => Clipboard.setStringAsync(setup.otpauth_uri)} />
        )}
      </View>
    </View>
  );
}

export function SecondStepRedesign({ step, onCancel, onDone }: { step: SecondStep; phone?: boolean; onCancel: () => void; onDone: () => void }) {
  const { code: value, changeCode, busy, error, setup, session, submit, savedCodes, cancel } = useSecondStep(step, onDone, onCancel);
  const [copyResult, setCopyResult] = useState<"copied" | "failed" | null>(null);

  if (session) {
    const codes: string[] = session.recovery_codes;
    return (
      <View style={{ gap: 14 }} testID="recovery-codes">
        <Text style={text}>Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone.</Text>
        <Text style={sub}>{"They won't be shown again."}</Text>
        <View style={box}>
          {codes.map((c) => <Text key={c} style={code} selectable>{c}</Text>)}
        </View>
        <View style={{ alignItems: "flex-start" }}>
          <TextLink label="Copy all" onPress={async () => {
            setCopyResult(null);
            try { setCopyResult(await Clipboard.setStringAsync(codes.join("\n")) ? "copied" : "failed"); }
            catch { setCopyResult("failed"); }
          }} />
          {copyResult ? <Text role="status" style={sub}>{copyResult === "copied" ? "Codes copied" : "Select and copy the codes manually."}</Text> : null}
        </View>
        {error ? <Text accessibilityRole="alert" style={[TYPE.textSm, { color: C.red }]} testID="mfa-error">{error}</Text> : null}
        <Btn kind="primary" block onPress={savedCodes} disabled={busy} testID="recovery-codes-done"
          accessibilityLabel="I've saved them" label={busy ? <TradeAppLoading color={C.void} /> : "I've saved them"} />
      </View>
    );
  }

  return (
    <View style={{ gap: 14 }} testID="second-step">
      {step.method === "enrol" ? (
        <>
          <Text style={text}>Your account needs a second sign-in step. Set up an authenticator app to continue.</Text>
          {setup ? <SetupBlock setup={setup} /> : !error ? <TradeAppLoading color={C.white} style={{ alignSelf: "flex-start" }} /> : null}
          <Text style={sub}>Then enter the 6-digit code it shows.</Text>
        </>
      ) : (
        <Text style={text}>Enter the 6-digit code from your authenticator app, or one of your recovery codes.</Text>
      )}
      <Labelled label="Authenticator or recovery code">
        <Field value={value} onChangeText={changeCode} onSubmitEditing={submit} placeholder="123456"
          autoCapitalize="none" autoCorrect={false}
          autoComplete="one-time-code" textContentType="oneTimeCode" returnKeyType="go" maxLength={24}
          style={{ fontSize: 18, letterSpacing: 2 }} testID="mfa-code-input" />
      </Labelled>
      {error ? <Text accessibilityRole="alert" style={[TYPE.textSm, { color: C.red }]} testID="mfa-error">{error}</Text> : null}
      <Btn kind="primary" block onPress={submit} disabled={busy} testID="mfa-submit"
        accessibilityLabel="Verify" label={busy ? <TradeAppLoading color={C.void} /> : "Verify"} />
      <View style={{ alignItems: "flex-start" }}>
        <TextLink label="Back to sign in" onPress={cancel} testID="mfa-back" />
      </View>
    </View>
  );
}
