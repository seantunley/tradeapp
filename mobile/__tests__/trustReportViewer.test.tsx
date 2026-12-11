import React from "react";
import { Platform } from "react-native";
import { render, screen } from "@testing-library/react-native";

import { TrustReportSheet } from "@/src/redesign/TrustReportSheet";

jest.mock("@/src/utils/authedPdf", () => ({ fetchAuthedPdf: jest.fn(async () => new Blob(["%PDF"], { type: "application/pdf" })) }));

const os = Platform.OS;
beforeAll(() => {
  Platform.OS = "web";
  (URL as unknown as { createObjectURL: () => string }).createObjectURL = () => "blob:report";
  (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined;
});
afterAll(() => { Platform.OS = os; });
afterEach(() => { delete (navigator as { pdfViewerEnabled?: boolean }).pdfViewerEnabled; });

const sheet = () => render(<TrustReportSheet path="/api/submissions/s1/pdf" filename="r.pdf" onClose={() => undefined} />);

it("shows the report in the page when the browser can show PDFs", async () => {
  (navigator as { pdfViewerEnabled?: boolean }).pdfViewerEnabled = true;
  await sheet();
  expect(await screen.findByTestId("trust-report-print")).toBeTruthy();
  expect(screen.queryByText("Your browser downloads reports instead of showing them")).toBeNull();
});

it("says to download it, instead of a blank box, when the browser downloads PDFs (#882)", async () => {
  (navigator as { pdfViewerEnabled?: boolean }).pdfViewerEnabled = false;
  await sheet();
  expect(await screen.findByText("Your browser downloads reports instead of showing them")).toBeTruthy();
  expect(screen.getByTestId("trust-report-download")).toBeTruthy();
});
