/** Pieces shared by the sign-in code step and the security settings: the authenticator-app set-up details, the
 *  code field, and the one-time display of recovery codes. */
import { useMemo } from "react";
import { View, Text, TextInput, StyleSheet, Platform, Linking } from "react-native";
import * as Clipboard from "expo-clipboard";
import Svg, { Path } from "react-native-svg";
import { qrGeometry } from "./qrGeometry";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { spacing, radius } from "@/src/theme";
import type { Palette } from "@/src/theme/ThemeContext";
import { reportCaughtWithoutDetail } from "@/src/utils/reportError";

export type TotpSetup = { secret: string; otpauth_uri: string; qr_svg?: string };

export function SetupQr({ geometry }: { geometry: NonNullable<ReturnType<typeof qrGeometry>> }) {
  return (
    <Svg viewBox={geometry.viewBox} width={180} height={180}>
      <Path d={geometry.d} stroke="#000" strokeWidth={1} fill="none" />
    </Svg>
  );
}

export const makeMfaStyles = (c: Palette) =>
  StyleSheet.create({
    text: { color: c.text, fontSize: 14, lineHeight: 20 },
    sub: { color: c.textSecondary, fontSize: 13, lineHeight: 18 },
    mono: { color: c.text, fontSize: 15, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", letterSpacing: 1 },
    box: { borderWidth: 1, borderColor: c.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
    input: {
      backgroundColor: c.inputBg, borderWidth: 1, borderColor: c.border, borderRadius: radius.md,
      paddingHorizontal: spacing.md, paddingVertical: 12, color: c.text, fontSize: 18, letterSpacing: 2, minHeight: 48,
    },
    btn: { backgroundColor: c.primary, borderRadius: radius.md, paddingVertical: 14, alignItems: "center" },
    btnText: { color: c.onPrimary, fontWeight: "800", fontSize: 14 },
    link: { color: c.text, fontWeight: "700", fontSize: 13, textDecorationLine: "underline" },
    error: { color: c.danger, fontSize: 13 },
    row: { flexDirection: "row", alignItems: "center", gap: spacing.md, flexWrap: "wrap" },
  });

export function TotpSetupBlock({ setup, colors }: { setup: TotpSetup; colors: Palette }) {
  const s = useMemo(() => makeMfaStyles(colors), [colors]);
  const qr = useMemo(() => qrGeometry(setup.qr_svg), [setup.qr_svg]);
  const grouped = setup.secret.match(/.{1,4}/g)?.join(" ") ?? setup.secret;
  return (
    <View style={s.box}>
      {qr ? (
        <View style={{ alignItems: "center", gap: 6 }}>
          <Text style={s.sub}>Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…):</Text>
          <View testID="totp-qr" accessibilityLabel="QR code for your authenticator app"
            style={{ backgroundColor: "#fff", padding: 8, borderRadius: 8 }}>
            <SetupQr geometry={qr} />
          </View>
        </View>
      ) : null}
      <Text style={s.sub}>
        {qr ? "Or add an account with this key:" : "In an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…) add an account with this key:"}
      </Text>
      <Text style={s.mono} selectable testID="totp-secret">{grouped}</Text>
      <View style={s.row}>
        <TouchableOpacity onPress={() => Clipboard.setStringAsync(setup.secret)}>
          <Text style={s.link}>Copy key</Text>
        </TouchableOpacity>
        {Platform.OS !== "web" ? (
          <TouchableOpacity onPress={() => Linking.openURL(setup.otpauth_uri).catch(reportCaughtWithoutDetail("open the authenticator app"))}>
            <Text style={s.link}>Open in authenticator app</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity onPress={() => Clipboard.setStringAsync(setup.otpauth_uri)}>
            <Text style={s.link}>Copy set-up link</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

export function CodeField({ value, onChange, onSubmit, colors }: {
  value: string; onChange: (v: string) => void; onSubmit: () => void; colors: Palette;
}) {
  const s = useMemo(() => makeMfaStyles(colors), [colors]);
  return (
    <TextInput
      testID="mfa-code-input"
      style={s.input}
      value={value}
      onChangeText={onChange}
      onSubmitEditing={onSubmit}
      placeholder="123456"
      placeholderTextColor={colors.textDisabled}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="one-time-code"
      textContentType="oneTimeCode"
      returnKeyType="go"
      maxLength={24}
    />
  );
}

export function RecoveryCodes({ codes, onDone, colors }: { codes: string[]; onDone: () => void; colors: Palette }) {
  const s = useMemo(() => makeMfaStyles(colors), [colors]);
  return (
    <View style={{ gap: spacing.sm }} testID="recovery-codes">
      <Text style={s.text}>Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone.</Text>
      <Text style={s.sub}>{"They won't be shown again."}</Text>
      <View style={s.box}>
        {codes.map((c) => (
          <Text key={c} style={s.mono} selectable>{c}</Text>
        ))}
      </View>
      <TouchableOpacity onPress={() => Clipboard.setStringAsync(codes.join("\n"))}>
        <Text style={s.link}>Copy all</Text>
      </TouchableOpacity>
      <TouchableOpacity testID="recovery-codes-done" style={s.btn} onPress={onDone}>
        <Text style={s.btnText}>{"I've saved them"}</Text>
      </TouchableOpacity>
    </View>
  );
}
