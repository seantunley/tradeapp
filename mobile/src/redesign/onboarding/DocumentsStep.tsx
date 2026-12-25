/** Supporting documents step (#728): choose a PDF or image (or take a photo on a phone) for each kind of document.
 * Images are made smaller on the device before upload; every file goes up on its own, as its bytes. Optional: an
 * application can be sent without them. Without private storage on the server the step only lists what to prepare,
 * unless the draft already holds files: those stay listed and removable, so nothing is sent unseen (#728 review).
 * On a desktop browser a file can also be dropped onto a kind, with the same checks as the picker, and every upload
 * shows how much has been sent (#1151). */
import React, { useEffect, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { Btn } from "../ui";
import { C } from "../tokens";
import { TYPE, body } from "../fonts";
import { DOCUMENT_KINDS, DocumentKind, MAX_DOCUMENTS, MAX_DOCUMENT_MB, UploadedDocument, documentSize, errorMessage,
  removeDocument, uploadDocument, type DocumentsFor } from "./draft";

const IMAGE_EDGE = 2400; // px, long edge: an A4 page stays readable
const TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const WRONG_TYPE = "Upload a PDF, JPEG or PNG file.";

type Props = { token: string; documents: UploadedDocument[]; setDocuments: (update: (d: UploadedDocument[]) => UploadedDocument[]) => void;
  available: boolean; disabled: boolean;
  /** On while an upload or a removal is on its way: the wizard holds navigation and Submit until it ends (#728 review). */
  setWorking: (on: boolean) => void;
  /** Whose files: the draft's (its capability) or an answer being written (the reply link's secret, #724). */
  where?: DocumentsFor };

/** A picked or photographed image as a JPEG no larger than IMAGE_EDGE on its long edge. */
async function smallerImage(uri: string): Promise<Blob> {
  const first = await ImageManipulator.manipulateAsync(uri, [], {});
  const resize = Math.max(first.width, first.height) > IMAGE_EDGE
    ? [first.width >= first.height ? { resize: { width: IMAGE_EDGE } } : { resize: { height: IMAGE_EDGE } }] : [];
  const out = await ImageManipulator.manipulateAsync(uri, resize, { compress: 0.8, format: ImageManipulator.SaveFormat.JPEG });
  return (await fetch(out.uri)).blob();
}

/** A file dropped in the browser, ready to send: images made smaller like picked ones, PDFs as they are. Anything
 *  else is refused here, before upload (the server checks again by the file's own bytes). */
export async function droppedFile(file: File): Promise<Blob> {
  const type = file.type || (file.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "");
  if (!TYPES.includes(type)) throw new Error(WRONG_TYPE);
  if (type === "application/pdf") return file;
  const url = URL.createObjectURL(file);
  try { return await smallerImage(url); } finally { URL.revokeObjectURL(url); }
}

const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes("Files");

/** Desktop drag and drop onto one kind's row (web only). `onDrop` gets the dropped files; `setOver` lights the row. */
function useFileDrop(target: React.RefObject<View | null>, enabled: boolean, onDrop: (files: File[]) => void, setOver: (on: boolean) => void) {
  const latest = useRef(onDrop);
  useEffect(() => {
    latest.current = onDrop; // the newest handler, kept outside render
  });
  useEffect(() => {
    const el = target.current as unknown as HTMLElement | null;
    if (Platform.OS !== "web" || !enabled || !el?.addEventListener) return;
    let depth = 0; // dragenter and dragleave fire for every child: count them so the row doesn't flicker
    const enter = (e: DragEvent) => { if (!carriesFiles(e)) return; e.preventDefault(); depth += 1; setOver(true); };
    const over = (e: DragEvent) => { if (!carriesFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; };
    const leave = (e: DragEvent) => { if (!carriesFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setOver(false); };
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault(); e.stopPropagation(); depth = 0; setOver(false);
      latest.current(Array.from(e.dataTransfer?.files || []));
    };
    el.addEventListener("dragenter", enter); el.addEventListener("dragover", over);
    el.addEventListener("dragleave", leave); el.addEventListener("drop", drop);
    return () => {
      el.removeEventListener("dragenter", enter); el.removeEventListener("dragover", over);
      el.removeEventListener("dragleave", leave); el.removeEventListener("drop", drop);
      setOver(false);
    };
  }, [target, enabled, setOver]);
}

/** While the step is open, a file dropped anywhere but on a kind is ignored, instead of the browser leaving the
 *  wizard to open it. */
function useNoStrayDrops(enabled: boolean) {
  useEffect(() => {
    if (Platform.OS !== "web" || !enabled || typeof window === "undefined") return;
    const stop = (e: DragEvent) => { if (carriesFiles(e)) e.preventDefault(); };
    window.addEventListener("dragover", stop); window.addEventListener("drop", stop);
    return () => { window.removeEventListener("dragover", stop); window.removeEventListener("drop", stop); };
  }, [enabled]);
}

/** The uploading state of a kind: "preparing" while an image is made smaller, then the share sent (0 to 1). */
type Progress = "preparing" | number;

export function uploadLabel(progress: Progress | null, hasFiles: boolean) {
  if (progress === "preparing") return "Preparing…";
  if (typeof progress === "number") return progress >= 1 ? "Checking…" : `Uploading ${Math.round(progress * 100)}%`;
  return hasFiles ? "Add another file" : "Upload file";
}

function KindRow({ kind, title, noteText, mine, available, full, busy, disabled, progress, message, dropEnabled, choose,
  photograph, dropped, remove }: {
  kind: DocumentKind; title: string; noteText: string; mine: UploadedDocument[]; available: boolean; full: boolean;
  busy: boolean; disabled: boolean; progress: Progress | null; message: string | null; dropEnabled: boolean;
  choose: () => void; photograph: () => void; dropped: (files: File[]) => void; remove: (doc: UploadedDocument, i: number) => void }) {
  const row = useRef<View>(null);
  const [over, setOver] = useState(false);
  useFileDrop(row, dropEnabled, dropped, setOver);
  const note = (label: string) => <Text style={[TYPE.textSm, { color: C.sand }]}>{label}</Text>;
  const ok = message === "Uploaded.";
  return <View ref={row} testID={"ob-docs-" + kind}
    style={{ borderBottomWidth: 1, borderColor: C.mist, paddingVertical: 12, paddingHorizontal: dropEnabled ? 10 : 0, gap: 8,
      ...(dropEnabled ? { borderWidth: 1, borderStyle: "dashed" as const, borderRadius: 8, marginBottom: 8,
        borderColor: over ? C.green : C.mist, backgroundColor: over ? C.greenTint : "transparent" } : {}) }}>
    <Text style={[TYPE.textMd, { color: C.white }]}>{title}</Text>
    {note(noteText)}
    {mine.map((doc, i) => <View key={doc.id} style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <Text style={[TYPE.textSm, body(600), { color: C.white, flexGrow: 1 }]}>
        {`File ${i + 1} · ${doc.type === "application/pdf" ? "PDF" : "Image"} · ${documentSize(doc.size)}`}</Text>
      <Btn small label="Remove" accessibilityLabel={`Remove ${title} file ${i + 1}`} disabled={busy || disabled}
        onPress={() => remove(doc, i)} />
    </View>)}
    {available && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
      <Btn small label={uploadLabel(progress, !!mine.length)} disabled={busy || disabled || full} onPress={choose} testID={"ob-upload-" + kind} />
      {Platform.OS !== "web" && <Btn small label="Take photo" disabled={busy || disabled || full} onPress={photograph} />}
      {dropEnabled && progress === null && note(over ? "Drop to upload" : "or drop a file here")}
    </View>}
    {typeof progress === "number" && <View accessibilityRole="progressbar" testID={"ob-progress-" + kind}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}
      style={{ height: 4, borderRadius: 2, backgroundColor: C.mist, overflow: "hidden" }}>
      <View style={{ height: 4, width: `${Math.round(progress * 100)}%` as `${number}%`, backgroundColor: C.green }} />
    </View>}
    {message ? <Text accessibilityRole={ok ? undefined : "alert"} style={[TYPE.textSm, { color: ok ? C.sand : C.red }]}>{message}</Text> : null}
  </View>;
}

export function DocumentsStep({ token, documents, setDocuments, available, disabled, setWorking, where = "draft" }: Props) {
  const [busy, setBusy] = useState<DocumentKind | "remove" | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [message, setMessage] = useState<{ kind?: DocumentKind; text: string } | null>(null);
  const note = (label: string) => <Text style={[TYPE.textSm, { color: C.sand }]}>{label}</Text>;
  const full = documents.length >= MAX_DOCUMENTS;
  const dropEnabled = Platform.OS === "web" && available && !disabled && !full && !busy;
  useNoStrayDrops(Platform.OS === "web" && available);

  if (!available && !documents.length) return <>
    {DOCUMENT_KINDS.map((d) => <View key={d.kind} style={{ borderBottomWidth: 1, borderColor: C.mist, paddingVertical: 12, gap: 6 }}>
      <Text style={[TYPE.textMd, { color: C.white }]}>{d.title}</Text>
      {note(d.note)}
      {note("Prepare for verification · no upload required now")}
    </View>)}
    {note("You can continue without uploading documents. Do not email identity documents, banking information or tax certificates unless TradeApp provides a verified secure channel.")}
  </>;

  async function send(kind: DocumentKind, file: () => Promise<Blob | null>) {
    if (busy || disabled) return;
    setBusy(kind); setWorking(true); setMessage(null); setProgress("preparing");
    try {
      const blob = await file();
      if (!blob) return;
      if (blob.size > MAX_DOCUMENT_MB * 1024 * 1024) { setMessage({ kind, text: `That file is larger than ${MAX_DOCUMENT_MB} MB. Upload a smaller copy.` }); return; }
      setProgress(0);
      const now = await uploadDocument(token, kind, blob, (sent) => setProgress(sent), where);
      setDocuments(() => now);
      setMessage({ kind, text: "Uploaded." });
    } catch (e) { setMessage({ kind, text: errorMessage(e) }); }
    finally { setBusy(null); setProgress(null); setWorking(false); }
  }
  const choose = (kind: DocumentKind) => send(kind, async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: TYPES, copyToCacheDirectory: true, multiple: false });
    const asset = res.canceled ? null : res.assets?.[0];
    if (!asset) return null;
    const type = asset.mimeType || (asset.name?.toLowerCase().endsWith(".pdf") ? "application/pdf" : "");
    if (type.startsWith("image/")) return smallerImage(asset.uri);
    if (Platform.OS === "web" && asset.file) return asset.file;
    return (await fetch(asset.uri)).blob();
  });
  const photograph = (kind: DocumentKind) => send(kind, async () => {
    const allowed = await ImagePicker.requestCameraPermissionsAsync();
    if (!allowed.granted) throw new Error("Allow camera access to photograph a document, or choose a file instead.");
    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 1 });
    const asset = res.canceled ? null : res.assets?.[0];
    return asset ? smallerImage(asset.uri) : null;
  });
  const dropped = (kind: DocumentKind, files: File[]) => {
    if (!files.length) return;
    if (files.length > 1) { setMessage({ kind, text: "Drop one file at a time." }); return; }
    void send(kind, () => droppedFile(files[0]));
  };
  async function remove(doc: UploadedDocument) {
    if (busy || disabled) return;
    setBusy("remove"); setWorking(true); setMessage(null);
    try { const left = await removeDocument(token, doc.id, where); setDocuments(() => left); }
    catch (e) { setMessage({ kind: doc.kind, text: errorMessage(e) }); }
    finally { setBusy(null); setWorking(false); }
  }

  return <>
    {DOCUMENT_KINDS.map((d) => <KindRow key={d.kind} kind={d.kind} title={d.title} noteText={d.note}
      mine={documents.filter((doc) => doc.kind === d.kind)} available={available} full={full} busy={!!busy} disabled={disabled}
      progress={busy === d.kind ? progress : null} message={message?.kind === d.kind ? message.text : null} dropEnabled={dropEnabled}
      choose={() => { void choose(d.kind); }} photograph={() => { void photograph(d.kind); }}
      dropped={(files) => dropped(d.kind, files)} remove={(doc) => { void remove(doc); }} />)}
    {!available && note("Adding files is unavailable right now. The files above will be sent with your application: remove any you don't want to send, or come back later to add more.")}
    {available && note(`Optional. PDF, JPEG or PNG, up to ${MAX_DOCUMENT_MB} MB each and ${MAX_DOCUMENTS} in all. Files are stored encrypted and seen only by the TradeApp team reviewing your application. Do not upload bank statements or identity documents unless we ask for them.`)}
    {available && full && note("You've reached the limit. Remove a file to add another.")}
  </>;
}
