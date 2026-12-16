/** #728 review: removing a supporting document holds the wizard (no Continue or Submit) until the removal has ended,
 *  failed or not, and a failed removal keeps the file listed with the reason shown. */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockApi = jest.fn<any>();
jest.mock("@/src/api", () => ({ apiFetch: (...a: unknown[]) => mockApi(...a) }));

import { DocumentsStep, droppedFile, uploadLabel } from "@/src/redesign/onboarding/DocumentsStep";
import { documentSummary, uploadDocument, type UploadedDocument } from "@/src/redesign/onboarding/draft";

const doc: UploadedDocument = { id: "a".repeat(32), kind: "address", label: "Proof of trading address", type: "application/pdf",
  size: 2048, uploaded_at: "2026-12-15T18:00:00+00:00" };

function setup() {
  const working: boolean[] = [];
  let documents = [doc];
  const setDocuments = jest.fn((update: (d: UploadedDocument[]) => UploadedDocument[]) => { documents = update(documents); });
  return { working, setDocuments, documents: () => documents,
    el: <DocumentsStep token={"t".repeat(64)} documents={[doc]} setDocuments={setDocuments} available disabled={false}
      setWorking={(on) => working.push(on)} /> };
}

describe("DocumentsStep removal", () => {
  it("holds the wizard while a removal is on its way and releases it when it fails", async () => {
    let fail!: (e: Error) => void;
    mockApi.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    const s = setup();
    await render(s.el);
    fireEvent.press(screen.getByLabelText("Remove Proof of dealership trading address file 1"));
    await waitFor(() => expect(s.working).toEqual([true]));
    expect(mockApi.mock.calls[0][0]).toBe("/api/access-requests/draft/documents/delete");
    fail(new Error("That document was already removed."));
    await waitFor(() => expect(s.working).toEqual([true, false]));
    expect(s.setDocuments).not.toHaveBeenCalled();
    expect(await screen.findByText("That document was already removed.")).toBeTruthy();
  });

  it("releases the wizard after a removal that worked", async () => {
    mockApi.mockImplementation(async () => ({ documents: [] }));
    const s = setup();
    await render(s.el);
    fireEvent.press(screen.getByLabelText("Remove Proof of dealership trading address file 1"));
    await waitFor(() => expect(s.working).toEqual([true, false]));
    expect(s.documents()).toEqual([]);
  });
});

describe("DocumentsStep when uploads are off on the server", () => {
  it("still lists a resumed draft's files, lets them be removed and offers no upload", async () => {
    mockApi.mockImplementation(async () => ({ documents: [] }));
    const working: boolean[] = [];
    let documents = [doc];
    await render(<DocumentsStep token={"t".repeat(64)} documents={[doc]} available={false} disabled={false}
      setDocuments={(update) => { documents = update(documents); }} setWorking={(on) => working.push(on)} />);
    expect(screen.getByText(/File 1 · PDF/)).toBeTruthy();
    expect(screen.queryByTestId("ob-upload-address")).toBeNull();
    expect(screen.getByText(/Adding files is unavailable right now/)).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Remove Proof of dealership trading address file 1"));
    await waitFor(() => expect(working).toEqual([true, false]));
    expect(documents).toEqual([]);
  });

  it("keeps the Review summary for files the draft holds", () => {
    expect(documentSummary([doc], false)).toBe("1 file uploaded");
    expect(documentSummary([doc, { ...doc, id: "b".repeat(32) }], true)).toBe("2 files uploaded");
    expect(documentSummary([], true)).toBe("None uploaded (optional)");
    expect(documentSummary([], false)).toBeNull();
  });
});

describe("upload progress and dropped files (#1151)", () => {
  class FakeXhr {
    static last: FakeXhr;
    upload: { onprogress?: (e: any) => void } = {};
    headers: Record<string, string> = {};
    status = 0; responseText = ""; timeout = 0; url = ""; body: unknown;
    onload?: () => void; onerror?: () => void; ontimeout?: () => void;
    constructor() { FakeXhr.last = this; }
    open(_m: string, url: string) { this.url = url; }
    setRequestHeader(k: string, v: string) { this.headers[k] = v; }
    send(body: unknown) { this.body = body; }
  }

  it("reports the share sent and returns the server list", async () => {
    const real = (global as any).XMLHttpRequest;
    (global as any).XMLHttpRequest = FakeXhr;
    try {
      const seen: number[] = [];
      const blob = new Blob(["%PDF-1.4"], { type: "application/pdf" });
      const done = uploadDocument("t".repeat(64), "address", blob, (s) => seen.push(s));
      const xhr = FakeXhr.last;
      expect(xhr.url).toMatch(/\/api\/access-requests\/draft\/documents\?kind=address$/);
      expect(xhr.headers["X-Draft-Token"]).toBe("t".repeat(64));
      expect(xhr.headers["Content-Type"]).toBe("application/pdf");
      expect(xhr.body).toBe(blob);
      xhr.upload.onprogress!({ lengthComputable: true, loaded: 25, total: 100 });
      xhr.upload.onprogress!({ lengthComputable: false, loaded: 50, total: 0 });
      xhr.status = 201; xhr.responseText = JSON.stringify({ document: doc, documents: [doc] });
      xhr.onload!();
      expect(await done).toEqual([doc]);
      expect(seen).toEqual([0.25, 1]);
    } finally { (global as any).XMLHttpRequest = real; }
  });

  it("shows the server reason when an upload is refused, and a plain message when the connection drops", async () => {
    const real = (global as any).XMLHttpRequest;
    (global as any).XMLHttpRequest = FakeXhr;
    try {
      const refused = uploadDocument("t".repeat(64), "other", new Blob(["x"]), () => undefined);
      FakeXhr.last.status = 422; FakeXhr.last.responseText = JSON.stringify({ detail: "Upload a PDF, JPEG or PNG file." });
      FakeXhr.last.onload!();
      await expect(refused).rejects.toThrow("Upload a PDF, JPEG or PNG file.");
      const lost = uploadDocument("t".repeat(64), "other", new Blob(["x"]), () => undefined);
      FakeXhr.last.onerror!();
      await expect(lost).rejects.toThrow(/didn.t finish/);
    } finally { (global as any).XMLHttpRequest = real; }
  });

  it("refuses a dropped file of another type before any upload", async () => {
    const file = Object.assign(new Blob(["hello"], { type: "text/plain" }), { name: "notes.txt" }) as File;
    await expect(droppedFile(file)).rejects.toThrow("Upload a PDF, JPEG or PNG file.");
    const pdf = Object.assign(new Blob(["%PDF-1.4"], { type: "" }), { name: "Registration.PDF" }) as File;
    await expect(droppedFile(pdf)).resolves.toBe(pdf);
  });

  it("labels the upload button by its stage", () => {
    expect(uploadLabel(null, false)).toBe("Upload file");
    expect(uploadLabel(null, true)).toBe("Add another file");
    expect(uploadLabel("preparing", false)).toBe("Preparing…");
    expect(uploadLabel(0.456, false)).toBe("Uploading 46%");
    expect(uploadLabel(1, false)).toBe("Checking…");
  });
});
