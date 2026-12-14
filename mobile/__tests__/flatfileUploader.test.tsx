/** #542: uploading the vehicle catalogue file only previews it. The preview shows what would change and any warnings;
 *  "Replace the catalogue" confirms that preview, and with warnings only after "I understand" is ticked. */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";

const mockApi = jest.fn<(...a: any[]) => Promise<any>>();
const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock("@/src/api", () => ({ apiFetch: (...a: any[]) => mockApi(...a) }));
jest.mock("@/src/components/feedback/toast", () => ({
  toast: { success: (...a: any[]) => mockToast.success(...a), error: (...a: any[]) => mockToast.error(...a) },
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@/src/utils/haptics", () => ({ hapticTap: () => {}, hapticHeavy: () => {} }));

import FlatfileUploader from "@/src/components/admin/FlatfileUploader";

const anything: any = new Proxy({}, { get: () => ({}) });
const colours: any = new Proxy({}, { get: () => "#000" });
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const WARNING = "This file has no 2026 or 2027 vehicles; the current catalogue has 2,086. It may be an old file.";
const NOTE = "55 vehicles in this file have no fuel type or no transmission.";

function preview(warnings: string[]) {
  return { filename: "TU-FlatFile.csv", summary: "25,772 vehicles: 1,407 new, 3,551 removed, 2,644 updated",
           warnings, notes: [NOTE], token: "tok-1" };
}

async function upload(warnings: string[]) {
  mockApi.mockResolvedValueOnce(preview(warnings));
  const onDone = jest.fn();
  await render(<FlatfileUploader onDone={onDone} colors={colours} styles={anything} />);
  const [input] = screen.container.queryAll((n) => n.props["data-testid"] === "flatfile-input");
  await act(async () => input.props.onChange({ target: { files: [new File(["csv"], "TU-FlatFile.csv")] } }));
  await tick();
  expect(mockToast.error.mock.calls.map((c: any) => String(c[1]))).toEqual([]);
  await screen.findByTestId("flatfile-preview");
  return onDone;
}

let restoreOS: () => void = () => {};
beforeEach(() => {
  const os = jest.replaceProperty(Platform, "OS", "web" as any);  // the admin cockpit is on the web: a file input
  restoreOS = () => os.restore();
  mockApi.mockReset();
  mockToast.success.mockReset();
  mockToast.error.mockReset();
});
afterEach(() => restoreOS());

describe("catalogue file uploader", () => {
  it("shows the preview, and replaces only after 'I understand' when there are warnings", async () => {
    const onDone = await upload([WARNING]);
    expect(mockApi.mock.calls[0][0]).toBe("/api/admin/vehicle-specs/upload-flatfile");
    expect(screen.getByTestId("flatfile-preview-summary")).toHaveTextContent(preview([]).summary);
    expect(screen.getByTestId("flatfile-preview-warning")).toHaveTextContent(WARNING);
    expect(onDone).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("flatfile-replace"));  // not ticked: nothing is sent
    expect(mockApi).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId("flatfile-understand"));
    mockApi.mockResolvedValueOnce({ summary: "25,772 vehicles: 1,407 new, 3,551 removed, 2,644 updated" });
    await fireEvent.press(screen.getByTestId("flatfile-replace"));
    await tick();
    expect(mockApi.mock.calls[1][0]).toBe("/api/admin/vehicle-specs/upload-flatfile/confirm");
    expect(JSON.parse(mockApi.mock.calls[1][1].body)).toEqual({ token: "tok-1", acknowledged: true });
    expect(onDone).toHaveBeenCalled();
    expect(screen.queryByTestId("flatfile-preview")).toBeNull();
  });

  it("needs no tick without warnings", async () => {
    await upload([]);
    expect(screen.getByTestId("flatfile-preview-note")).toHaveTextContent(NOTE);
    expect(screen.queryByTestId("flatfile-understand")).toBeNull();
    mockApi.mockResolvedValueOnce({ summary: "done", file_saved: false });
    await fireEvent.press(screen.getByTestId("flatfile-replace"));
    await tick();
    expect(JSON.parse(mockApi.mock.calls[1][1].body)).toEqual({ token: "tok-1", acknowledged: false });
    expect(String(mockToast.success.mock.calls[0][1])).toMatch(/could not be saved; the catalogue itself is updated/);
  });

  it("Cancel drops the preview and sends nothing", async () => {
    await upload([WARNING]);
    await fireEvent.press(screen.getByTestId("flatfile-cancel"));
    expect(screen.queryByTestId("flatfile-preview")).toBeNull();
    expect(mockApi).toHaveBeenCalledTimes(1);
  });
});
