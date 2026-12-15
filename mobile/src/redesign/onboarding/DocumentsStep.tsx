/** Supporting documents step (#728): choose a PDF or image (or take a photo on a phone) for each kind of document.
 * Images are made smaller on the device before upload; every file goes up on its own, as its bytes. Optional: an
 * application can be sent without them. Without private storage on the server the step only lists what to prepare,
 * unless the draft already holds files: those stay listed and removable, so nothing is sent unseen (#728 review). */
import React, { useState } from "react";
import { Platform, Text, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { Btn } from "../ui";
import { C } from "../tokens";
import { TYPE, body } from "../fonts";
import { DOCUMENT_KINDS, DocumentKind, MAX_DOCUMENTS, MAX_DOCUMENT_MB, UploadedDocument, documentSize, errorMessage,
  removeDocument, uploadDocument } from "./draft";

const IMAGE_EDGE = 2400; // px, long edge: an A4 page stays readable
const TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

type Props = { token: string; documents: UploadedDocument[]; setDocuments: (update: (d: UploadedDocument[]) => UploadedDocument[]) => void;
  available: boolean; disabled: boolean;
  /** On while an upload or a removal is on its way: the wizard holds navigation and Submit until it ends (#728 review). */
  setWorking: (on: boolean) => void };

/** A picked or photographed image as a JPEG no larger than IMAGE_EDGE on its long edge. */
async function smallerImage(uri: string): Promise<Blob> {
  const first = await ImageManipulator.manipulateAsync(uri, [], {});
  const resize = Math.max(first.width, first.height) > IMAGE_EDGE
    ? [first.width >= first.height ? { resize: { width: IMAGE_EDGE } } : { resize: { height: IMAGE_EDGE } }] : [];
  const out = await ImageManipulator.manipulateAsync(uri, resize, { compress: 0.8, format: ImageManipulator.SaveFormat.JPEG });
  return (await fetch(out.uri)).blob();
}

export function DocumentsStep({ token, documents, setDocuments, available, disabled, setWorking }: Props) {
  const [busy, setBusy] = useState<DocumentKind | "remove" | null>(null);
  const [message, setMessage] = useState<{ kind?: DocumentKind; text: string } | null>(null);
  const note = (label: string) => <Text style={[TYPE.textSm, { color: C.sand }]}>{label}</Text>;
  const full = documents.length >= MAX_DOCUMENTS;

  if (!available && !documents.length) return <>
    {DOCUMENT_KINDS.map((d) => <View key={d.kind} style={{ borderBottomWidth: 1, borderColor: C.mist, paddingVertical: 12, gap: 6 }}>
      <Text style={[TYPE.textMd, { color: C.white }]}>{d.title}</Text>
      {note(d.note)}
      {note("Prepare for verification · no upload required now")}
    </View>)}
    {note("You can continue without uploading documents. Do not email identity documents, banking information or tax certificates unless TradeAPP provides a verified secure channel.")}
  </>;

  async function send(kind: DocumentKind, file: () => Promise<Blob | null>) {
    if (busy || disabled) return;
    setBusy(kind); setWorking(true); setMessage(null);
    try {
      const blob = await file();
      if (!blob) return;
      if (blob.size > MAX_DOCUMENT_MB * 1024 * 1024) { setMessage({ kind, text: `That file is larger than ${MAX_DOCUMENT_MB} MB. Upload a smaller copy.` }); return; }
      const now = await uploadDocument(token, kind, blob);
      setDocuments(() => now);
      setMessage({ kind, text: "Uploaded." });
    } catch (e) { setMessage({ kind, text: errorMessage(e) }); }
    finally { setBusy(null); setWorking(false); }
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
  async function remove(doc: UploadedDocument) {
    if (busy || disabled) return;
    setBusy("remove"); setWorking(true); setMessage(null);
    try { const left = await removeDocument(token, doc.id); setDocuments(() => left); }
    catch (e) { setMessage({ kind: doc.kind, text: errorMessage(e) }); }
    finally { setBusy(null); setWorking(false); }
  }

  return <>
    {DOCUMENT_KINDS.map((d) => {
      const mine = documents.filter((doc) => doc.kind === d.kind);
      return <View key={d.kind} style={{ borderBottomWidth: 1, borderColor: C.mist, paddingVertical: 12, gap: 8 }} testID={"ob-docs-" + d.kind}>
        <Text style={[TYPE.textMd, { color: C.white }]}>{d.title}</Text>
        {note(d.note)}
        {mine.map((doc, i) => <View key={doc.id} style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Text style={[TYPE.textSm, body(600), { color: C.white, flexGrow: 1 }]}>
            {`File ${i + 1} · ${doc.type === "application/pdf" ? "PDF" : "Image"} · ${documentSize(doc.size)}`}</Text>
          <Btn small label="Remove" accessibilityLabel={`Remove ${d.title} file ${i + 1}`} disabled={!!busy || disabled}
            onPress={() => { void remove(doc); }} />
        </View>)}
        {available && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Btn small label={busy === d.kind ? "Uploading…" : mine.length ? "Add another file" : "Upload file"}
            disabled={!!busy || disabled || full} onPress={() => { void choose(d.kind); }} testID={"ob-upload-" + d.kind} />
          {Platform.OS !== "web" && <Btn small label="Take photo" disabled={!!busy || disabled || full} onPress={() => { void photograph(d.kind); }} />}
        </View>}
        {message?.kind === d.kind ? <Text accessibilityRole={message.text === "Uploaded." ? undefined : "alert"}
          style={[TYPE.textSm, { color: message.text === "Uploaded." ? C.sand : C.red }]}>{message.text}</Text> : null}
      </View>;
    })}
    {!available && note("Adding files is unavailable right now. The files above will be sent with your application: remove any you don't want to send, or come back later to add more.")}
    {available && note(`Optional. PDF, JPEG or PNG, up to ${MAX_DOCUMENT_MB} MB each and ${MAX_DOCUMENTS} in all. Files are stored encrypted and seen only by the TradeAPP team reviewing your application. Do not upload bank statements or identity documents unless we ask for them.`)}
    {available && full && note("You've reached the limit. Remove a file to add another.")}
  </>;
}
