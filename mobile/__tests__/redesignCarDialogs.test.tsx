/**
 * #621: the owner's car page opens Car Feed dialogs (photos, live listings, a VIN report, ordering one), and a car a
 * dealer can't open (expired, or a failed load) is a Car Feed page that keeps the snapshot download. Admins keep the
 * classic cards.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import React from "react";
import { Platform, StyleSheet } from "react-native";

let mockVm: Record<string, any> = {};
let mockUser: Record<string, unknown> = { id: "u1", role: "dealer" };
let mockParams: Record<string, string> = { id: "s1" };
let mockAuthLoading = false;
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn() };

jest.mock("@/src/api", () => ({ apiFetch: jest.fn(() => new Promise(() => {})), TOKEN_KEY: "t", withSession: jest.fn(async () => ({})) }));
const mockGuardedPdf = jest.fn((..._a: unknown[]) => Promise.resolve("done"));
jest.mock("@/src/utils/guardedPdf", () => ({ openGuardedPdf: (...a: unknown[]) => mockGuardedPdf(...a) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockAuthLoading ? null : mockUser, loading: mockAuthLoading }) }));
jest.mock("@/src/redesign/useScopeKey", () => ({ useScopeKey: () => `${(mockUser as any).id}|` }));
jest.mock("@/src/features/vehicle/useVehicleDetail", () => ({ useVehicleDetail: () => mockVm, deriveVehicleDetailView: () => ({}) }));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams, Redirect: ({ href }: { href: string }) => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  return R.createElement(Text, { testID: "redirect" }, href);
}, usePathname: () => "/", useFocusEffect: () => {}, Link: ({ children }: { children?: React.ReactNode }) => children ?? null }));
jest.mock("@/src/redesign/Sheet", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Sheet: ({ open, title, children, actions, testID }: any) =>
    (open ? React.createElement(View, { testID }, React.createElement(Text, null, title), children, actions) : null) };
});

const { DesktopGallery } = require("@/src/redesign/vehicle/DesktopGallery");
const stage = require("@/src/redesign/PhotoStage") as typeof import("@/src/redesign/PhotoStage");
const { PhotoStage } = stage;
const { Overlays } = require("@/src/redesign/vehicle/Overlays");
const VehicleRoute = require("@/app/(app)/vehicle/[id]").default;

const sub = { id: "s1", make_name: "Toyota", model_name: "Hilux", year_of_production: 2019, vin: "AHTKB3CD702614573" };
const v = (extra: object = {}) => ({
  sub, liveListingsOpen: false, liveListingsBrand: "autotrader", setLiveListingsBrand: jest.fn(), setLiveListingsOpen: jest.fn(),
  carouselIdx: null, carouselPhotos: [{ uri: "https://x/1.jpg", label: "Front Quarter" }, { uri: "https://x/2.jpg", label: "Rear" }],
  setCarouselIdx: jest.fn(), confirmReport: null, orderingReportType: null, setConfirmReport: jest.fn(), submitReportOrder: jest.fn(),
  viewingReport: null, setViewingReport: jest.fn(), handleOpenReportPdf: jest.fn(), ...extra,
});

beforeEach(() => {
  mockUser = { id: "u1", role: "dealer" };
  Object.values(mockRouter).forEach((f) => f.mockClear());
});

describe("the owner's car page dialogs are Car Feed sheets (#621)", () => {
  it("selects each gallery slot even when two share the same photo URL", async () => {
    const photos = { front_quarter: "https://example.test/front.jpg", front: "https://example.test/front.jpg",
      rear: "https://example.test/rear.jpg" };
    await render(<DesktopGallery sub={{ photos }} />);
    await fireEvent.press(screen.getByLabelText("Next photo"));
    expect(screen.getByLabelText("Enlarge Front photo")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Next photo"));
    expect(screen.getByLabelText("Enlarge Rear photo")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Previous photo"));
    expect(screen.getByLabelText("Enlarge Front photo")).toBeTruthy();
    expect(screen.getByText("2 of 3")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("vehicle-thumb-front_quarter")); // the small photos (#1530, replacing #874)
    expect(screen.getByLabelText("Enlarge Front Quarter photo")).toBeTruthy();
    expect(screen.getByTestId("vehicle-thumb-front_quarter")).toBeSelected();
    expect(screen.getByTestId("vehicle-thumb-front")).not.toBeSelected();
  });

  it("a single photo shows its name, with no count, arrows or small photos (#874)", async () => {
    await render(<DesktopGallery sub={{ photos: { rear: "https://example.test/rear.jpg" } }} />);
    expect(screen.getByText("Rear")).toBeTruthy();
    expect(screen.queryByText("1 of 1")).toBeNull();
    expect(screen.queryByLabelText("Next photo")).toBeNull();
    expect(screen.queryByTestId("vehicle-thumb-rear")).toBeNull();
  });

  it("photos: every photo with its label", async () => {
    await render(<Overlays v={v({ carouselIdx: 0 })} />);
    expect(screen.getByTestId("photos-sheet")).toBeTruthy();
    expect(screen.getByText("Front Quarter")).toBeTruthy();
    expect(screen.getByText("Rear")).toBeTruthy();
  });

  it("live listings: the site's adverts, with the sites to switch between", async () => {
    const x = v({ liveListingsOpen: true });
    await render(<Overlays v={x} />);
    expect(screen.getByTestId("listings-sheet")).toBeTruthy();
    expect(screen.getByTestId("live-listings-loading")).toBeTruthy(); // the shared results, reading this car's search
    await fireEvent.press(screen.getByTestId("listings-site-webuycars"));
    expect(x.setLiveListingsBrand).toHaveBeenCalledWith("webuycars");
  });

  it("a VIN report: its result and the full PDF", async () => {
    const x = v({ viewingReport: { type: "bmw_options", name: "BMW factory options", status: "delivered",
      result_data: { status: "ok", vin: sub.vin, options: [{ code: "S2VB", kind: "S", description: "Tyre pressure monitor" }] } } });
    await render(<Overlays v={x} />);
    expect(screen.getByTestId("report-sheet")).toBeTruthy();
    expect(screen.getByText("Tyre pressure monitor")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("open-report-pdf"));
    expect(x.handleOpenReportPdf).toHaveBeenCalledWith("bmw_options");
  });

  it("ordering a report: what and for which VIN, then the existing order", async () => {
    const x = v({ confirmReport: { type: "kredo_vin_history", name: "Accident & claim history" } });
    await render(<Overlays v={x} />);
    expect(screen.getByText(`The report will be run against VIN ${sub.vin}.`)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("confirm-report-order"));
    expect(x.submitReportOrder).toHaveBeenCalled();
  });
});

describe("no empty block between photos (#943)", () => {
  const all = { includeHiddenElements: true };
  const A = "https://x/a.jpg", B = "https://x/b.jpg", C = "https://x/c.jpg";
  const layers = () => screen.container.queryAll((n: any) => !!n.props.source?.uri);
  const uris = () => layers().map((n: any) => n.props.source.uri);
  const showing = () => layers().filter((n: any) => StyleSheet.flatten(n.props.style).opacity === 1).map((n: any) => n.props.source.uri);
  const settle = (uri: string, how = "load") => fireEvent(layers().find((n: any) => n.props.source.uri === uri)!, how);

  it("keeps the photo on show until the next one has loaded", async () => {
    const view = await render(<PhotoStage photos={[A, B, C]} photo={A} label="Front" />);
    await settle(A);
    await view.rerender(<PhotoStage photos={[A, B, C]} photo={B} label="Rear" />);
    expect(showing()).toEqual([A]);
    expect(screen.getByLabelText("Front", all)).toBeTruthy(); // named for the photo on show, not the one asked for
    expect(screen.queryByLabelText("Rear", all)).toBeNull();
    await settle(B);
    expect(showing()).toEqual([B]);
    expect(screen.getByLabelText("Rear", all)).toBeTruthy();
    expect(screen.queryByLabelText("Front", all)).toBeNull();
    await view.rerender(<PhotoStage photos={[A, B, C]} photo={A} label="Front" />);
    expect(showing()).toEqual([A]); // seen before: at once
  });

  it("names each photo rightly through A, B, C with B finishing last", async () => {
    const onState = jest.fn();
    const at = (photo: string, label: string) => <PhotoStage photos={[A, B, C]} photo={photo} label={label} onState={onState} />;
    const view = await render(at(A, "Front"));
    await settle(A);
    await view.rerender(at(B, "Side"));
    expect(onState).toHaveBeenLastCalledWith("loading");
    await view.rerender(at(C, "Rear"));
    expect(showing()).toEqual([A]);
    expect(screen.getByLabelText("Front", all)).toBeTruthy();
    await settle(C);
    expect(onState).toHaveBeenLastCalledWith("ready");
    await settle(B);
    expect(showing()).toEqual([C]);
    expect(screen.getByLabelText("Rear", all)).toBeTruthy();
  });

  it("a photo that failed while fetched ahead is asked for again when chosen, and only then", async () => {
    const at = (photo: string, next?: string) => <PhotoStage photos={[A, B, C]} photo={photo} next={next} />;
    const view = await render(at(A, B));
    await settle(A);
    await settle(B, "error");
    await view.rerender(at(A, B));
    expect(uris()).toEqual([A]); // nothing retries by itself
    expect(screen.queryByTestId("photo-failed")).toBeNull(); // the photo on show is fine
    await view.rerender(at(B));
    expect(uris()).toEqual([A, B]);
    expect(showing()).toEqual([A]);
    await settle(B);
    expect(showing()).toEqual([B]);
  });

  it("a chosen photo that fails says so and offers Try again; choosing it again asks once more", async () => {
    const at = (photo: string) => <PhotoStage photos={[A, B]} photo={photo} />;
    const view = await render(at(A));
    await settle(A);
    await view.rerender(at(B));
    await settle(B, "error");
    expect(uris()).toEqual([A]);
    expect(showing()).toEqual([]); // never another view in its place
    expect(screen.getByText("This photo didn’t load.")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("photo-retry"));
    expect(uris()).toEqual([A, B]);
    await settle(B, "error");
    await view.rerender(at(A));
    expect(screen.queryByTestId("photo-failed")).toBeNull();
    await view.rerender(at(B));
    expect(uris()).toEqual([A, B]);
    await settle(B);
    expect(showing()).toEqual([B]);
  });

  it("the gallery's caption and name wait for the photo", async () => {
    await render(<DesktopGallery sub={{ photos: { front: A, rear: B } }} />);
    await settle(A);
    await fireEvent.press(screen.getByLabelText("Next photo"));
    expect(screen.getByText("Loading Rear…")).toBeTruthy();
    expect(screen.queryByLabelText("Enlarge Rear photo")).toBeNull();
    await settle(B);
    expect(screen.queryByText("Loading Rear…")).toBeNull();
    expect(screen.getByText("2 of 2")).toBeTruthy();
    expect(screen.getByLabelText("Enlarge Rear photo")).toBeTruthy();
  });

  it("the small photos wait for the large one, and stay names where data is saved (#1530)", async () => {
    const small = () => screen.queryAllByTestId("vehicle-thumb-photo", all).length;
    const view = await render(<DesktopGallery sub={{ photos: { front: A, rear: B } }} />);
    expect(small()).toBe(0);
    expect(uris()).toEqual([A]); // nothing competes with the photo on show
    await settle(A);
    expect(small()).toBe(2);
    await view.unmount();
    const saving = jest.spyOn(stage, "savesData").mockReturnValue(true);
    try {
      await render(<DesktopGallery sub={{ photos: { front: A, rear: B } }} />);
      await settle(A);
      expect(small()).toBe(0);
      await fireEvent.press(screen.getByLabelText("Show Rear photo"));
      expect(uris()).toEqual([A, B]); // a chosen one is still fetched
    } finally {
      saving.mockRestore();
    }
  });

  it.each([[1000, 600], [800, 600], [600, 800], [1500, 1000]])("the large photo is never trimmed, at %i by %i (#1535 review)", async (width, height) => {
    await render(<DesktopGallery sub={{ photos: { front: A, rear: B } }} />);
    await fireEvent(layers()[0], "load", { nativeEvent: { source: { width, height } } });
    expect(layers()[0].props.source.uri).toBe(A);
    expect(layers()[0].props.resizeMode).toBe("contain");
    expect(screen.getAllByTestId("vehicle-thumb-photo", all).map((n: any) => n.props.resizeMode)).toEqual(["cover", "cover"]);
  });

  it("never keeps another car's photo", async () => {
    const view = await render(<PhotoStage photos={[A, B]} photo={A} />);
    await settle(A);
    await view.rerender(<PhotoStage photos={[C]} photo={C} />);
    expect(uris()).toEqual([C]);
    expect(showing()).toEqual([C]);
  });

  it("holds the second speculative image until the selected one is ready and keeps both mounted", async () => {
    const D = "https://x/d.jpg";
    const at = (photo: string, visible = true) => <PhotoStage photos={[A, B, C, D]} photo={photo}
      next={C} later={D} visible={visible} />;
    const view = await render(at(B, false));
    expect(uris()).toEqual([]);
    await view.rerender(at(B));
    expect(uris()).toEqual([B, C]);
    await settle(B);
    expect(uris()).toEqual([B, C, D]);
    await settle(D);
    await settle(C);
    await view.rerender(at(C));
    expect(showing()).toEqual([C]);
    await view.rerender(at(D));
    expect(showing()).toEqual([D]);
  });

  it("prioritises the selected browser image and keeps its neighbour mounted through a step", async () => {
    const os = Object.getOwnPropertyDescriptor(Platform, "OS")!;
    const doc = Object.getOwnPropertyDescriptor(globalThis, "document");
    try {
      Object.defineProperty(Platform, "OS", { configurable: true, value: "web" });
      Object.defineProperty(globalThis, "document", { configurable: true, value: {} });
      const loaded = jest.fn();
      const stage = (photo: string) => <PhotoStage photos={[A, B]} photo={photo} next={B} label="Car" onLoad={loaded} />;
      const view = await render(stage(A));
      const image = (src: string) => screen.container.queryAll((n: any) => n.props.src === src)[0]!;
      const next = image(B);
      expect(image(A).props.fetchPriority).toBe("high");
      expect(next.props.fetchPriority).toBe("low");
      await fireEvent(image(A), "load", { currentTarget: { naturalWidth: 800, naturalHeight: 600 } });
      expect(loaded).toHaveBeenCalledWith(A, 800, 600);
      await view.rerender(stage(B));
      expect(image(B)).toBe(next);
      expect(image(B).props.fetchPriority).toBe("high");
      expect(image(A).props["aria-hidden"]).toBe(false);
      await fireEvent(next, "load", { currentTarget: { naturalWidth: 600, naturalHeight: 400 } });
      expect(image(A).props["aria-hidden"]).toBe(true);
      expect(image(B).props["aria-hidden"]).toBe(false);
    } finally {
      Object.defineProperty(Platform, "OS", os);
      if (doc) Object.defineProperty(globalThis, "document", doc);
      else Reflect.deleteProperty(globalThis, "document");
    }
  });

  it("passes decoded dimensions to the gallery without an extra lookup", async () => {
    const loaded = jest.fn();
    await render(<PhotoStage photos={[A]} photo={A} onLoad={loaded} />);
    await fireEvent(layers()[0], "load", { nativeEvent: { source: { width: 900, height: 600 } } });
    expect(loaded).toHaveBeenCalledWith(A, 900, 600);
  });

  it("requires a fresh load if a discarded photo returns", async () => {
    const view = await render(<PhotoStage photos={[A]} photo={A} />);
    await settle(A);
    await view.rerender(<PhotoStage photos={[B]} photo={B} />);
    await settle(B);
    await view.rerender(<PhotoStage photos={[B, A]} photo={A} />);
    expect(showing()).toEqual([B]);
    await settle(A);
    expect(showing()).toEqual([A]);
  });

  it("the gallery downloads one photo on opening, and one ahead once an arrow is pointed at or pressed", async () => {
    await render(<DesktopGallery sub={{ photos: { front_quarter: A, front: B, rear: C } }} />);
    expect(uris()).toEqual([A]);
    await fireEvent(screen.getByLabelText("Next photo"), "hoverIn");
    expect(uris()).toEqual([A, B]);
    await fireEvent.press(screen.getByLabelText("Next photo"));
    expect(uris()).toEqual([A, B, C]);
  });
});

describe("cover links and cold links (#626 review)", () => {
  const base = { loading: false, sub: null, styles: {}, colors: {}, router: mockRouter, id: "s1", setLoading: jest.fn(), loadSub: jest.fn(), _winWidth: 1440 };
  afterEach(() => { mockParams = { id: "s1" }; mockUser = { id: "u1", role: "dealer" }; mockAuthLoading = false; });

  it("a cover agent on ?cover=1 goes to the cover page before anything is read", async () => {
    mockUser = { id: "u1", role: "dealer", is_cover_agent: true };
    mockParams = { id: "s1", cover: "1" };
    mockVm = { ...base, expired: true, loadError: null, isAdmin: false };
    await render(<VehicleRoute />);
    expect(screen.getByTestId("redirect").props.children).toBe("/cover/s1");
  });

  it("an owner who isn't a cover agent on ?cover=1 stays here, on their own car", async () => {
    mockUser = { id: "u1", role: "dealer", is_cover_agent: false };
    mockParams = { id: "s1", cover: "1" };
    mockVm = { ...base, expired: true, loadError: null, isAdmin: false };
    await render(<VehicleRoute />);
    expect(screen.queryByTestId("redirect")).toBeNull();
    expect(screen.getByTestId("submission-expired-state")).toBeTruthy(); // the owner-side page, not a cover page
  });

  it("a cold link waits for the account: nothing renders, reads or redirects", async () => {
    mockAuthLoading = true;
    mockParams = { id: "s1", cover: "1" };
    await render(<VehicleRoute />);
    expect(screen.queryByTestId("redirect")).toBeNull();
    expect(screen.queryByTestId("submission-expired-state")).toBeNull();
  });
});

describe("a car a dealer can't open (#621)", () => {
  const base = { loading: false, sub: null, styles: {}, colors: {}, router: mockRouter, id: "s1", setLoading: jest.fn(), loadSub: jest.fn(), _winWidth: 1440 };

  it("expired: the Car Feed page, and the snapshot download goes through the guarded PDF delivery", async () => {
    mockVm = { ...base, expired: true, loadError: null, isAdmin: false };
    mockGuardedPdf.mockClear();
    await render(<VehicleRoute />);
    expect(screen.getByTestId("submission-expired-state")).toBeTruthy();
    expect(screen.getByText("This car has expired")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("expired-download-pdf"));
    await waitFor(() => expect(mockGuardedPdf).toHaveBeenCalled());
    const [path, name, mode, opts] = mockGuardedPdf.mock.calls[0] as [string, string, string, { isCurrent: () => boolean }];
    expect([path, name, mode]).toEqual(["/api/submissions/s1/valuation.pdf", "TradeAPP_Trust_Report_s1_expired.pdf", "download"]);
    expect(opts.isCurrent()).toBe(true); // while the page is open; false once it closes
  });

  it("a snapshot pressed on car A never lands once the page moved to B, nor on A opened again", async () => {
    mockVm = { ...base, expired: true, loadError: null, isAdmin: false };
    mockGuardedPdf.mockClear();
    mockParams = { id: "s1" };
    const view = await render(<VehicleRoute />);
    await fireEvent.press(screen.getByTestId("expired-download-pdf"));
    const opts = mockGuardedPdf.mock.calls[0][3] as { isCurrent: () => boolean };
    mockParams = { id: "s2" };
    await view.rerender(<VehicleRoute />);
    expect(opts.isCurrent()).toBe(false);
    mockParams = { id: "s1" };
    await view.rerender(<VehicleRoute />);
    expect(opts.isCurrent()).toBe(false); // A again is a new screen: the first press stays dropped
  });

  it("a failed load: why, with Retry", async () => {
    mockVm = { ...base, expired: false, loadError: "Server error", isAdmin: false };
    await render(<VehicleRoute />);
    expect(screen.getByText("Couldn't open this car")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("car-load-retry"));
    expect(mockVm.loadSub).toHaveBeenCalled();
  });

  it("an admin keeps the classic card", async () => {
    mockUser = { id: "adm", role: "admin" };
    mockVm = { ...base, expired: true, loadError: null, isAdmin: true };
    await render(<VehicleRoute />);
    expect(screen.getByText("This valuation has expired")).toBeTruthy();
    expect(screen.queryByText("This car has expired")).toBeNull();
  });
});

describe("owning dealer Trust Report delivery", () => {
  const { TrustReportSheet } = require("@/src/redesign/TrustReportSheet");

  it("automatically opens the selected native preview once and blocks email for internal copies", async () => {
    mockGuardedPdf.mockClear();
    const path = "/api/submissions/s1/valuation-dealer-file.pdf?include_offer=false";
    const props = { onClose: jest.fn(), filename: "internal.pdf", ownerCopy: "internal" };
    const dialog = await render(<TrustReportSheet {...props} path={null} />);
    expect(mockGuardedPdf).not.toHaveBeenCalled();
    await dialog.rerender(<TrustReportSheet {...props} path={path} />);
    await waitFor(() => expect(mockGuardedPdf).toHaveBeenCalledTimes(1));
    expect(mockGuardedPdf.mock.calls[0].slice(0, 3)).toEqual([path, "internal.pdf", "view"]);
    expect(screen.getByTestId("trust-report-email")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("trust-report-email"));
    expect(mockGuardedPdf).toHaveBeenCalledTimes(1);
    await dialog.rerender(<TrustReportSheet {...props} path={null} />);
    expect(screen.queryByTestId("trust-report-download")).toBeNull();
  });

  it("prepares an unsent customer draft with a local PDF attachment and no recipient", () => {
    const { reportDraft } = require("@/src/redesign/reportDraft");
    const draft = reportDraft("customer.pdf", "JVBERi0xLjQ=");
    expect(draft).toContain("X-Unsent: 1\r\n");
    expect(draft).not.toMatch(/^To:/im);
    expect(draft).toContain('attachment; filename="customer.pdf"');
    expect(draft).toContain("\r\n\r\nJVBERi0xLjQ=\r\n");
  });
});
