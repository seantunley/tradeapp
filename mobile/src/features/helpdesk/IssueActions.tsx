import React, { useState } from "react";
import { Linking, Text, View } from "react-native";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { Button, Card, useAdminUi } from "../admin-shell/ui";
import { Field } from "../admin-users/Field";
import type { TicketDetail } from "./api";

type Props = {
  manager: boolean; ticket: TicketDetail; disabled: boolean;
  save: (action: () => Promise<TicketDetail>) => Promise<void>;
};

/** A separate, blank form. Never copy dealer text, attachment data or staff notes to an issue. */
export function IssueActions({ manager, ticket, disabled, save }: Props) {
  const { c } = useAdminUi();
  const pending = ticket.issue_state === "pending";
  const [mode, setMode] = useState<"link" | "create" | "review" | undefined>(pending ? "link" : undefined);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [number, setNumber] = useState("");
  const [uncertain, setUncertain] = useState(pending);
  const submit = (action: "sync" | "link" | "issue", fields: object) =>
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
  if (issue) {
    return <Card title="Engineering issue">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <Button label={"GitHub #" + issue + " · " + (ticket.issue_state || "Unknown")} onPress={() => {
          void Linking.openURL("https://github.com/seantunley/tradeapp/issues/" + issue)
            .catch(() => toast.error("Couldn’t open GitHub", "Open the issue directly from your browser."));
        }} />
        {manager && <Button label="Check issue" disabled={disabled} onPress={() => void submit("sync", {})} />}
      </View>
      <Text style={{ color: c.textSecondary, marginTop: 8 }}>Resolve this ticket separately after confirming the outcome with the dealer.</Text>
    </Card>;
  }
  if (!manager) return null;
  return <Card title="Engineering issue">
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button label="Create GitHub issue" disabled={disabled || pending} onPress={() => setMode("create")} />
        <Button label="Link existing" disabled={disabled} onPress={() => setMode("link")} />
      </View>
      {uncertain && <Text accessibilityRole="alert" style={{ color: c.warn }}>Check GitHub before trying again. If the issue exists, link its number here.</Text>}
      {mode === "link" && <>
        <Field label="TradeAPP issue number" accessibilityLabel="Issue number" value={number} keyboardType="number-pad"
          onChangeText={setNumber} maxLength={10} />
        <Button label="Link issue" variant="primary" disabled={disabled || !/^[1-9][0-9]*$/.test(number)}
          onPress={() => void submit("link", { number: Number(number) })} />
      </>}
      {(mode === "create" || mode === "review") && <>
        <Text style={{ color: c.warn }}>Use a fresh summary. Never include passwords, screenshots, private notes or identifying details about people, dealerships or vehicles.</Text>
        {mode === "create" ? <>
          <Field label="Issue title" accessibilityLabel="Issue title" value={title} onChangeText={setTitle} maxLength={120} />
          <Field label="Steps or requested change" accessibilityLabel="Issue description" value={description} onChangeText={setDescription}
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
