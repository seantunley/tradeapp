/**
 * The notification admin API's shapes (backend/notifications/admin.py, #866 stage 1) and the cockpit's wording for
 * them. Secrets are write-only: the settings view never carries a password or token secret, only whether one is set.
 */
import { apiFetch } from "@/src/api";
import type { Tone } from "@/src/features/admin-shell/ui";

export const BASE = "/api/admin/notifications";

export type Provider = "postmark" | "smtp" | "bulksms";
/** The providers that can send each channel; an admin picks one (no automatic failover). */
export const CHANNEL_PROVIDERS: Record<"email" | "sms", Provider[]> = { email: ["postmark", "smtp"], sms: ["bulksms"] };
export const isEmail = (p: Provider) => p !== "bulksms";
export type Channel = "email" | "sms";
export type Source = "cockpit" | "environment" | "removed" | "none";
export type HealthState = "ok" | "needs_attention" | "unreachable" | "unknown";

export type ProviderView = {
  channel: Channel;
  source: Source;
  /** Whether usable settings exist: "ok", "not_configured" or "unreadable". */
  state: "ok" | "not_configured" | "unreadable";
  secret_set: boolean;
  installed_at?: string | null;
  checked_at?: string | null;
  environment_available: boolean;
  /** `at`: when this state began. `checked_at`: when an admin last ran the check (absent until then). */
  health: { state: HealthState; code?: string | null; at?: string | null; checked_at?: string | null };
  host?: string | null;
  port?: number | string | null;
  security?: "starttls" | "tls" | null;
  username?: string | null;
  from_address?: string | null;
  from_name?: string | null;
  reply_to?: string | null;
  bounce_address?: string | null;
  /** Postmark's message stream ("outbound" unless changed). */
  message_stream?: string | null;
  /** Masked by the server: "•••• 3B1C". */
  token_id?: string | null;
};

export type SettingsView = {
  revision: number;
  dispatch_paused: boolean;
  /** `provider` is the one the channel sends through now (email: Postmark unless an admin chose the mail server). */
  channels: Record<Channel, { enabled: boolean; provider?: Provider }>;
  providers: Record<Provider, ProviderView>;
  updated_at?: string | null;
};

export type DeliveryStatus =
  | "queued" | "deferred" | "sending" | "accepted" | "failed" | "uncertain" | "expired" | "skipped" | "dead";

export type Delivery = {
  id: string;
  event: string;
  channel: Channel;
  provider: Provider;
  destination: string;
  status: DeliveryStatus;
  reason?: string | null;
  attempts: number;
  created_at: string;
  updated_at?: string;
  expires_at?: string;
  provider_message_id?: string | null;
  units?: number | null;
  history?: { at: string; status: DeliveryStatus; reason?: string }[];
};

export type DeliveryPage = { deliveries: Delivery[]; next_cursor: string | null };

/** Templates (#1130 part D): an admin's wording for an event, inside the fixed layout. */
export type TemplatePart = "subject" | "heading" | "text" | "button";
export type TemplateParts = Partial<Record<TemplatePart, string>>;
export type TemplateSummary = {
  event: string; channel: Channel; group: string; label: string; when: string; revision: number;
  draft_saved_at?: string | null; published_version?: number | null; published_at?: string | null;
};
export type TemplateVersion = { parts: TemplateParts; version: number; published_at: string; published_by: string };
export type TemplateDetail = TemplateSummary & {
  variables: string[]; has_button: boolean; editable: TemplatePart[]; limits: Record<string, number>; footer: string;
  notice?: string; // fixed wording after the message (the set-password link's lifetime), never editable
  standard: TemplateParts; draft: { parts: TemplateParts; saved_at: string; restored_from?: number } | null;
  published: TemplateVersion | null; versions: TemplateVersion[];
};
export type TemplatePreview = { problems: string[]; rendered: { subject?: string; html?: string; text: string } | null };
export const PART_LABEL: Record<TemplatePart, string> = { subject: "Subject", heading: "Heading", text: "Message", button: "Button label" };

export const PROVIDER_NAME: Record<Provider, string> = { postmark: "Postmark", smtp: "Outgoing mail server", bulksms: "BulkSMS" };
export const PROVIDER_SHORT: Record<Provider, string> = { postmark: "Postmark", smtp: "Mail server", bulksms: "BulkSMS" };

/** The provider a channel sends through now. Email defaults to Postmark, as the server does. */
export const providerFor = (s: SettingsView, channel: Channel): Provider =>
  s.channels[channel]?.provider || CHANNEL_PROVIDERS[channel][0];
export const CHANNEL_NAME: Record<Channel, string> = { email: "Email", sms: "SMS" };
export const EVENT_NAME: Record<string, string> = {
  admin_test: "Test message",
  dealer_welcome: "Welcome (application accepted)",
  application_declined: "Application declined",
  cover_offer_received: "New cover on a car",
  cover_changed: "Cover raised or reduced",
  cover_declined: "Cover declined",
  cover_won: "Cover accepted",
  cover_cancelled_condition: "Cover cancelled (condition change)",
  cover_completed: "Condition added to a covered car",
  feed_ending: "Car closing for covers",
  template_test: "Template test",
};

export const STATUS_BADGE: Record<DeliveryStatus, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "info" },
  deferred: { label: "Waiting", tone: "warn" },
  sending: { label: "Sending", tone: "info" },
  accepted: { label: "Accepted", tone: "info" },
  failed: { label: "Refused", tone: "danger" },
  uncertain: { label: "Uncertain", tone: "warn" },
  expired: { label: "Expired", tone: "neutral" },
  skipped: { label: "Skipped", tone: "neutral" },
  dead: { label: "Dead", tone: "danger" },
};

/** Reasons a message waits without having been tried: it never reached the provider this time. */
const HOLDS = new Set(["paused", "channel_off", "needs_attention", "not_configured", "unreadable", "settings_changed",
  "destination_changed", "no_app_url"]);
export const held = (reason?: string | null) => !reason || HOLDS.has(reason);

/** A waiting message whose last try reached the provider and failed on its settings is shown as failed, not waiting
 *  (#1281). It still goes again on its own once the settings work. Judged by why it waits now, not by its attempt
 *  count, which also counts earlier tries: a message tried once and then held by a pause still says Waiting
 *  (#1277 review). */
export const failedTry = (d: Pick<Delivery, "status" | "attempts" | "reason">) =>
  d.status === "deferred" && d.attempts > 0 && !held(d.reason);
export const badgeOf = (d: Pick<Delivery, "status" | "attempts" | "reason">) =>
  failedTry(d) ? { label: "Failed", tone: "danger" as Tone } : STATUS_BADGE[d.status];

/** Admin wording for the fixed reason codes (the server's MESSAGES, plus the delivery log's own reasons). */
export const REASON: Record<string, string> = {
  server_unreachable: "The server could not be reached",
  host_not_found: "The server name could not be found",
  host_not_public: "The server name points to a private address",
  tls_failed: "The secure connection failed",
  tls_not_offered: "The server does not offer STARTTLS on this port",
  auth_failed: "The server refused the sign-in",
  auth_not_offered: "The server does not offer sign-in on this port",
  server_refused: "The server refused the connection",
  server_busy: "The server was busy",
  account_refused: "The account refused the request",
  provider_error: "The provider had an error",
  rate_limited: "The provider was limiting requests",
  server_slow: "The server was too slow to answer",
  unexpected_reply: "The server gave an unexpected reply",
  sender_refused: "The server refused the from address",
  recipient_refused: "The recipient was refused",
  recipient_invalid: "The address or number is not valid",
  message_refused: "The message was refused",
  message_invalid: "The message was not valid",
  no_final_reply: "No reply after the message was handed over",
  deadline: "No reply within 30 seconds",
  worker_lost: "The send was interrupted",
  unexpected: "An unexpected error during the send",
  paused: "Sending is paused",
  channel_off: "The channel is switched off",
  needs_attention: "The provider needs attention",
  not_configured: "The provider is not set up",
  unreadable: "The installed settings can't be read",
  settings_changed: "The settings changed after it was queued",
  destination_changed: "The address or number changed after it was queued",
  unknown_event: "Unknown message type",
  no_app_url: "Waiting for the app address (APP_BASE_URL) to make its link",
  setup_not_pending: "Not sent: the account no longer waits for its first password",
  switched_off_by_user: "Not sent: the dealer switched these off",
  recipient_moved: "Not sent: the dealer no longer works for that dealership",
  no_scope: "Not sent: it named no dealership",
  no_longer_needed: "Not sent: the car was sold, relisted or closed for covers first",
  expired: "Expired before it could be sent",
  outbox_gave_up: "Given up after the last attempt",
  host_invalid: "Enter the server's name (not an IP address)",
  token_id_invalid: "Enter the token ID",
  token_secret_invalid: "Enter the token secret",
  port_security_invalid: "Use 587 with STARTTLS or 465 with TLS",
  username_invalid: "Enter the username",
  password_invalid: "Enter the password",
  from_invalid: "Enter a valid from address",
  from_name_invalid: "The from name can't contain line breaks or angle brackets",
  reply_to_invalid: "Enter a valid reply-to address",
  bounce_invalid: "The bounce mailbox must be on the from address domain",
  server_token_invalid: "Enter the server token",
  message_stream_invalid: "The message stream is not valid on this Postmark server",
  account_pending: "The Postmark account is still pending approval",
  recipient_inactive: "The recipient bounced or complained before, so Postmark won't send to it",
};

export const reasonText = (code?: string | null) => (code ? REASON[code] || code.replace(/_/g, " ") : "");

/** The provider's health as one badge. */
export function healthBadge(p: ProviderView): { label: string; tone: Tone } {
  if (p.state === "not_configured") return { label: "Not set up", tone: "neutral" };
  if (p.state === "unreadable") return { label: "Can't be read", tone: "danger" };
  switch (p.health.state) {
    case "ok":
      return { label: "Connected", tone: "ok" };
    case "needs_attention":
      return { label: "Needs attention", tone: "danger" };
    case "unreachable":
      return { label: "Unreachable", tone: "warn" };
    default:
      return { label: "Not checked", tone: "neutral" };
  }
}

/** A refusal's words: the server sends `{code, detail}` objects, plain strings or a validation list. */
export function errorText(e: unknown): string {
  const d = (e as { data?: { detail?: unknown } })?.data?.detail;
  if (typeof d === "string") return d;
  if (d && typeof d === "object" && !Array.isArray(d)) {
    const o = d as { detail?: string; code?: string; codes?: string[] };
    if (Array.isArray(o.codes) && o.codes.length) return o.codes.map((c) => reasonText(c)).join(". ") + ".";
    if (o.code && o.code !== "secret_required" && REASON[o.code] && o.detail === "The check failed.") return REASON[o.code] + ".";
    if (o.detail) return o.detail;
  }
  if (Array.isArray(d)) return "Some settings are not valid. Check each field.";
  return (e instanceof Error && e.message) || "That didn't work. Try again.";
}

export function send(path: string, method: "PUT" | "PATCH" | "POST" | "DELETE", body?: object) {
  return apiFetch(`${BASE}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
}

/** A request id for one click of "Send test": a double click is the same message. */
export function requestId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${"89ab"[Math.floor(Math.random() * 4)]}${hex(3)}-${hex(12)}`;
}

/** "TradeAPP <notifications@x>" or a bare address, as the from field takes it. */
export function parseFrom(text: string): { name: string; address: string } | null {
  const t = text.trim();
  const named = /^(.*?)\s*<\s*([^<>\s]+@[^<>\s]+)\s*>$/.exec(t);
  if (named) return { name: named[1].replace(/^"|"$/g, "").trim(), address: named[2] };
  if (/^[^<>\s]+@[^<>\s]+$/.test(t)) return { name: "", address: t };
  return null;
}

export const formatFrom = (name?: string | null, address?: string | null) =>
  address ? (name ? `${name} <${address}>` : address) : "";
