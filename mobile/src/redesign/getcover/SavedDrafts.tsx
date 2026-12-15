import React, { useRef } from "react";
import { useRouter } from "expo-router";
import { apiFetch } from "@/src/api";
import { useDialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import type { DraftRow } from "@/src/features/submit/submitTypes";
import { dayMonthTime } from "../format";
import { Page, PageControls, PageHead } from "../Page";
import { DSTEPS, draftStep } from "../submit/model";
import { DTable, sortDate, type Col } from "../Table";
import { Pressable, Text, View } from "react-native";
import { phone as p } from "../Phone";
import { STEPS } from "../submit/model";
import { useDesk } from "../tokens";
import { Btn, Empty } from "../ui";
import { useScopedLoad } from "../useScopedLoad";

type DesktopDraft = DraftRow & { title?: string };
export const draftLabel = (draft: DesktopDraft) => draft.label || draft.title || "Untitled draft";

export async function loadDrafts(signal: AbortSignal): Promise<DesktopDraft[]> {
  const result = await apiFetch("/api/drafts", { signal });
  return Array.isArray(result?.drafts) ? result.drafts : [];
}

/** Delete a draft after the dealer confirms, then reload the list (#1098). The server moves it to the trash. */
function useDeleteDraft(reload: () => void) {
  const dialog = useDialog();
  const busy = useRef(new Set<string>());
  return async (draft: DesktopDraft) => {
    if (busy.current.has(draft.id)) return;
    busy.current.add(draft.id);
    const generation = authGeneration(); // before the question: a yes after a session change is not this session's yes
    try {
      const yes = await dialog.confirm({
        title: "Delete draft?", confirmLabel: "Delete", destructive: true,
        message: `Delete the saved draft for ${draftLabel(draft)}? You won't be able to resume it.`,
      });
      if (!yes || generation !== authGeneration()) return;
      await apiFetch(`/api/drafts/${encodeURIComponent(draft.id)}`, { method: "DELETE", generation });
      if (generation !== authGeneration()) return;
      toast.success("Draft deleted", `${draftLabel(draft)} is no longer in your saved drafts.`);
      reload();
    } catch (e: any) {
      if (generation !== authGeneration()) return;
      toast.error("Couldn't delete the draft", e);
      reload(); // it may already be gone
    } finally {
      busy.current.delete(draft.id);
    }
  };
}

function DraftsTable() {
  const router = useRouter();
  const { data, error, loading, reload } = useScopedLoad(loadDrafts);
  const remove = useDeleteDraft(reload);
  const resume = (draft: DraftRow) => router.push({ pathname: "/submit", params: { draft: draft.id } });
  const columns: Col<DesktopDraft>[] = [
    { key: "vehicle", label: "Vehicle", flex: 1.4, sortValue: draftLabel, render: draftLabel },
    { key: "saved", label: "Last saved (SAST)", sortValue: draft => sortDate(draft.updated_at), render: draft => dayMonthTime(draft.updated_at) },
    { key: "step", label: "Resume at", sortValue: draft => draftStep(draft.data?.wizard_step), render: draft => DSTEPS[draftStep(draft.data?.wizard_step) - 1] },
    { key: "action", label: "Actions", width: 190, align: "right", render: draft => (
      <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
        <Btn small label="Resume" accessibilityLabel={`Resume ${draftLabel(draft)}`} onPress={() => resume(draft)} />
        <Btn small kind="danger" label="Delete" accessibilityLabel={`Delete ${draftLabel(draft)}`}
          onPress={() => { void remove(draft); }} testID={`delete-draft-${draft.id}`} />
      </View>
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
  const remove = useDeleteDraft(reload);
  return (
    <Page testID="saved-drafts" head={false} style={p.page}>
      <View style={p.row}>
        <Text accessibilityRole="header" style={[p.title, p.grow]}>Saved drafts</Text>
        <Btn kind="link" small label="Get cover" onPress={() => router.replace("/get-cover")} />
      </View>
      {error ? <Empty text="Couldn't refresh your drafts."><Btn small label="Retry" onPress={reload} /></Empty> : null}
      {!data?.length && !error ? <Empty text={loading ? "Loading drafts…" : "You have no saved drafts."} /> : null}
      {data?.map(draft => (
        <View key={draft.id} style={[p.row, p.edge]}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Resume ${draftLabel(draft)}`} testID={`resume-${draft.id}`}
            onPress={() => router.push({ pathname: "/submit", params: { draft: draft.id } })}
            style={[p.row, p.grow, { paddingVertical: 14 }]}>
            <View style={p.grow}>
              <Text style={p.label}>{draftLabel(draft)}</Text>
              <Text style={p.meta}>{STEPS[Math.min(4, draftStep(draft.data?.wizard_step)) - 1]} · {dayMonthTime(draft.updated_at)}</Text>
            </View>
            <Text style={p.link}>Resume ›</Text>
          </Pressable>
          <Btn small kind="danger" label="Delete" accessibilityLabel={`Delete ${draftLabel(draft)}`}
            onPress={() => { void remove(draft); }} testID={`delete-draft-${draft.id}`} />
        </View>
      ))}
    </Page>
  );
}

export function SavedDrafts() {
  const desk = useDesk();
  return desk ? <DraftsTable /> : <DraftsApp />;
}
