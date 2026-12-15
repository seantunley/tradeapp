/**
 * Cockpit > Notifications > Templates (#1130 part D), from the mockup in docs/design/notifications-mockups
 * (admin-templates-1440.webp): the list of messages on the left, the one chosen on the right with its wording beside a
 * preview filled with sample values.
 *
 * Admins change the wording only (owner, 15 Dec 2026): subject, heading, message and button label. The layout, the
 * footer and the values a message can use stay in code. The server renders every preview and checks the wording rules
 * (values the message has, no AI wording, no data-supplier names, lengths), so the screen shows exactly what is sent.
 *
 * A draft is never sent, except as a test to yourself. Publishing makes it the wording of the next message sent; the
 * last ten published versions can be restored, as can the standard wording. Every change is confirmed and needs a
 * recent passkey or authenticator sign-in, and a change made from an old copy is refused (409) and the template reloads.
 *
 * Differences from the mockup: no SMS or push wording yet (no editable message goes by SMS today, and push wording
 * stays in code); a Heading field, since the email's heading is its own line; Desktop and Phone preview widths; the
 * variables are inserted where the cursor is.
 *
 * Speed and cost: the list is one small read when the tab opens; a template is read when chosen; a preview is rendered
 * on the server once typing pauses (half a second), never polled.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, TextInput, View } from "react-native";
import FileText from "lucide-react-native/icons/file-text";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { Badge, Button, Card, EmptyState, useAdminUi, type Tone } from "@/src/features/admin-shell/ui";
import { sastLocaleDateString } from "@/src/utils/sast";
import {
  BASE, CHANNEL_NAME, PART_LABEL, errorText, requestId, send,
  type TemplateDetail, type TemplatePart, type TemplateParts, type TemplatePreview, type TemplateSummary,
} from "./api";
import { Chip, Note } from "./parts";

export type Ask = { title: string; message: string; confirmLabel: string; run: () => Promise<void> };
type Filter = "all" | "email" | "sms" | "drafts";

const keyOf = (t: { event: string; channel: string }) => `${t.event}/${t.channel}`;
const DATE = { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false } as const;

/** Live vN when published, Draft when one is saved, Standard when nobody has changed it. */
function state(t: TemplateSummary): { label: string; tone: Tone } {
  if (t.draft_saved_at) return { label: `Draft v${(t.published_version || 0) + 1}`, tone: "warn" };
  if (t.published_version) return { label: `Live v${t.published_version}`, tone: "ok" };
  return { label: "Standard", tone: "neutral" };
}

/** The message preview: the rendered email in a sandboxed frame on the web (the cockpit is web only), as wide as the
 * column (Desktop) or at most a phone's width, 375 (Phone). The email's own layout narrows as a mail app would. */
function EmailFrame({ html, phone }: { html: string; phone: boolean }) {
  const { c } = useAdminUi();
  if (Platform.OS !== "web") return null;
  return (
    <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10, overflow: "hidden", alignSelf: phone ? "center" : "stretch",
      width: phone ? 375 : undefined, maxWidth: "100%" }}>
      {React.createElement("iframe", {
        title: "Email preview", srcDoc: html, sandbox: "", "data-testid": "templates-preview-frame",
        style: { width: "100%", height: phone ? 620 : 540, border: 0, display: "block", background: "#E9E4DC" },
      })}
    </View>
  );
}

function Field({ part, value, limit, onChange, onFocus, onSelect, multiline }: {
  part: TemplatePart; value: string; limit: number; multiline?: boolean;
  onChange: (v: string) => void; onFocus: () => void; onSelect: (start: number, end: number) => void;
}) {
  const { c } = useAdminUi();
  return (
    <View style={{ gap: 5, marginBottom: 12 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "500" }}>{PART_LABEL[part]}</Text>
        <Text style={{ color: value.length > limit ? c.danger : c.textDisabled, fontSize: 12 }}>{`${value.length} / ${limit}`}</Text>
      </View>
      <TextInput testID={`templates-field-${part}`} accessibilityLabel={PART_LABEL[part]} value={value} multiline={multiline}
        onChangeText={onChange} onFocus={onFocus}
        onSelectionChange={(e) => onSelect(e.nativeEvent.selection.start, e.nativeEvent.selection.end)}
        autoCorrect={false} placeholderTextColor={c.textDisabled}
        style={{ borderWidth: 1, borderColor: c.border, backgroundColor: c.bg, borderRadius: 8, paddingHorizontal: 10,
          paddingVertical: 8, minHeight: multiline ? 150 : 36, color: c.text, fontSize: 14, lineHeight: 20,
          textAlignVertical: multiline ? "top" : "center" }} />
    </View>
  );
}

export function TemplatesTab({ ask }: { ask: (a: Ask) => void }) {
  const { c } = useAdminUi();
  const [list, setList] = useState<TemplateSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [chosen, setChosen] = useState<string | null>(null);
  const [detail, setDetail] = useState<TemplateDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [parts, setParts] = useState<TemplateParts>({});
  const [preview, setPreview] = useState<TemplatePreview | null>(null);
  const [phone, setPhone] = useState(false);
  const [history, setHistory] = useState(false);
  const focus = useRef<{ part: TemplatePart; start: number; end: number }>({ part: "text", start: -1, end: -1 });
  const reads = useRef(0);
  const previews = useRef(0);

  const readList = useCallback(() => apiFetch(`${BASE}/templates`) as Promise<{ templates: TemplateSummary[] }>, []);
  useLoadOnOpen(readList, {
    apply: (r) => {
      setList(r.templates);
      setListError(null);
      if (!chosen && r.templates.length) setChosen(keyOf(r.templates[0]));
    },
    fail: (e) => setListError(errorText(e)),
  });

  /** Shows a template as the server has it: its draft if there is one, else what is published, else the standard. */
  const show = useCallback((d: TemplateDetail) => {
    setDetail(d);
    setDetailError(null);
    setParts({ ...d.standard, ...(d.published?.parts || {}), ...(d.draft?.parts || {}) });
    setList((l) => l?.map((t) => (keyOf(t) === keyOf(d) ? {
      ...t, revision: d.revision, draft_saved_at: d.draft?.saved_at || null,
      published_version: d.published?.version || null, published_at: d.published?.published_at || null,
    } : t)) || l);
  }, []);

  const readDetail = useCallback(() => (chosen ? apiFetch(`${BASE}/templates/${chosen}`) as Promise<TemplateDetail>
    : Promise.resolve(null)), [chosen]);
  useLoadOnOpen(readDetail, {
    apply: (d) => { reads.current += 1; if (d) show(d); },
    fail: (e) => { reads.current += 1; setDetail(null); setDetailError(errorText(e)); },
  });

  const reload = useCallback(async () => {
    if (!chosen) return;
    try { show((await apiFetch(`${BASE}/templates/${chosen}`)) as TemplateDetail); } catch (e) { setDetailError(errorText(e)); }
  }, [chosen, show]);

  // The preview, rendered on the server once typing pauses; an answer for older wording is dropped.
  useEffect(() => {
    if (!detail || !chosen) return undefined;
    const n = ++previews.current;
    const timer = setTimeout(() => {
      send(`/templates/${chosen}/preview`, "POST", { parts })
        .then((p) => { if (n === previews.current) setPreview(p as TemplatePreview); })
        .catch((e) => { if (n === previews.current) setPreview({ problems: [errorText(e)], rendered: null }); });
    }, 500);
    return () => clearTimeout(timer);
  }, [parts, detail, chosen]);

  const saved = useMemo(() => (detail ? { ...detail.standard, ...(detail.published?.parts || {}), ...(detail.draft?.parts || {}) } : {}), [detail]);
  const editable = detail?.editable || [];
  const dirty = editable.some((p) => (parts[p] || "") !== (saved[p] || ""));
  const problems = preview?.problems || [];

  /** A confirmed change. A stale copy (409) reloads the template; other refusals stay in the dialog. */
  const change = (title: string, message: string, confirmLabel: string, run: () => Promise<TemplateDetail | void>, done: string) => {
    ask({
      title, message, confirmLabel,
      run: async () => {
        try {
          const next = await run();
          if (next) show(next);
          toast.success(done);
        } catch (e) {
          if ((e as { status?: number })?.status === 409) void reload();
          throw Object.assign(new Error(errorText(e)), { status: (e as { status?: number })?.status, data: (e as { data?: unknown })?.data });
        }
      },
    });
  };

  const saveDraft = async (): Promise<TemplateDetail> => {
    const body = Object.fromEntries(editable.map((p) => [p, parts[p] || ""]));
    return (await send(`/templates/${chosen}/draft`, "PUT", { revision: detail!.revision, parts: body })) as TemplateDetail;
  };

  const insert = (name: string) => {
    const { part, start, end } = focus.current;
    const target: TemplatePart = editable.includes(part) && part !== "button" ? part : "text";
    const text = parts[target] || "";
    const at = start >= 0 && part === target ? start : text.length;
    const to = end >= 0 && part === target ? end : text.length;
    setParts({ ...parts, [target]: `${text.slice(0, at)}{${name}}${text.slice(to)}` });
  };

  const shown = (list || []).filter((t) => (filter === "all" ? true : filter === "drafts" ? !!t.draft_saved_at : t.channel === filter));
  const drafts = (list || []).filter((t) => t.draft_saved_at).length;

  const listCard = (
    <Card style={{ flexGrow: 1.1, flexBasis: 300, minWidth: 280 }} testID="templates-list">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        <Chip label="All" on={filter === "all"} onPress={() => setFilter("all")} testID="templates-filter-all" />
        <Chip label="Email" on={filter === "email"} onPress={() => setFilter("email")} testID="templates-filter-email" />
        <Chip label="SMS" on={filter === "sms"} onPress={() => setFilter("sms")} testID="templates-filter-sms" />
        <Chip label={`Drafts ${drafts}`} on={filter === "drafts"} onPress={() => setFilter("drafts")} testID="templates-filter-drafts" />
      </View>
      {listError ? <Text style={{ color: c.danger, fontSize: 13 }}>{listError}</Text> : null}
      {list && !shown.length ? (
        <Text style={{ color: c.textSecondary, fontSize: 13, paddingVertical: 10 }}>
          {filter === "sms" ? "No message is sent by SMS yet." : filter === "drafts" ? "No drafts." : "No templates."}
        </Text>
      ) : null}
      {shown.map((t, i) => {
        const on = keyOf(t) === chosen;
        const s = state(t);
        const group = i === 0 || shown[i - 1].group !== t.group ? t.group : null;
        return (
          <View key={keyOf(t)}>
            {group ? <Text style={{ color: c.textDisabled, fontSize: 11, fontWeight: "700", letterSpacing: 0.6, marginTop: i ? 12 : 4,
              marginBottom: 4, textTransform: "uppercase" }}>{group}</Text> : null}
            <Pressable testID={`templates-item-${t.event}`} accessibilityRole="button" accessibilityState={{ selected: on }}
              onPress={() => {
                if (on) return;
                const go = () => { setChosen(keyOf(t)); setHistory(false); setPreview(null); };
                if (dirty) {
                  ask({ title: "Leave without saving?", message: "Your changes to this template are not saved.",
                    confirmLabel: "Leave", run: async () => go() });
                } else go();
              }}
              style={({ hovered }: { hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", justifyContent: "space-between",
                gap: 10, paddingHorizontal: 10, paddingVertical: 10, borderRadius: 8,
                backgroundColor: on || hovered ? c.cardElev : "transparent" })}>
              <Text style={{ color: c.text, fontSize: 14, flex: 1 }}>{t.label}</Text>
              <Badge label={s.label} tone={s.tone} />
            </Pressable>
          </View>
        );
      })}
    </Card>
  );

  if (!detail) {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
        {listCard}
        <Card style={{ flexGrow: 1.9, flexBasis: 560, minWidth: 320 }}>
          <EmptyState icon={FileText} title={detailError ? "Couldn't load the template" : "Loading…"} detail={detailError || undefined}
            action={detailError ? <Button label="Try again" onPress={() => void reload()} /> : undefined} />
        </Card>
      </View>
    );
  }

  const s = state(detail);
  const next = (detail.published?.version || 0) + 1;
  const versions = [detail.published, ...detail.versions].filter(Boolean) as NonNullable<TemplateDetail["published"]>[];

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
      {listCard}
      <Card style={{ flexGrow: 1.9, flexBasis: 560, minWidth: 320 }} testID="templates-editor">
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
          <Text accessibilityRole="header" style={{ color: c.text, fontSize: 16, fontWeight: "700" }}>{detail.label}</Text>
          <Badge label={s.label} tone={s.tone} testID="templates-state" />
          <Chip label={CHANNEL_NAME[detail.channel]} on onPress={() => undefined} />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginLeft: "auto" }}>
            <Button size="small" label="History" testID="templates-history" onPress={() => setHistory(!history)} />
            {detail.draft && !dirty ? (
              <Button size="small" label="Discard draft" testID="templates-discard" onPress={() => change("Discard this draft?",
                "The draft is deleted. Messages keep the published wording.", "Discard draft",
                async () => (await send(`/templates/${chosen}/draft?revision=${detail.revision}`, "DELETE")) as TemplateDetail,
                "Draft discarded.")} />
            ) : null}
            <Button size="small" label="Send test" testID="templates-test" disabled={problems.length > 0} onPress={() => {
              const id = requestId();
              const body = Object.fromEntries(editable.map((p) => [p, parts[p] || ""]));
              change("Send a test to yourself?", "This wording, filled with sample values, goes to your own address, marked as a test. Five tests an hour at most.",
                "Send test", async () => { await send(`/templates/${chosen}/test`, "POST", { request_id: id, parts: body }); },
                "Test queued. Its result shows in the delivery log.");
            }} />
            <Button size="small" label="Save draft" testID="templates-save" disabled={!dirty || problems.length > 0}
              onPress={() => change("Save this draft?", "Messages keep the published wording until you publish.", "Save draft",
                saveDraft, "Draft saved.")} />
            <Button size="small" variant="primary" label={`Publish v${next}`} testID="templates-publish"
              disabled={problems.length > 0 || (!dirty && !detail.draft)}
              onPress={() => change(`Publish v${next}?`,
                `Every ${detail.label.toLowerCase()} message sent from now on uses this wording, including messages already waiting.`,
                `Publish v${next}`, async () => {
                  const draft = dirty ? await saveDraft() : detail;
                  return (await send(`/templates/${chosen}/publish`, "POST", { revision: draft.revision })) as TemplateDetail;
                }, `Published v${next}.`)} />
          </View>
        </View>
        <Text style={{ color: c.textSecondary, fontSize: 13, marginTop: 6 }}>{detail.when}</Text>

        {history ? (
          <View testID="templates-versions" style={{ marginTop: 14, borderWidth: 1, borderColor: c.border, borderRadius: 10, padding: 12, gap: 8 }}>
            <Text style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>Published versions</Text>
            {versions.length ? versions.map((v) => (
              <View key={v.version} style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <Text style={{ color: c.text, fontSize: 13, flex: 1, minWidth: 200 }}>
                  {`v${v.version} · ${sastLocaleDateString(v.published_at, "en-ZA", DATE)}${v === detail.published ? " · live" : ""}`}
                </Text>
                <Text style={{ color: c.textSecondary, fontSize: 13, flex: 2, minWidth: 200 }} numberOfLines={1}>{v.parts.subject || v.parts.text}</Text>
                {v === detail.published ? null : (
                  <Button size="small" label="Restore" testID={`templates-restore-${v.version}`} onPress={() => change(`Restore v${v.version}?`,
                    "Its wording becomes the draft. Publish it to use it.", "Restore",
                    async () => (await send(`/templates/${chosen}/restore`, "POST", { revision: detail.revision, version: v.version })) as TemplateDetail,
                    `v${v.version} restored as the draft.`)} />
                )}
              </View>
            )) : <Text style={{ color: c.textSecondary, fontSize: 13 }}>Nothing published yet: messages use the standard wording.</Text>}
            {versions.length ? (
              <Button size="small" label="Restore the standard wording" testID="templates-restore-0" onPress={() => change("Restore the standard wording?",
                "The standard wording becomes the draft. Publish it to use it.", "Restore",
                async () => (await send(`/templates/${chosen}/restore`, "POST", { revision: detail.revision, version: 0 })) as TemplateDetail,
                "Standard wording restored as the draft.")} />
            ) : null}
          </View>
        ) : null}

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 20, marginTop: 14 }}>
          <View style={{ flexGrow: 1, flexBasis: 280, minWidth: 260 }}>
            {editable.map((p) => (
              <Field key={p} part={p} value={parts[p] || ""} limit={detail.limits[p]} multiline={p === "text"}
                onChange={(v) => setParts({ ...parts, [p]: v })}
                onFocus={() => { focus.current = { part: p, start: -1, end: -1 }; }}
                onSelect={(start, end) => { focus.current = { part: p, start, end }; }} />
            ))}
            <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "500", marginBottom: 6 }}>Variables</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
              {detail.variables.map((v) => (
                <Chip key={v} label={v} on={false} onPress={() => insert(v)} testID={`templates-var-${v}`} />
              ))}
            </View>
            {problems.length ? (
              <Note tone="warn" testID="templates-problems">{problems.join("\n")}</Note>
            ) : preview ? (
              <Note testID="templates-ok">{"✓ Wording and variables checked. Times are South African time."}</Note>
            ) : null}
            {detail.notice ? (
              <Text testID="templates-notice" style={{ color: c.textDisabled, fontSize: 12, lineHeight: 17, marginTop: 12 }}>
                {`Added after the message (fixed): ${detail.notice}`}
              </Text>
            ) : null}
            {detail.footer ? (
              <Text style={{ color: c.textDisabled, fontSize: 12, lineHeight: 17, marginTop: 12 }}>
                {`Footer (fixed): ${detail.footer}`}
              </Text>
            ) : null}
          </View>
          <View style={{ flexGrow: 1, flexBasis: 300, minWidth: 280, gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "500", flex: 1 }}>Preview with sample values</Text>
              <Chip label="Desktop" on={!phone} onPress={() => setPhone(false)} testID="templates-preview-desktop" />
              <Chip label="Phone" on={phone} onPress={() => setPhone(true)} testID="templates-preview-phone" />
            </View>
            {preview?.rendered ? (
              <>
                {preview.rendered.subject ? (
                  <Text testID="templates-preview-subject" style={{ color: c.text, fontSize: 13 }}>
                    <Text style={{ color: c.textSecondary }}>{"Subject: "}</Text>{preview.rendered.subject}
                  </Text>
                ) : null}
                {preview.rendered.html ? <EmailFrame html={preview.rendered.html} phone={phone} /> : null}
                {Platform.OS !== "web" || !preview.rendered.html ? (
                  <Text testID="templates-preview-text" style={{ color: c.text, fontSize: 13, lineHeight: 19 }}>{preview.rendered.text}</Text>
                ) : null}
              </>
            ) : (
              <Text style={{ color: c.textSecondary, fontSize: 13 }}>
                {preview ? "Fix the wording to see the preview." : "Loading the preview…"}
              </Text>
            )}
          </View>
        </View>
      </Card>
    </View>
  );
}
