import React, { useState } from "react";
import { Linking, Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { Button, Card, useAdminUi } from "../admin-shell/ui";
import { Field } from "../admin-users/Field";
import type { TicketDetail } from "./api";
import type { Draft } from "./DeskTicket";

type Props = {
  manager: boolean; ticket: TicketDetail; draft: Draft; edit: (part: Draft) => void; disabled: boolean;
  save: (action: () => Promise<TicketDetail>) => Promise<void>;
};

/** A separate, blank form. Never copy dealer text, attachment data or staff notes to an issue. */
export function IssueActions({ manager, ticket, draft, edit, disabled, save }: Props) {
  const { c } = useAdminUi();
  const pending = ticket.issue_state === "pending";
  const { title = "", description = "" } = draft;
  const [mode, setMode] = useState<"link" | "create" | "review" | "unlink" | undefined>(pending ? "link" : title || description ? "create" : undefined);
  const [number, setNumber] = useState("");
  const [uncertain, setUncertain] = useState(pending);
  const [preview, setPreview] = useState<{ number: number; title: string; state: string }>();
  const [looking, setLooking] = useState(false);
  const lookup = async () => {
    setLooking(true);
    try {
      setPreview(await apiFetch("/api/helpdesk/tickets/" + encodeURIComponent(ticket.id) + "/preview", {
        method: "POST", body: JSON.stringify({ version: ticket.version, number: Number(number) }),
      }));
    } catch {
      toast.error("Couldn’t load issue", "Check the issue number and refresh the ticket.");
    } finally {
      setLooking(false);
    }
  };
  const submit = (action: "sync" | "link" | "issue" | "unlink", fields: object) =>
    save(async () => {
      const url = "/api/helpdesk/tickets/" + encodeURIComponent(ticket.id) + "/" + action;
      try {
        return await apiFetch(url, { method: "POST", body: JSON.stringify({ version: ticket.version, ...fields }) });
      } catch (error) {
        const status = (error as { status?: number })?.status;
        if (action === "issue" && (!status || status === 502 || status === 409)) {
          setUncertain(true);
          setMode("link");
        }
        throw error;
      }
    });
  const issue = ticket.issue_number;
  const linked = issue ? <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <Button label={"GitHub #" + issue + " · " + (ticket.issue_state || "Unknown")} onPress={() => {
          void Linking.openURL("https://github.com/seantunley/tradeapp/issues/" + issue)
            .catch(() => toast.error("Couldn’t open GitHub", "Open the issue directly from your browser."));
        }} />
        {manager && <Button label="Check issue" disabled={disabled} onPress={() => void submit("sync", {})} />}
      </View>
      <Text style={{ color: c.textSecondary, marginTop: 8 }}>Resolve this ticket separately after confirming the outcome with the dealer.</Text>
    </> : null;
  if (!manager && !issue) return null;
  return <Card title="Engineering issue">
    <View style={{ gap: 10 }}>
      {linked}
      {manager && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {!issue && <Button label="Create GitHub issue" disabled={disabled || pending || looking} onPress={() => setMode("create")} />}
        <Button label={issue ? "Replace link" : "Link existing"} disabled={disabled || looking}
          onPress={() => { setMode("link"); setPreview(undefined); }} />
        {!!issue && <Button label="Remove link" disabled={disabled || looking} onPress={() => setMode("unlink")} />}
      </View>}
      {manager && mode === "unlink" && <>
        <Text style={{ color: c.text }}>Remove the link to #{issue} from this ticket? The issue stays on GitHub.</Text>
        <Button label="Confirm removal" disabled={disabled} onPress={() => void submit("unlink", {})} />
        <Button label="Cancel" disabled={disabled} onPress={() => setMode(undefined)} />
      </>}
      {manager && uncertain && <Text accessibilityRole="alert" style={{ color: c.warn }}>Check GitHub before trying again. If the issue exists, link its number here.</Text>}
      {manager && mode === "link" && <>
        <Field label="TradeApp issue number" accessibilityLabel="Issue number" value={number} keyboardType="number-pad"
          onChangeText={value => { setNumber(value); setPreview(undefined); }} editable={!looking && !disabled} maxLength={10} />
        {preview && preview.number === Number(number) ? <>
          <Text style={{ color: c.text }}>#{preview.number} · {preview.title} · {preview.state}</Text>
          <Button label={issue ? "Confirm replacement" : "Link issue"} variant="primary" disabled={disabled}
            onPress={() => void submit("link", { number: preview.number })} />
        </> : <Button label="Preview issue" disabled={disabled || looking || !/^[1-9][0-9]*$/.test(number) || Number(number) === issue}
          onPress={() => void lookup()} />}
      </>}
      {manager && (mode === "create" || mode === "review") && <>
        <Text style={{ color: c.warn }}>Use a fresh summary. Never include passwords, screenshots, private notes or identifying details about people, dealerships or vehicles.</Text>
        {mode === "create" ? <>
          <Field label="Issue title" accessibilityLabel="Issue title" value={title} onChangeText={text => edit({ title: text })} maxLength={120} />
          <Field label="Steps or requested change" accessibilityLabel="Issue description" value={description} onChangeText={text => edit({ description: text })}
            multiline numberOfLines={4} maxLength={3000} />
          <Button label="Review issue" disabled={disabled || title.trim().length < 5 || description.trim().length < 10}
            onPress={() => setMode("review")} />
        </> : <>
          <Text style={{ color: c.textSecondary }}>Review what you are sending to seantunley/tradeapp</Text>
          <Text style={{ color: c.text, fontWeight: "700" }}>{title.trim()}</Text>
          <Text style={{ color: c.text }}>{description.trim()}</Text>
          <Button label="Edit summary" disabled={disabled} onPress={() => setMode("create")} />
          <Button label="Confirm and send to GitHub" variant="primary" disabled={disabled}
            onPress={() => void submit("issue", { title: title.trim(), description: description.trim() })} />
        </>}
      </>}
    </View>
  </Card>;
}
