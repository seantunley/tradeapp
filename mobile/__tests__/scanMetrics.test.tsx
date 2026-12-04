/** #261: the operations console's disc scan figures (7 and 30 days), and the client's fire-and-forget scan event. */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockApiFetch = jest.fn<(path: string, options?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: any) => mockApiFetch(path, options) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));

const { ScanView } = require("@/src/features/operations/views/ScanView");
const { recordScan } = require("@/src/features/scan/scanEvents");

const none = { total: 0, success_rate: null, median_ms: null };
const METRICS = { windows: [
  { days: 7, total: 4, success_rate: 0.75, median_ms: 2000, by_result: { live: 2, photo: 1, upload: 0, ocr: 0, manual: 1, cancelled: 0 },
    by_platform: { web: { total: 3, success_rate: 0.6667, median_ms: 2000 }, ios: { total: 1, success_rate: 1, median_ms: 2000 }, android: none } },
  { days: 30, total: 6, success_rate: 0.6667, median_ms: 2500, by_result: { live: 2, photo: 1, upload: 0, ocr: 1, manual: 1, cancelled: 1 },
    by_platform: { web: { total: 3, success_rate: 0.6667, median_ms: 2000 }, ios: { total: 1, success_rate: 1, median_ms: 2000 },
      android: { total: 2, success_rate: 0.5, median_ms: 9000 } } },
] };

describe("scan measurement", () => {
  beforeEach(() => { mockApiFetch.mockReset(); });

  test("console: success rate, share by result and platform, switching between 7 and 30 days", async () => {
    mockApiFetch.mockResolvedValue(METRICS);
    await render(<ScanView />);
    await waitFor(() => expect(screen.getByTestId("ops-scans")).toBeTruthy());
    expect(mockApiFetch.mock.calls[0][0]).toBe("/api/operations/scan-metrics");
    expect(screen.getByText("75%")).toBeTruthy();
    expect(screen.getByText("2 · 50%")).toBeTruthy(); // live
    expect(screen.getByText("0 scans · – read · –")).toBeTruthy(); // android, none this week
    await fireEvent.press(screen.getByText("30 days"));
    expect(screen.getByText("66.7%")).toBeTruthy();
    expect(screen.getByText("2 scans · 50% read · 9.0 s")).toBeTruthy();
  });

  test("recordScan sends only the measured fields and never throws", async () => {
    mockApiFetch.mockResolvedValue(null);
    recordScan({ result: "live", ms_to_result: 1234.6, stream: "1280x720", vin: "AHTKB3CD702614573" } as any);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    const [path, options] = mockApiFetch.mock.calls[0];
    expect(path).toBe("/api/scan-events");
    const body = JSON.parse(options.body);
    expect(Object.keys(body).sort()).toEqual(["browser", "ms_to_result", "platform", "result", "stream"]);
    expect(body).toMatchObject({ result: "live", ms_to_result: 1235, stream: "1280x720" });

    recordScan({ result: "manual", ms_to_result: Number.NaN, stream: "not a size" });
    expect(JSON.parse(mockApiFetch.mock.calls[1][1].body)).toMatchObject({ ms_to_result: null, stream: null });

    mockApiFetch.mockRejectedValueOnce(new Error("offline"));
    expect(() => recordScan({ result: "cancelled" })).not.toThrow();
    mockApiFetch.mockImplementationOnce(() => { throw new Error("boom"); });
    expect(() => recordScan({ result: "cancelled" })).not.toThrow();
  });
});
