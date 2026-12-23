/**
 * Smoke tests for the largest screens (APP-16 safety net): each renders with realistic data, for a dealer and
 * an admin, without crashing, and shows the vehicle. They guard the planned split of these screens into
 * smaller components; they are not a substitute for checking the screens by eye.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { render, screen, waitFor } from "@testing-library/react-native";

const SUB = {
  id: "sub-1", reference: "TA-000123", status: "priced", dealership_id: "DA", dealer_id: "ua",
  year: 2019, year_registered: 2019, make_name: "Toyota", model_name: "Corolla", derivative_name: "1.8 Prestige CVT",
  mileage: 84500, colour: "White", vin: "AHTBB3HE300012345", transmission: "Automatic", fuel_type: "Petrol",
  price: 185000, price_notes: "Subject to inspection.", priced_at: "2026-11-20T10:00:00+00:00",
  created_at: "2026-11-19T08:30:00+00:00", submitted_by_name: "Ann A", company_name: "A Motors",
  mechanical_condition: 8, cosmetic_condition: 7, interior_condition: 9, history_condition: 8,
  service_history: "Full Service History with Agents", reconditioning_items: [], photos: {}, price_history: [],
};

let mockUser: Record<string, unknown> = { id: "ua", role: "dealer", email: "a@example.com", dealership_id: "DA" };

jest.mock("@/src/api", () => ({
  TOKEN_KEY: "app.auth.token",
  setUnauthorizedHandler: jest.fn(),
  getActingDealership: () => null,
  setActingDealership: jest.fn(),
  subscribeActingDealership: () => () => {},
  setRecordDealership: jest.fn(),
  buildAssetUrl: (p: string) => p,
  openAuthedPdf: jest.fn(),
  apiFetch: jest.fn(async (path: string) => {
    if (path === "/api/vehicle-page")
      return {
        submissions: [SUB], total: 1, limit: 40, offset: 0, next_offset: null, change_version: "v1",
        facets: { all: 1, progress: 1, done: 0, nodeal: 0, check: 0 },
      };
    if (/^\/api\/submissions\/sub-1(\?|$)/.test(path)) return { submission: SUB };
    if (path.startsWith("/api/submissions/my") || path.startsWith("/api/admin/submissions"))
      return { submissions: [SUB], items: [SUB], total: 1, counts: {} };
    return {};
  }),
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser, loading: false, refresh: jest.fn(), logout: jest.fn(), setUser: jest.fn() }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("expo-router", () => {
  const React = require("react");
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true, setParams: jest.fn() };
  return {
    useRouter: () => router,
    useNavigation: () => router,
    useIsFocused: () => true,
    router,
    useLocalSearchParams: () => ({ id: "sub-1" }),
    useFocusEffect: (fn: () => void | (() => void)) => React.useEffect(fn, []),
    usePathname: () => "/",
    useSegments: () => [],
    Link: ({ children }: { children: React.ReactNode }) => children,
    Stack: Object.assign(({ children }: { children?: React.ReactNode }) => children ?? null, { Screen: () => null }),
    Redirect: () => React.createElement("Redirect"), // a screen that sends this user elsewhere still rendered (#1081)
  };
});

const SCREENS: [string, () => React.ComponentType][] = [
  ["vehicle detail", () => require("@/app/(app)/vehicle/[id]").default],
  ["submissions", () => require("@/app/(app)/submissions").default],
  ["submit", () => require("@/app/(app)/submit").default],
  ["home", () => require("@/app/(app)/index").default],
  ["admin dashboard (web)", () => require("@/src/components/WebAdminDashboard").default],
  ["profile", () => require("@/app/(app)/profile").default],
  ["dealers", () => require("@/app/(app)/dealers").default],
  ["cover", () => require("@/app/(app)/cover").default],
  ["rewards (admin cockpit)", () => require("@/src/components/AdminRewardsScreen").default],
  ["advertising (admin cockpit)", () => require("@/src/components/AdminAdvertisingScreen").default],
  ["make catalogue (admin cockpit)", () => require("@/src/components/AdminCatalogueScreen").default],
  ["partner API (admin cockpit)", () => require("@/src/components/AdminPartnerApiScreen").default],
];

describe.each([
  ["dealer", { id: "ua", role: "dealer", email: "a@example.com", dealership_id: "DA", is_manager: true }],
  ["admin", { id: "adm", role: "admin", email: "admin@example.com" }],
])("as %s", (_label, user) => {
  beforeEach(() => {
    mockUser = user;
  });

  test.each(SCREENS)("%s renders", async (_name, load) => {
    const Screen = load();
    await render(<Screen />);
    await waitFor(() => expect(screen.toJSON()).toBeTruthy());
    if (user.role === "dealer" && _name === "submissions")
      expect(await screen.findAllByText(/Corolla/i)).not.toHaveLength(0);
  });

  if (user.role === "admin") test("home opens on the admin's tiles", async () => {
    const Home = require("@/app/(app)/index").default;
    await render(<Home />);
    for (const key of ["dealers", "submissions", "vin-reports", "partner-api", "noc-status", "governance"])
      expect(screen.getByTestId(`app-icon-tile-${key}`)).toBeTruthy();
    expect(screen.queryByTestId("app-icon-tile-get-cover")).toBeNull(); // a dealer's
  });

  test("vehicle detail shows the vehicle", async () => {
    const Screen = require("@/app/(app)/vehicle/[id]").default;
    await render(<Screen />);
    expect(await screen.findAllByText(/Corolla/)).not.toHaveLength(0);
  });
});

test("the admin's list in a narrow window offers a list or a grid, and no column count", async () => {
  // This page shows below 1024 wide only; six columns needed 1280, so that button was always grey.
  const { SubmissionsListView } = require("@/src/features/submissions/sections/SubmissionsListView");
  const view = { styles: {}, colors: { primary: "#fff" }, visibleItems: [], canUseGrid: true, viewMode: "grid", tabBarHeight: 0, width: 900 };
  await render(<SubmissionsListView view={view} />);
  expect(screen.getByText("List")).toBeTruthy();
  expect(screen.getByText("Grid")).toBeTruthy();
  expect(screen.queryByText(/cols/)).toBeNull();
});
