/** Profile → Sign-in security: your passkeys (named when added on web, listed, removed) and your authenticator app
 *  (set up, recovery codes shown once, remove). The server refuses removing an admin's or manager's last factor,
 *  asks to confirm it's you first when the last sign-in was a while ago (428: StepUpPrompt, then the change is
 *  retried), and ends every other session after a change: this device keeps going with the token it returns. */
import { sastDay, sastLocaleString } from "@/src/utils/sast";
import { useCallback, useEffect, useMemo, useState } from "react";
import { View, Text, TextInput, StyleSheet } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { apiFetch, keepSession as keepToken } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { spacing, radius, fonts } from "@/src/theme";
import type { Palette } from "@/src/theme/ThemeContext";
import { createPasskey, passkeyCancelled, passkeysAvailable } from "@/src/utils/webauthn";
import { preferPasskey } from "@/src/features/auth/passkeyPreference";
import { CodeField, makeMfaStyles, RecoveryCodes, TotpSetupBlock, type TotpSetup } from "@/src/features/auth/mfaUi";
import StepUpPrompt from "./StepUpPrompt";

type SignIn = { id: string; label: string; started_at: number; renewed_at: number | null; current: boolean };
type DevicePage = { devices: SignIn[]; more: boolean };
const timeOf = (seconds: number) => sastLocaleString(seconds * 1000, "en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
type Passkey = { id: string; name: string; created_at: string; last_used_at: string | null };
type Status = { required: boolean; totp: boolean; recovery_codes_left: number; passkeys: number };

const fetchSettings = (generation = authGeneration()) =>
  Promise.all([apiFetch("/api/auth/mfa", { generation }), apiFetch("/api/auth/passkeys", { generation })]);
/** One thing done here: `send` is the request (asked again after a "confirm it's you"), `keep` takes its answer, and `done`
 *  is what to say. Only a step with `done` changed something, so only it reads the settings again. `asked` is the session
 *  the whole step belongs to: none of its requests goes out under another one. `renews`: `keep` stores the new session the
 *  answer carries, which is the one change of session this step makes itself. */
type Step = { send: (asked: number) => Promise<any>; keep?: (data: any) => void | Promise<void>; renews?: boolean; done?: [string, string?] };

/** A change that ended the other sessions returns this device's new one. */
// The person's own renewed session (none in cookie mode: the server set it).
const keepSession = (data: any) => keepToken(data?.token, { samePerson: true });

export default function SecuritySection({ colors, openDevices = false }: { colors: Palette; openDevices?: boolean }) {
  const s = useMemo(() => ({ ...makeMfaStyles(colors), ...makeStyles(colors) }), [colors]);
  const { user } = useAuth();
  const [status, setStatus] = useState<Status | null>(null);
  const [keys, setKeys] = useState<Passkey[]>([]);
  const [devices, setDevices] = useState<DevicePage | null>(null);
  const [name, setName] = useState("");
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null); // the remove button tapped once
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState<Step | null>(null); // waiting for "confirm it's you"

  const [stale, setStale] = useState(false); // a change was saved, but the settings could not be read again

  const show = useCallback(([st, pk]: any[]) => {
    setStatus(st);
    setKeys(pk.passkeys || []);
  }, []);
  useEffect(() => {
    const generation = authGeneration();
    let active = true;
    fetchSettings(generation).then(settings => {
      if (active && generation === authGeneration()) show(settings);
    }, (e) => {
      if (active && generation === authGeneration()) setError(e?.message || "Couldn't load your sign-in settings.");
    });
    if (openDevices) {
      apiFetch("/api/auth/devices?offset=0", { generation }).then(page => {
        if (active && generation === authGeneration()) setDevices(page);
      }, (e) => {
        if (active && generation === authGeneration()) setError(e?.message || "Couldn't load your devices.");
      });
    }
    return () => { active = false; };
  }, [openDevices, show]);

  /** Reads only, so it can be asked again without repeating the change. */
  const refresh = async () => {
    const asked = authGeneration();
    try {
      const settings = await fetchSettings(asked);
      if (asked !== authGeneration()) { setStale(true); return; } // another session now: offer to read again (signed out, this is gone)
      show(settings);
      setDevices(null); // A factor change can end every other sign-in.
      setStale(false);
    } catch {
      setStale(true);
    }
  };
  const reload = async () => {
    setBusy(true);
    await refresh();
    setBusy(false);
  };

  const act = async (step: Step) => {
    const asked = authGeneration();
    setBusy(true);
    setError(null);
    try {
      try {
        const data = await step.send(asked);
        if (asked !== authGeneration()) return; // signed out or switched meanwhile: the answer is not for whoever is here now
        await step.keep?.(data);
      } catch (e: any) {
        if (asked !== authGeneration()) return; // a late refusal neither asks nor tells whoever is here now
        if (e?.status === 428) setRetry(step);
        else if (!passkeyCancelled(e)) setError(e?.message || "Something went wrong.");
        return;
      }
      if (!step.done || authGeneration() !== asked + (step.renews ? 1 : 0)) return; // (keepSession moves it by exactly one)
      toast.success(step.done[0], step.done[1]);
      await refresh();
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  };

  const readDevices = async (generation: number, offset = 0) => {
    try {
      const page: DevicePage = await apiFetch(`/api/auth/devices?offset=${offset}`, { generation });
      if (generation !== authGeneration()) return;
      setDevices(previous => {
        if (!offset || !previous) return page;
        const rows = new Map(previous.devices.map(d => [d.id, d]));
        page.devices.forEach(d => rows.set(d.id, d));
        return { devices: [...rows.values()], more: page.more };
      });
    } catch (e: any) {
      if (generation === authGeneration()) {
        setDevices(null);
        setError(e?.message || "Couldn't load your devices.");
      }
    }
  };
  const loadDevices = (offset = 0) => act({ send: generation => readDevices(generation, offset) });

  const endDevice = (id: string) => {
    if (confirming !== id) { setConfirming(id); return; }
    void act({
      send: generation => apiFetch(`/api/auth/devices/${id}`, { method: "DELETE", generation }),
      keep: async () => {
        toast.success("Device signed out");
        setDevices(null);
        await readDevices(authGeneration());
      },
    });
  };

  const addPasskey = () => act({
    send: async (generation) => {
      const { challenge_id, options } = await apiFetch("/api/auth/passkeys/register/options", { method: "POST", generation });
      if (generation !== authGeneration()) return; // no prompt for a session that is gone
      const credential = await createPasskey(options);
      if (generation !== authGeneration()) return; // the prompt can stay open for minutes
      return apiFetch("/api/auth/passkeys/register/verify", {
        method: "POST", generation, body: JSON.stringify({ challenge_id, credential, name: name.trim() }),
      });
    },
    keep: () => { preferPasskey(true); setName(""); },
    done: ["Passkey added", "You can now sign in with it."],
  });

  const remove = (key: string, path: string) =>
    confirming === key
      ? act({
          send: (generation) => apiFetch(path, { method: "DELETE", generation }),
          keep: (data) => {
            // Passkeys can sync. Without saving credential IDs we can't tell which one was used here.
            if (path.startsWith("/api/auth/passkeys/")) preferPasskey(false);
            return keepSession(data);
          },
          renews: true, done: ["Sign-in method removed"],
        })
      : setConfirming(key);

  const confirmTotp = () => act({
    send: (generation) => apiFetch("/api/auth/mfa/totp/confirm", { method: "POST", generation, body: JSON.stringify({ code: code.trim() }) }),
    renews: true,
    keep: async (data) => {
      await keepSession(data);
      setSetup(null);
      setCode("");
      setCodes(data.recovery_codes);
    },
    done: ["Authenticator app confirmed", "Keep your recovery codes somewhere safe."],
  });

  if (!status) {
    return (
      <View style={s.section}>
        <Text style={s.title}>Sign-in security</Text>
        {error ? <Text style={s.error}>{error}</Text> : <TradeAppLoading color={colors.textSecondary} />}
      </View>
    );
  }

  return (
    <View style={s.section} testID="security-section">
      <Text style={s.title}>Sign-in security</Text>
      {status.required ? (
        <Text style={s.sub}>Your account needs a passkey or an authenticator app. Keep at least one.</Text>
      ) : null}
      {retry ? (
        <StepUpPrompt
          totp={status.totp}
          passkeys={status.passkeys}
          userId={user?.id}
          colors={colors}
          onCancel={() => setRetry(null)}
          onDone={() => { const step = retry; setRetry(null); if (step) void act(step); }}
        />
      ) : null}

      {stale ? (
        <View style={s.item} testID="security-stale">
          <Text style={[s.text, { flex: 1 }]}>Your change was saved, but this list may be out of date.</Text>
          <TouchableOpacity testID="security-reload" onPress={reload} disabled={busy}>
            <Text style={s.link}>Reload</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <View style={s.item}>
        <Text style={[s.heading, { flex: 1 }]}>Signed-in devices</Text>
        <TouchableOpacity testID="show-devices" onPress={() => loadDevices()} disabled={busy || stale || !!retry}>
          <Text style={s.link}>{devices ? "Refresh" : "View"}</Text>
        </TouchableOpacity>
      </View>
      {devices ? (
        <>
          <Text style={s.sub}>Each sign-in is listed separately. Device names are estimates. Times are in SAST.</Text>
          {devices.devices.map(device => (
            <View key={device.id} style={s.item}>
              <View style={{ flex: 1 }}>
                <Text style={s.text}>{device.label}{device.current ? " · This session" : ""}</Text>
                <Text style={s.sub}>Signed in {timeOf(device.started_at)}</Text>
                {device.renewed_at ? <Text style={s.sub}>Renewed {timeOf(device.renewed_at)}</Text> : null}
              </View>
              {!device.current ? (
                <TouchableOpacity testID={`end-device-${device.id}`} onPress={() => endDevice(device.id)}
                  accessibilityLabel={`${confirming === device.id ? "Confirm sign out" : "Sign out"} ${device.label}, ${timeOf(device.started_at)}`}
                  disabled={busy || stale || !!retry}>
                  <Text style={[s.link, { color: colors.danger }]}>{confirming === device.id ? "Tap to confirm" : "Sign out"}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ))}
          {devices.more ? (
            <TouchableOpacity onPress={() => loadDevices(devices.devices.length)} disabled={busy || stale || !!retry}>
              <Text style={s.link}>Show more devices</Text>
            </TouchableOpacity>
          ) : null}
        </>
      ) : null}
      <Text style={s.heading}>Passkeys</Text>
      {keys.length === 0 ? <Text style={s.sub}>No passkeys yet.</Text> : null}
      {keys.map((k) => (
        <View key={k.id} style={s.item}>
          <View style={{ flex: 1 }}>
            <Text style={s.text}>{k.name}</Text>
            <Text style={s.sub}>
              Added {sastDay(k.created_at)}{k.last_used_at ? ` · last used ${sastDay(k.last_used_at)}` : ""}
            </Text>
          </View>
          <TouchableOpacity onPress={() => remove(k.id, `/api/auth/passkeys/${k.id}`)} disabled={busy || stale}>
            <Text style={[s.link, { color: colors.danger }]}>{confirming === k.id ? "Tap to confirm" : "Remove"}</Text>
          </TouchableOpacity>
        </View>
      ))}
      {passkeysAvailable() ? (
        <View style={s.rowWide}>
          <TextInput
            style={[s.nameInput]}
            value={name}
            onChangeText={setName}
            placeholder="Name, e.g. Work laptop"
            placeholderTextColor={colors.textDisabled}
            maxLength={60}
          />
          <TouchableOpacity testID="add-passkey" style={[s.btn, s.smallBtn]} onPress={addPasskey} disabled={busy}>
            <Text style={s.btnText}>Add passkey</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <Text style={s.sub}>Add passkeys from TradeApp on the web.</Text>
      )}

      <Text style={s.heading}>Authenticator app</Text>
      {codes ? (
        <RecoveryCodes codes={codes} colors={colors} onDone={() => setCodes(null)} />
      ) : setup ? (
        <View style={{ gap: spacing.sm }}>
          <TotpSetupBlock setup={setup} colors={colors} />
          <Text style={s.sub}>Enter the 6-digit code it shows.</Text>
          <CodeField value={code} onChange={setCode} onSubmit={confirmTotp} colors={colors} />
          <View style={s.row}>
            <TouchableOpacity testID="totp-confirm" style={[s.btn, s.smallBtn]} onPress={confirmTotp} disabled={busy}>
              <Text style={s.btnText}>Confirm</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setSetup(null)}>
              <Text style={s.link}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <View style={s.item}>
          <Text style={[s.text, { flex: 1 }]}>
            {status.totp ? `Set up · ${status.recovery_codes_left} recovery codes left. Replace gives you new codes.` : "Not set up"}
          </Text>
          <TouchableOpacity
            testID="totp-setup"
            disabled={busy || stale}
            onPress={() => act({ send: (generation) => apiFetch("/api/auth/mfa/totp/setup", { method: "POST", generation }), keep: setSetup })}
          >
            <Text style={s.link}>{status.totp ? "Replace" : "Set up"}</Text>
          </TouchableOpacity>
          {status.totp ? (
            <TouchableOpacity onPress={() => remove("totp", "/api/auth/mfa/totp")} disabled={busy || stale}>
              <Text style={[s.link, { color: colors.danger }]}>{confirming === "totp" ? "Tap to confirm" : "Remove"}</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      )}
      {error ? <Text style={s.error} testID="security-error">{error}</Text> : null}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    section: {
      backgroundColor: c.card, borderRadius: radius.lg, padding: spacing.lg, marginBottom: spacing.md,
      borderWidth: 1, borderColor: c.border, gap: spacing.sm,
    },
    title: { color: c.text, fontSize: 16, fontWeight: "700", fontFamily: fonts.heading },
    heading: { color: c.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 1, textTransform: "uppercase", marginTop: spacing.sm },
    item: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: 6 },
    rowWide: { flexDirection: "row", alignItems: "center", gap: spacing.sm, flexWrap: "wrap" },
    nameInput: {
      flex: 1, minWidth: 160, backgroundColor: c.inputBg, borderWidth: 1, borderColor: c.border, borderRadius: radius.md,
      paddingHorizontal: spacing.md, paddingVertical: 10, color: c.text, fontSize: 14,
    },
    smallBtn: { paddingHorizontal: spacing.md, paddingVertical: 10 },
  });
