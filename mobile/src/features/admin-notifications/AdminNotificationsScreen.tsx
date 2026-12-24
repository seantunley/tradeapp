/**
 * Cockpit > Notifications (#866): the email and SMS settings and the delivery log, built from the mockups in
 * docs/design/notifications-mockups (admin-notifications.html) over the stage 1 admin API.
 *
 * - Channels and providers: switch email and SMS on or off, install the outgoing mail server and BulkSMS settings
 *   (checked before they are saved, sealed on the server, never shown again), check the connection, send a test to
 *   your own address or number, switch between the cockpit and Railway settings, and pause all sending.
 * - Delivery log: every message with its status, and the history of the one you open.
 *
 * Every change is confirmed and needs a recent passkey or authenticator sign-in; the server compares the settings
 * revision, so a change made from an old copy is refused (409) and the page reloads.
 *
 * - Templates (#1130): the wording of each message, previewed, tested on yourself and published (TemplatesTab).
 *
 * Not built yet, so not shown: the overview figures, limits and a retry for dead messages (later stages).
 *
 * Speed and cost: one settings read when the screen opens (a single small row) and a reload only after a change. The
 * delivery log is read only while its tab is open. Nothing is polled.
 */
import React, { useCallback, useRef, useState } from "react";
import { Text, View } from "react-native";
import BellRing from "lucide-react-native/icons/bell-ring";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { AdminPage, Button, Card, EmptyState, PageHeader, Tabs, useAdminUi } from "@/src/features/admin-shell/ui";
import {
  BASE, CHANNEL_NAME, PROVIDER_NAME, errorText, isEmail, providerFor, requestId, send, type Channel, type Provider, type SettingsView,
} from "./api";
import { ChannelsTab, type ChannelActions } from "./ChannelsTab";
import { DeliveryLogTab } from "./DeliveryLogTab";
import { TemplatesTab } from "./TemplatesTab";
import { ProviderSheet } from "./ProviderSheet";

type Tab = "channels" | "templates" | "log";
type Ask = { title: string; message: string; confirmLabel: string; run: () => Promise<void> };

const NOTE = "Changes need a passkey or authenticator code used in the last few minutes.";
const OUT_OF_DATE = "Another admin changed these settings since this page read them. "
  + "Load the current settings before changing anything.";

export default function AdminNotificationsScreen() {
  const { c } = useAdminUi();
  const [tab, setTab] = useState<Tab>("channels");
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // A save was refused as made from an old copy (409) and no read has worked since: provider settings can't be saved.
  const [outdated, setOutdated] = useState(false);
  const stale = useRef(false); // the same, for a confirm dialog opened before it changed
  const [reloading, setReloading] = useState(false);
  const [sheet, setSheet] = useState<Provider | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [testing, setTesting] = useState<Provider | null>(null);
  const [checking, setChecking] = useState<Provider | null>(null);
  const loads = useRef(0);

  /** Reads the settings again. True only when this read's answer is now on screen (the panel relies on it after a 409). */
  const load = useCallback(async (): Promise<boolean> => {
    const n = ++loads.current;
    try {
      const s = (await apiFetch(`${BASE}/settings`)) as SettingsView;
      if (n !== loads.current) return false;
      setSettings(s);
      stale.current = false;
      setOutdated(false);
      setLoadError(null);
      return true;
    } catch (e) {
      if (n === loads.current) setLoadError(errorText(e));
      return false;
    }
  }, []);
  // The first read: state is set only when the answer arrives (useLoadOnOpen).
  const firstRead = useCallback(() => apiFetch(`${BASE}/settings`) as Promise<SettingsView>, []);
  useLoadOnOpen(firstRead, {
    apply: (s) => { if (loads.current === 0) { setSettings(s); setLoadError(null); } },
    fail: (e) => { if (loads.current === 0) setLoadError(errorText(e)); },
  });

  /** Any write refused as made from an old copy (409): the copy is out of date until a read works, then read again. */
  const markStale = useCallback(() => { stale.current = true; setOutdated(true); return load(); }, [load]);

  /** A confirmed change: a refusal stays in the dialog; a stale copy (409) marks the settings out of date and reads
   * them again. While they are out of date nothing is sent: the dialog says to load the current settings first. */
  const confirm = useCallback((title: string, message: string, confirmLabel: string, run: () => Promise<SettingsView>, done: string) =>
    setAsk({
      title, message, confirmLabel,
      run: async () => {
        if (stale.current) throw new Error(OUT_OF_DATE);
        try {
          setSettings(await run());
          toast.success(done);
        } catch (e) {
          if ((e as { status?: number })?.status === 409) void markStale();
          throw Object.assign(new Error(errorText(e)), { status: (e as { status?: number })?.status, data: (e as { data?: unknown })?.data });
        }
      },
    }), [markStale]);

  const actions: ChannelActions = {
    testing,
    checking,
    toggleChannel: (channel: Channel, on: boolean) => {
      if (!settings) return;
      const name = CHANNEL_NAME[channel];
      confirm(on ? `Switch ${name.toLowerCase()} on?` : `Switch ${name.toLowerCase()} off?`,
        on ? `${name} messages start going out through ${PROVIDER_NAME[providerFor(settings, channel)].replace("Outgoing", "your outgoing")}.`
          : `Optional ${name.toLowerCase()} messages wait until it is switched on again. Test messages still go out.`,
        on ? "Switch on" : "Switch off",
        () => send("/settings", "PATCH", { revision: settings.revision, channels: { [channel]: on } }),
        `${name} switched ${on ? "on" : "off"}.`);
    },
    setPaused: (paused: boolean) => {
      if (!settings) return;
      confirm(paused ? "Pause all sending?" : "Resume sending?",
        paused ? "No email or SMS goes out until you resume. Messages wait, and those that expire meanwhile are not sent."
          : "Waiting messages go out now, in the order they were queued.",
        paused ? "Pause sending" : "Resume",
        () => send("/settings", "PATCH", { revision: settings.revision, dispatch_paused: paused }),
        paused ? "Sending paused." : "Sending resumed.");
    },
    useSource: (provider: Provider, source: "cockpit" | "environment") => {
      if (!settings) return;
      const name = PROVIDER_NAME[provider].toLowerCase();
      confirm(source === "environment" ? "Use the Railway settings?" : "Use the cockpit settings?",
        source === "environment"
          ? `The ${name} settings from Railway are used instead of the ones installed here. Check the connection afterwards.`
          : `The ${name} settings installed here are used instead of the Railway ones. Check the connection afterwards.`,
        "Switch",
        () => send("/settings", "PATCH", { revision: settings.revision, sources: { [provider]: source } }),
        source === "environment" ? "Now using the Railway settings." : "Now using the cockpit settings.");
    },
    useProvider: (provider: Provider) => {
      if (!settings) return;
      const p = settings.providers[provider];
      const ready = p?.state === "ok" && p.health.state === "ok";
      confirm(`Send email through ${PROVIDER_NAME[provider].replace("Outgoing", "the outgoing")}?`,
        `${ready ? "" : "Its connection has not passed a check yet. "}Email, including messages already waiting, goes through ${PROVIDER_NAME[provider].replace("Outgoing", "the outgoing")} instead. There is no automatic switch back if it fails.`,
        "Switch provider",
        () => send("/settings", "PATCH", { revision: settings.revision, email_provider: provider }),
        `Email now goes through ${PROVIDER_NAME[provider].replace("Outgoing", "the outgoing")}.`);
    },
    edit: (provider: Provider) => setSheet(provider),
    check: (provider: Provider) => {
      confirm("Check the connection?", `Signs in to the ${PROVIDER_NAME[provider].toLowerCase()} without sending anything. If it passes, waiting messages go out.`,
        "Check connection", async () => {
          setChecking(provider);
          try { return (await send(`/providers/${provider}/check`, "POST")) as SettingsView; } catch (e) {
            // The check failed and the server keeps that result: read it, so an older pass is not left on screen.
            if ((e as { status?: number })?.status === 422) void load();
            throw e;
          } finally { setChecking(null); }
        }, "Connection checked.");
    },
    test: (provider: Provider) => {
      const id = requestId(); // one per dialog: a second click on Send is the same message
      const email = isEmail(provider);
      setAsk({
        title: email ? "Send a test email?" : "Send a test SMS?",
        message: email ? `One test email goes to your own address through ${provider === "postmark" ? "Postmark" : "the outgoing mail server"}. Five tests an hour at most.`
          : "One test SMS goes to the mobile number on your profile through BulkSMS. Five tests an hour at most.",
        confirmLabel: "Send test",
        run: async () => {
          setTesting(provider);
          try {
            await send(`/providers/${provider}/test`, "POST", { request_id: id });
            toast.success("Test queued", "Its result shows in the delivery log.");
          } catch (e) {
            throw Object.assign(new Error(errorText(e)), { status: (e as { status?: number })?.status, data: (e as { data?: unknown })?.data });
          } finally {
            setTesting(null);
          }
        },
      });
    },
  };

  const remove = (provider: Provider) => {
    if (!settings) return;
    const secret = provider === "postmark" ? "server token" : provider === "smtp" ? "password" : "token secret";
    const channel: Channel = isEmail(provider) ? "email" : "sms";
    const inUse = providerFor(settings, channel) === provider;
    setSheet(null);
    confirm(`Remove the ${provider === "smtp" ? "mail server" : PROVIDER_NAME[provider]} settings?`,
      (inUse ? `${CHANNEL_NAME[channel]} is switched off and pauses until settings are installed again. `
        : `${CHANNEL_NAME[channel]} keeps going through ${PROVIDER_NAME[providerFor(settings, channel)].replace("Outgoing", "the outgoing")}. `)
        + `The stored ${secret} is deleted.`,
      "Remove settings",
      () => send(`/providers/${provider}/credentials?revision=${settings.revision}`, "DELETE"),
      "Settings removed.");
  };

  if (!settings) {
    return (
      <AdminPage scroll testID="admin-notifications">
        <PageHeader title="Notifications" />
        <Card>
          <EmptyState icon={BellRing} title={loadError ? "Couldn't load the notification settings" : "Loading…"}
            detail={loadError || undefined} action={loadError ? <Button label="Try again" onPress={() => void load()} /> : undefined} />
        </Card>
      </AdminPage>
    );
  }

  return (
    <AdminPage scroll testID="admin-notifications">
      <PageHeader title="Notifications"
        description="Track email and SMS delivery, manage providers and review messages that need attention."
        actions={<>
          <Button testID="notifications-manage" label="Manage providers" onPress={() => setTab("channels")} />
          <Button testID="notifications-review" variant="primary" label="Review messages" onPress={() => setTab("log")} />
        </>} />
      <Tabs label="Notifications" value={tab} onChange={setTab} options={[
        { value: "channels", label: "Channels and providers", testID: "notifications-tab-channels" },
        { value: "templates", label: "Templates", testID: "notifications-tab-templates" },
        { value: "log", label: "Delivery log", testID: "notifications-tab-log" },
      ]} />
      {settings.dispatch_paused ? (
        <View testID="notifications-paused-banner" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10,
          paddingHorizontal: 16, paddingVertical: 14, backgroundColor: c.warnBg, borderWidth: 1, borderColor: c.warn,
          borderRadius: 10, marginBottom: 16 }}>
          <Text style={{ color: c.warn, fontSize: 14, fontWeight: "700" }}>Sending is paused</Text>
          <Text style={{ color: c.textSecondary, fontSize: 14, flex: 1, minWidth: 200 }}>No email or SMS goes out until an admin resumes it.</Text>
        </View>
      ) : null}
      {outdated ? (
        <View testID="notifications-outdated-banner" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10,
          paddingHorizontal: 16, paddingVertical: 12, backgroundColor: c.warnBg, borderWidth: 1, borderColor: c.warn,
          borderRadius: 10, marginBottom: 16 }}>
          <Text style={{ color: c.textSecondary, fontSize: 14, flex: 1, minWidth: 200 }}>{OUT_OF_DATE}</Text>
          <Button testID="notifications-outdated-reload" label="Load current settings" loading={reloading}
            onPress={() => { setReloading(true); void load().then((ok) => { if (!ok) toast.error("Couldn't load the current settings. Try again."); }).finally(() => setReloading(false)); }} />
        </View>
      ) : null}
      {tab === "channels" ? <ChannelsTab settings={settings} actions={actions} />
        : tab === "templates" ? <TemplatesTab ask={setAsk} /> : <DeliveryLogTab />}
      <ProviderSheet provider={sheet} settings={settings} onClose={() => setSheet(null)} onRemove={remove} outdated={outdated}
        onStale={markStale}
        onSaved={(next, message) => { setSettings(next); setSheet(null); toast.success(message); }} />
      <ActionDialog visible={!!ask} title={ask?.title} message={ask?.message} confirmLabel={ask?.confirmLabel || "Confirm"}
        run={() => (ask ? ask.run() : Promise.resolve())} onClose={() => setAsk(null)} testPrefix="notifications" note={NOTE} />
    </AdminPage>
  );
}
