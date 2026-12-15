/** #728 review: removing a supporting document holds the wizard (no Continue or Submit) until the removal has ended,
 *  failed or not, and a failed removal keeps the file listed with the reason shown. */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockApi = jest.fn<any>();
jest.mock("@/src/api", () => ({ apiFetch: (...a: unknown[]) => mockApi(...a) }));

import { DocumentsStep } from "@/src/redesign/onboarding/DocumentsStep";
import type { UploadedDocument } from "@/src/redesign/onboarding/draft";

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
