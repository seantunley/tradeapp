import React from "react";
import { Redirect, useRouter } from "expo-router";
import { apiFetch } from "@/src/api";
import type { DraftRow } from "@/src/features/submit/submitTypes";
import { dayMonthTime } from "../format";
import { Page, PageControls, PageHead } from "../Page";
import { DSTEPS, draftStep } from "../submit/model";
import { DTable, sortDate, type Col } from "../Table";
import { Pressable, Text, View } from "react-native";
import { phone as p } from "../Phone";
import { STEPS } from "../submit/model";
import { nativeApp, useDesk } from "../tokens";
import { Btn, Empty } from "../ui";
import { useScopedLoad } from "../useScopedLoad";

type DesktopDraft = DraftRow & { title?: string };
export const draftLabel = (draft: DesktopDraft) => draft.label || draft.title || "Untitled draft";

export async function loadDrafts(signal: AbortSignal): Promise<DesktopDraft[]> {
  const result = await apiFetch("/api/drafts", { signal });
  return Array.isArray(result?.drafts) ? result.drafts : [];
}

function DraftsTable() {
  const router = useRouter();
  const { data, error, loading, reload } = useScopedLoad(loadDrafts);
  const resume = (draft: DraftRow) => router.push({ pathname: "/submit", params: { draft: draft.id } });
  const columns: Col<DesktopDraft>[] = [
    { key: "vehicle", label: "Vehicle", flex: 1.4, sortValue: draftLabel, render: draftLabel },
    { key: "saved", label: "Last saved (SAST)", sortValue: draft => sortDate(draft.updated_at), render: draft => dayMonthTime(draft.updated_at) },
    { key: "step", label: "Resume at", sortValue: draft => draftStep(draft.data?.wizard_step), render: draft => DSTEPS[draftStep(draft.data?.wizard_step) - 1] },
    { key: "action", label: "Action", width: 95, align: "right", render: draft => (
      <Btn small label="Resume" accessibilityLabel={`Resume ${draftLabel(draft)}`} onPress={() => resume(draft)} />
    ) },
  ];
  return (
    <Page fit testID="saved-drafts">
      <PageControls>
        <PageHead title="Saved drafts" sub="Continue a valuation."
          right={<Btn kind="primary" icon="plus" label="New valuation" onPress={() => router.push("/submit")} />} />
      </PageControls>
      <DTable label="Saved valuation drafts" columns={columns} rows={data ?? []} rowKey={draft => draft.id} onOpen={resume} testID="saved-drafts-table"
        empty={<Empty text={loading ? "Loading drafts…" : error ? "Couldn't load your drafts." : "You have no saved drafts."}>
          {error ? <Btn small label="Retry" onPress={reload} /> : null}
        </Empty>} />
    </Page>
  );
}

function DraftsApp() {
  const router = useRouter();
  const { data, error, loading, reload } = useScopedLoad(loadDrafts, { clearOnDenied: true });
  return (
    <Page testID="saved-drafts" head={false} style={p.page}>
      <View style={p.row}>
        <Text accessibilityRole="header" style={[p.title, p.grow]}>Saved drafts</Text>
        <Btn kind="link" small label="Get cover" onPress={() => router.replace("/get-cover")} />
      </View>
      {error ? <Empty text="Couldn't refresh your drafts."><Btn small label="Retry" onPress={reload} /></Empty> : null}
      {!data?.length && !error ? <Empty text={loading ? "Loading drafts…" : "You have no saved drafts."} /> : null}
      {data?.map(draft => (
        <Pressable key={draft.id} accessibilityRole="button" testID={`resume-${draft.id}`}
          onPress={() => router.push({ pathname: "/submit", params: { draft: draft.id } })}
          style={[p.row, p.edge, { paddingVertical: 14 }]}>
          <View style={p.grow}>
            <Text style={p.label}>{draftLabel(draft)}</Text>
            <Text style={p.meta}>{STEPS[Math.min(4, draftStep(draft.data?.wizard_step)) - 1]} · {dayMonthTime(draft.updated_at)}</Text>
          </View>
          <Text style={p.link}>Resume ›</Text>
        </Pressable>
      ))}
    </Page>
  );
}

export function SavedDrafts() {
  const desk = useDesk();
  return nativeApp() ? <DraftsApp /> : desk ? <DraftsTable /> : <Redirect href="/scan" />;
}
