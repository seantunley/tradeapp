/** Advertising in the cockpit: one slot's advert can't be saved over another's, and closing the file window is no upload (#1499). */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";

const mockFetch = jest.fn<(path: string, o?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, o?: any) => mockFetch(path, o), listImageUri: () => null }));
jest.mock("@/src/components/brand/TradeAppLoading", () => ({ TradeAppLoading: () => null }));

const slot = (n: number, d: string) => ({ slot_number: n, dealership_id: d, dealership_name: d, active: true, has_image: true,
  image_base64: "data:image/png;base64," + d, duration_months: 1 });
const answers: Record<number, () => void> = {};
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const before = Platform.OS;
const open = async () => {
  const Screen = require("@/src/components/AdminAdvertisingScreen").default;
  await render(<Screen />);
  await screen.findByTestId("ads-slot-3");
};

let bare = {};
beforeEach(() => {
  bare = {};
  Object.defineProperty(Platform, "OS", { value: "web", configurable: true, writable: true });
  mockFetch.mockReset().mockImplementation(async (path, o) => {
    if (path === "/api/admin/ads?light=1") return { slots: [slot(3, "d3"), slot(4, "d4")] };
    if (path.startsWith("/api/admin/dealerships")) return { dealerships: [{ id: "d3", name: "Three Motors" }, { id: "d4", name: "Four Motors" }] };
    if (o?.method) return {};
    const n = Number(path.split("/").pop());
    return new Promise((r) => { answers[n] = () => r({ slot: { ...slot(n, "d" + n), ...bare } }); });
  });
});
afterEach(() => { Object.defineProperty(Platform, "OS", { value: before, configurable: true, writable: true }); });

test("two quick presses open the last slot pressed, whichever answer comes first", async () => {
  await open();
  await fireEvent.press(screen.getByLabelText("Edit slot 3"));
  await fireEvent.press(screen.getByLabelText("Edit slot 4"));
  expect(screen.getByLabelText("Edit slot 4").props.accessibilityState).toMatchObject({ disabled: true }); // busy
  await act(async () => { answers[4](); });
  await wait();
  await act(async () => { answers[3](); });
  await wait();
  await fireEvent.press(screen.getByText(/^(Extend|Save) placement$/));
  await wait();
  const [path, options] = mockFetch.mock.calls.find(([, o]) => o?.method === "PUT")!;
  expect(path).toBe("/api/admin/ads/4");
  expect(JSON.parse(options.body)).toMatchObject({ dealership_id: "d4", image_base64: "data:image/png;base64,d4" });
});

const edit = async () => {
  await open();
  await fireEvent.press(screen.getByLabelText("Edit slot 3"));
  await act(async () => { answers[3](); });
  await wait();
};
const put = () => JSON.parse(mockFetch.mock.calls.find(([, o]) => o?.method === "PUT")![1].body);

test("a running booking adds no month on its own, and another dealership's replaces it openly (#1614)", async () => {
  await edit();
  expect(screen.getByTestId("ads-months")).toHaveTextContent("0");
  await fireEvent.press(screen.getByLabelText("Remove"));
  expect(screen.getByTestId("ads-months")).toHaveTextContent("0");
  expect(screen.queryByTestId("ads-replaces")).toBeNull();
  await fireEvent.press(screen.getByText("Save placement"));
  await wait();
  expect(put()).toMatchObject({ dealership_id: "d3", duration_months: 0 });
});

test("another dealership over a running booking needs its own month and says where the old one goes (#1614)", async () => {
  await edit();
  await fireEvent.press(screen.getByText("Three Motors"));
  await fireEvent.press(screen.getByText("Four Motors"));
  expect(screen.getByTestId("ads-months")).toHaveTextContent("1");
  expect(screen.getByTestId("ads-replaces")).toHaveTextContent(/moves to the trash and can be restored/);
  await fireEvent.press(screen.getByText("Save placement"));
  await wait();
  expect(put()).toMatchObject({ dealership_id: "d4", duration_months: 1 });
});

test("a booking without an image can be cleared (#1614)", async () => {
  bare = { has_image: false, image_base64: null };
  await edit();
  await fireEvent.press(await screen.findByText("Clear slot"));
  await wait();
  expect(mockFetch).toHaveBeenCalledWith("/api/admin/ads/3", { method: "DELETE" });
});

test("closing the file window without a file leaves the upload button ready", async () => {
  const input: any = { click: jest.fn() };
  (globalThis as any).document = { createElement: () => input };
  try {
    await open();
    await fireEvent.press(screen.getByLabelText("Edit slot 3"));
    await act(async () => { answers[3](); });
    await fireEvent.press(screen.getByText("Replace image"));
    await wait();
    expect(input.click).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Replace image")).toBeTruthy(); // not the loading sign, also in a browser that never says "cancel"
    input.oncancel?.();
    await wait();
    expect(screen.getByText("Replace image")).toBeTruthy();
  } finally {
    delete (globalThis as any).document;
  }
});

test("planning an advert previews the chosen location and never sends a publish or tracking request", async () => {
  mockFetch.mockImplementation(async (path, o) => {
    if (path === "/api/admin/ads?light=1") return { slots: [], campaign_limit: 50, campaigns: [], delivery_enabled: false };
    if (path.startsWith("/api/admin/dealerships")) return { dealerships: [] };
    if (o?.method === "PUT") return {};
    throw new Error("Unexpected request");
  });
  const Screen = require("@/src/components/AdminAdvertisingScreen").default;
  await render(<Screen />);
  await fireEvent.press(await screen.findByLabelText("Valuation History"));
  expect(screen.getByText("Moving stock between branches?")).toBeTruthy();
  expect(screen.getByText("Sponsored")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("New campaign"));
  await fireEvent.press(screen.getByLabelText("Save campaign"));
  expect(screen.getByText("Enter an advertiser and headline.")).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Advertiser"), "Test Motors");
  await fireEvent.changeText(screen.getByLabelText("Headline"), "Move stock");
  await fireEvent.changeText(screen.getByLabelText("Start (SAST)"), "2027-02-29");
  await fireEvent.press(screen.getByLabelText("Save campaign"));
  expect(screen.getByText(/Use YYYY-MM-DD/)).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Start (SAST)"), "2027-02-01");
  await fireEvent.changeText(screen.getByLabelText("End (SAST)"), "2027-02-28");
  await fireEvent.press(screen.getByLabelText("Planned"));
  await fireEvent.press(screen.getByLabelText("Save campaign"));
  await wait();
  const writes = mockFetch.mock.calls.filter(([, o]) => o?.method);
  expect(writes).toHaveLength(1);
  expect(writes[0][0]).toBe("/api/admin/ads/11");
  expect(JSON.parse(writes[0][1].body)).toEqual({ revision: null, campaign: {
    advertiser: "Test Motors", headline: "Move stock", placement: "history_footer", state: "planned",
    detail: "", action: "", start: "2027-02-01", end: "2027-02-28",
  } });
  expect(mockFetch.mock.calls.every(([path]) => path.startsWith("/api/admin/"))).toBe(true);
  expect(screen.queryByText("Publish")).toBeNull();
});

const openStudio = async () => {
  mockFetch.mockImplementation(async path => path.startsWith("/api/admin/dealerships")
    ? { dealerships: [] } : { slots: [], campaign_limit: 50, campaigns: [], delivery_enabled: false });
  const Screen = require("@/src/components/AdminAdvertisingScreen").default;
  await render(<Screen />);
  await screen.findByLabelText("New campaign");
};

const refused = (reason?: string) => Object.assign(new Error("[object Object]"), {
  data: { detail: [{ msg: "Field required" }, ...(reason ? [{ msg: "Value error, " + reason }] : [])] },
});

test("a refused destination shows the campaign reason and keeps the editor open", async () => {
  await openStudio();
  await fireEvent.press(screen.getByLabelText("New campaign"));
  await fireEvent.changeText(screen.getByLabelText("Advertiser"), "Test Motors");
  await fireEvent.changeText(screen.getByLabelText("Headline"), "Move stock");
  await fireEvent.press(screen.getByLabelText("Learn more"));
  await fireEvent.changeText(screen.getByLabelText("HTTPS destination"), "example.com");
  const reason = "Use a plain HTTPS destination on the advertiser's domain.";
  mockFetch.mockRejectedValueOnce(refused(reason));
  await fireEvent.press(screen.getByLabelText("Save campaign"));
  expect(await screen.findByText(reason)).toBeTruthy();
  expect(screen.getByDisplayValue("example.com")).toBeTruthy();
});

test("advertiser errors skip unrelated validation entries and provide a fallback", async () => {
  await openStudio();
  await fireEvent.press(screen.getByLabelText("Advertisers"));
  await fireEvent.press(screen.getByLabelText("New advertiser"));
  await fireEvent.changeText(screen.getByLabelText("Business name"), "Test Motors");
  await fireEvent.changeText(screen.getByLabelText("Approved domain"), "https://example.com");
  const reason = "Use a domain without a protocol, port or path.";
  mockFetch.mockRejectedValueOnce(refused(reason)).mockRejectedValueOnce(refused());
  await fireEvent.press(screen.getByLabelText("Save advertiser"));
  expect(await screen.findByText(reason)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Save advertiser"));
  expect(await screen.findByText("Check the details and try again.")).toBeTruthy();
});

test("two planned campaigns sharing a last day show a warning and a duplicate starts as a draft", async () => {
  const campaigns = [11, 12].map((slot_number, i) => ({ slot_number, updated_at: "rev", campaign: {
    advertiser: "Test Motors", headline: "Repair " + i, detail: "", action: "", state: "planned", placement: "recon_footer",
    start: i ? "2099-01-31" : "2099-01-01", end: "2099-01-31",
  } }));
  mockFetch.mockImplementation(async (path) => path === "/api/admin/ads?light=1" ? { slots: [], campaign_limit: 50, campaigns } : {});
  const Screen = require("@/src/components/AdminAdvertisingScreen").default;
  await render(<Screen />);
  expect(await screen.findAllByText("Overlapping plans")).toHaveLength(2);
  await fireEvent.changeText(screen.getByLabelText("Search campaigns"), "Repair 1");
  expect(screen.queryByText("Repair 0")).toBeNull();
  await fireEvent.press(screen.getByLabelText("Duplicate"));
  await fireEvent.press(screen.getByLabelText("Save campaign"));
  await wait();
  const [path, options] = mockFetch.mock.calls.find(([, o]) => o?.method === "PUT")!;
  expect(path).toBe("/api/admin/ads/13");
  expect(JSON.parse(options.body)).toMatchObject({ revision: null, campaign: { state: "draft", headline: "Repair 1" } });
});

test("the eight placement previews, advertiser and rate tools stay inside the admin beta", async () => {
  mockFetch.mockImplementation(async path => path === "/api/admin/ads?light=1" ?
    { slots: [], campaign_limit: 50, campaigns: [], profiles: [] } : {});
  const Screen = require("@/src/components/AdminAdvertisingScreen").default;
  await render(<Screen />);
  await screen.findByLabelText("Planner");
  for (const label of ["Home dashboard", "Give Cover", "My Valuations", "Recon suppliers",
    "Valuation History", "Reports", "Trading Desk", "Partner Offers"]) {
    await fireEvent.press(screen.getByLabelText(label));
    expect(screen.getByText("Sponsored")).toBeTruthy();
  }
  await fireEvent.press(screen.getByLabelText("Advertisers"));
  await fireEvent.press(screen.getByLabelText("New advertiser"));
  await fireEvent.changeText(screen.getByLabelText("Business name"), "Test Partner");
  await fireEvent.press(screen.getByLabelText("approved"));
  await fireEvent.press(screen.getByLabelText("Save advertiser"));
  await wait();
  await fireEvent.press(await screen.findByLabelText("Rate cards"));
  await fireEvent.press(screen.getByLabelText("Price Give Cover"));
  await fireEvent.changeText(screen.getByLabelText("Daily price (ZAR)"), "99.99");
  await fireEvent.press(screen.getByLabelText("Save rate"));
  await wait();
  const writes = mockFetch.mock.calls.filter(([, o]) => o?.method);
  expect(writes.map(([path]) => path)).toEqual(["/api/admin/ads/61", "/api/admin/ads/165"]);
  expect(JSON.parse(writes[0][1].body).profile).toMatchObject({ name: "Test Partner", status: "approved" });
  expect(JSON.parse(writes[1][1].body).rate).toEqual({ placement: "cover_inline", capacity: 1, daily_cents: 9999 });
});

test("saved campaigns need confirmation and reports label all exported traffic", async () => {
  const campaign = { advertiser: "Test", profile_id: 61, placement: "home_partner", state: "planned",
    start: "2099-01-01", end: "2099-01-03", headline: "=example", action: "", detail: "" };
  const plan = { slot_number: 11, updated_at: "rev", campaign };
  mockFetch.mockImplementation(async path => path === "/api/admin/ads?light=1" ?
    { slots: [], campaign_limit: 50, campaigns: [plan],
      profiles: [{ slot_number: 61, profile: { status: "approved", name: "Test" } }],
      rates: [{ rate: { placement: "home_partner", daily_cents: 500, capacity: 1 } }] } : {});
  const Screen = require("@/src/components/AdminAdvertisingScreen").default;
  await render(<Screen />);
  await fireEvent.press(await screen.findByLabelText("Review & bookings"));
  await fireEvent.press(screen.getByLabelText("Review"));
  await screen.findByText("Sponsored");
  await fireEvent.press(screen.getByLabelText("Submit for review"));
  expect(mockFetch.mock.calls.filter(([, o]) => o?.method)).toHaveLength(0);
  await fireEvent.press(screen.getByLabelText("Confirm · Submit for review"));
  await wait();
  const [path, opts] = mockFetch.mock.calls.find(([, o]) => o?.method === "POST")!;
  expect(path).toBe("/api/admin/ads/11/review");
  expect(JSON.parse(opts.body)).toEqual({ decision: "submit", revision: "rev", note: "" });
  const csv = require("@/src/features/advertising/Simulation").testCsv([
    { report: plan, date: "2099-01-02", impression: 2, engagement: 1, click: 1 }]);
  expect(csv).toContain("Simulator only");
  expect(csv).toContain("'=example");
  expect(csv).toContain("50.0%");
});

test.each(["both load", "creative fails", "logo fails"])("review waits for artwork when %s", async scenario => {
  const record = { has_image: true, updated_at: "sample" };
  const campaign = { advertiser: "Test", profile_id: 61, placement: "home_partner", state: "planned",
    start: "2099-01-01", end: "2099-01-03", headline: "Sample", action: "", detail: "" };
  mockFetch.mockImplementation(async path => {
    if (path === "/api/admin/ads?light=1") return {
      slots: [], campaign_limit: 50,
      campaigns: [{ ...record, slot_number: 11, campaign, review: { status: "pending" } }],
      profiles: [{ ...record, slot_number: 61, profile: { status: "approved", name: "Test" } }],
    };
    if (path.startsWith("/api/admin/dealerships")) return { dealerships: [] };
    return { slot: { ...record, image_base64: "data:image/png;base64,AAAA" } };
  });
  const Screen = require("@/src/components/AdminAdvertisingScreen").default;
  await render(<Screen />);
  await fireEvent.press(await screen.findByLabelText("Review & bookings"));
  await fireEvent.press(screen.getByLabelText("Review"));
  const image = await screen.findByTestId("sponsored-image");
  const logo = screen.getByTestId("sponsored-logo");
  const approve = () => fireEvent.press(screen.getByLabelText("Approve & reserve"));
  await approve();
  expect(screen.queryByLabelText("Confirm · Approve & reserve")).toBeNull();
  await fireEvent(scenario === "creative fails" ? logo : image, "load");
  await approve();
  expect(screen.queryByLabelText("Confirm · Approve & reserve")).toBeNull();
  if (scenario === "both load") {
    await fireEvent(logo, "load");
    await approve();
    expect(screen.getByLabelText("Confirm · Approve & reserve")).toBeTruthy();
  } else {
    await fireEvent(scenario === "creative fails" ? image : logo, "error");
    expect(screen.getByText(/Artwork unavailable/)).toBeTruthy();
    await approve();
    expect(screen.queryByLabelText("Confirm · Approve & reserve")).toBeNull();
  }
  expect(mockFetch.mock.calls.every(([, opts]) => !opts?.method)).toBe(true);
});
