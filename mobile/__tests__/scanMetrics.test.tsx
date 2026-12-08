/** #261: the operations console's disc scan figures (7 and 30 days), and the client's fire-and-forget scan event. */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockApiFetch = jest.fn<(path: string, options?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: any) => mockApiFetch(path, options) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));

const { ScanView } = require("@/src/features/operations/views/ScanView");
const { recordScan, browserFamily } = require("@/src/features/scan/scanEvents");

const none = { total: 0, success_rate: null, median_ms: null };
const METRICS = { windows: [
  { days: 7, total: 4, success_rate: 0.75, median_ms: 2000, by_result: { live: 2, photo: 1, upload: 0, ocr: 0, manual: 1, cancelled: 0 },
    median_sample: 3, median_capped: false,
    by_platform: { web: { total: 3, success_rate: 0.6667, median_ms: 2000 }, ios: { total: 1, success_rate: 1, median_ms: 2000 }, android: none },
    server: { total: 7, by_result: { barcode: 4, ocr: 1, no_read: 0, invalid_image: 0, too_large: 0, busy: 2, timeout: 0, ai_unavailable: 0, error: 0 },
      by_pass: { "turned-0": 3, "turned-0-enlarged": 0, middle: 1 }, median_decode_ms: 900, median_sample: 2000, median_capped: true,
      dropped_since_start: 3 } },
  { days: 30, total: 6, success_rate: 0.6667, median_ms: 2500, by_result: { live: 2, photo: 1, upload: 0, ocr: 1, manual: 1, cancelled: 1 },
    median_sample: 4, median_capped: false,
    by_platform: { web: { total: 3, success_rate: 0.6667, median_ms: 2000 }, ios: { total: 1, success_rate: 1, median_ms: 2000 },
      android: { total: 2, success_rate: 0.5, median_ms: 9000 } } },
] };
const EMPTY = { windows: [7, 30].map((days) => ({ days, ...none, median_sample: 0, median_capped: false,
  by_result: { live: 0, photo: 0, upload: 0, ocr: 0, manual: 0, cancelled: 0 }, by_platform: { web: none, ios: none, android: none } })) };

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
    // The server's photo decodes: how they ended, which pass read the barcode, median time.
    // Overload is said as such, never as "not read"; outcomes that didn't happen are left out.
    expect(screen.getByText("7 photos · Barcode 4 · Text reading 1 · Not read 0 · Reader busy 2 · median decode 0.9 s (latest 2000)")).toBeTruthy();
    expect(screen.getByTestId("scan-pass-turned-0-enlarged")).toBeTruthy(); // a pass that read nothing is shown, not left out
    expect(screen.getByTestId("scan-server-dropped").props.children).toMatch(/^3 not recorded since this server started/);
    expect(screen.getByText("3 · 75%")).toBeTruthy(); // turned-0 read 3 of the 4 barcodes
    expect(screen.getByTestId("scan-pass-middle")).toBeTruthy();
    await fireEvent.press(screen.getByText("30 days"));
    expect(screen.queryByTestId("scan-server")).toBeNull(); // an older server sends none
    expect(screen.getByText("66.7%")).toBeTruthy();
    expect(screen.getByText("2 scans · 50% read · 9.0 s")).toBeTruthy();
  });

  test("console: says it is collecting, not 0%, while no scan has been recorded", async () => {
    mockApiFetch.mockResolvedValue(EMPTY);
    await render(<ScanView />);
    await waitFor(() => expect(screen.getByTestId("ops-scans-collecting")).toBeTruthy());
    expect(screen.getByText("Collecting: no disc scans recorded yet")).toBeTruthy();
    expect(screen.queryByTestId("scan-success")).toBeNull();
  });

  test("browser family is a closed list", () => {
    const ua = {
      chrome: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      edge: "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      samsung: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36",
      safari: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      firefox: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
    };
    for (const [want, s] of Object.entries(ua)) expect(browserFamily(s)).toBe(want);
    expect(browserFamily("Mozilla/5.0 (iPhone) CriOS/131.0 Mobile Safari/604.1")).toBe("chrome");
    expect(browserFamily("Opera/9.80 OPR/100")).toBe("other");
    expect(browserFamily("")).toBe("other");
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

    expect(["chrome", "safari", "firefox", "edge", "samsung", "other", null]).toContain(body.browser);

    recordScan({ result: "manual", ms_to_result: Number.NaN, stream: "not a size" });
    expect(JSON.parse(mockApiFetch.mock.calls[1][1].body)).toMatchObject({ ms_to_result: null, stream: null });
    recordScan({ result: "manual", stream: "9000x720" });
    expect(JSON.parse(mockApiFetch.mock.calls[2][1].body)).toMatchObject({ stream: null });

    mockApiFetch.mockRejectedValueOnce(new Error("offline"));
    expect(() => recordScan({ result: "cancelled" })).not.toThrow();
    mockApiFetch.mockImplementationOnce(() => { throw new Error("boom"); });
    expect(() => recordScan({ result: "cancelled" })).not.toThrow();
  });
});
