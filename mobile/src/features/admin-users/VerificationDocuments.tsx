/** A dealer's verification documents (#728), admins only: on an application under review, and, once it is accepted,
 * on the dealership's file until an admin removes one (owner, 15 Dec 2026). Each file is fetched with the admin's
 * sign-in and opened from memory; the server records every read. */
import { useEffect, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";

import { apiFetch, openAuthedPdf } from "@/src/api";
import type { Dialog } from "@/src/components/feedback/dialog";
import { DialogButton, DialogFrame } from "@/src/components/feedback/DialogHost";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { sastLocaleString } from "@/src/utils/sast";
import { downloadAuthedWeb } from "@/src/utils/authedDownload";
import { Button, useAdminUi } from "../admin-shell/ui";

export type FiledDocument = { id: string; kind: string; label: string; type: string; size: number; uploaded_at: string };

const size = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** Saved as a download on the web (never shown in a tab), handed to the share sheet on a phone. */
async function open(path: string, doc: FiledDocument) {
  const name = `${doc.kind}-${doc.id.slice(0, 8)}.${doc.type === "application/pdf" ? "pdf" : "jpg"}`;
  try {
    if (Platform.OS === "web") await downloadAuthedWeb(path, name);
    else await openAuthedPdf(path, name, doc.type);
  } catch (e: any) {
    toast.error("Couldn't open the document", e?.message || "Please try again.");
  }
}

export function DocumentList({ title, documents, path, empty, remove, busy }: {
  title: string; documents: FiledDocument[]; path: (id: string) => string; empty: string;
  remove?: (doc: FiledDocument) => void; busy?: boolean;
}) {
  const { c } = useAdminUi();
  const muted = { color: c.textSecondary, fontSize: 13 };
  return <View style={{ marginTop: 20, gap: 4 }} testID="verification-documents">
    <Text accessibilityRole="header" style={{ color: c.text, fontSize: 16, fontWeight: "600", paddingBottom: 6 }}>{title}</Text>
    {!documents.length && <Text style={muted}>{empty}</Text>}
    {documents.map((doc) => <View key={doc.id} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12,
      borderTopWidth: 1, borderColor: c.border, paddingVertical: 10 }}>
      <View style={{ flexGrow: 1, flexBasis: 240, gap: 2 }}>
        <Text style={{ color: c.text, fontSize: 15 }}>{doc.label}</Text>
        <Text style={muted}>{[doc.type === "application/pdf" ? "PDF" : "Image", size(doc.size),
          "Uploaded " + sastLocaleString(doc.uploaded_at, "en-ZA")].join(" · ")}</Text>
      </View>
      <Button size="small" label="Download" testID={"document-open-" + doc.id} disabled={busy} onPress={() => { void open(path(doc.id), doc); }} />
      {remove && <Button size="small" label="Remove" variant="danger" testID={"document-remove-" + doc.id} disabled={busy}
        onPress={() => remove(doc)} />}
    </View>)}
  </View>;
}

/** The dealership's file: its accepted applications' documents, each with Open and Remove. */
export function openDealershipDocuments(d: Dialog, site: { id: string; name: string }) {
  return d.open<void>("Verification documents", (close) => <DealershipDocuments site={site} close={() => close()} />, undefined);
}

function DealershipDocuments({ site, close }: { site: { id: string; name: string }; close: () => void }) {
  const { c } = useAdminUi();
  const base = `/api/admin/dealerships/${encodeURIComponent(site.id)}/verification-documents`;
  const [docs, setDocs] = useState<FiledDocument[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<FiledDocument | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    const asked = authGeneration();
    apiFetch(base, { generation: asked })
      .then((r) => { if (shown.current && asked === authGeneration()) setDocs(r.documents || []); })
      .catch((e) => { if (shown.current) setError(e?.message || "Couldn't read the documents."); });
    return () => { shown.current = false; };
  }, [base]);

  const remove = async (doc: FiledDocument) => {
    setBusy(true); setError(null);
    const asked = authGeneration();
    try {
      const r = await apiFetch(`${base}/${doc.id}/delete`, { method: "POST", generation: asked });
      if (shown.current && asked === authGeneration()) { setDocs(r.documents || []); setConfirm(null); }
      toast.success("Document removed", `${doc.label} was deleted from ${site.name}'s file.`);
    } catch (e: any) {
      if (shown.current) setError(e?.message || "Couldn't remove the document. Try again.");
    } finally { if (shown.current) setBusy(false); }
  };

  return <DialogFrame title={`${site.name}: verification documents`}
    message="Documents sent with this dealership's accepted application. They stay here until you remove them."
    actions={confirm ? <>
      <DialogButton label="Keep it" kind="cancel" onPress={() => setConfirm(null)} disabled={busy} />
      <DialogButton label={busy ? "Removing…" : "Remove permanently"} kind="destructive" onPress={() => { void remove(confirm); }}
        disabled={busy} testID="document-remove-confirm" />
    </> : <DialogButton label="Done" kind="primary" onPress={close} />}>
    {confirm ? <Text style={{ color: c.text, fontSize: 14, lineHeight: 20 }}>
      {`Remove ${confirm.label.toLowerCase()} from ${site.name}'s file? The file is deleted and can't be recovered.`}</Text> :
      docs === null && !error ? <Text style={{ color: c.textSecondary }}>Loading…</Text> :
      docs && <DocumentList title="On file" documents={docs} path={(id) => `${base}/${id}`} busy={busy}
        empty="No verification documents on file." remove={setConfirm} />}
    {error ? <Text role="alert" style={{ color: c.danger, fontSize: 13 }}>{error}</Text> : null}
  </DialogFrame>;
}
