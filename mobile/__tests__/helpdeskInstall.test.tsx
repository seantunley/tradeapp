/**
 * @jest-environment jsdom
 */
/** #1554: TradeApp and the help desk install as two apps from one site. In a real page head: which app the address
 *  installs, and that each app's install banner shows only to its own people. */
import { beforeEach, expect, jest, test } from "@jest/globals";
import fs from "fs";
import path from "path";
import React, { act } from "react";
type Root = { render: (node: React.ReactNode) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRoot } = require("react-dom/client") as { createRoot: (el: Element) => Root };

let mockPath = "/";
let mockUser: { id: string; role: string } | null = null;
jest.mock("react-native", () => jest.requireActual("react-native-web"));
jest.mock("expo-router", () => ({ usePathname: () => mockPath }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/theme/ThemeContext", () => ({ useThemeColors: () => ({}) }));
jest.mock("@/src/components/HapticButtons", () => ({ TouchableOpacity: jest.requireActual<any>("react-native-web").TouchableOpacity }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: {} }));
jest.mock("@/src/pwa/webPush", () => ({ webPushState: async () => "default" }));
jest.mock("@/src/pwa/useDevicePush", () => ({ deviceLine: () => "", turnOnPush: async () => null }));

/* eslint-disable import/first */
import { PwaBanners } from "@/src/pwa/PwaBanners";
import { showApp } from "@/src/pwa/pwa";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { helpdeskPage } = require("../scripts/helpdesk-page") as { helpdeskPage: (html: string) => string };

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8")
  .replace("</head>", '<link rel="icon" href="/favicon.ico" /></head>'); // as the export writes it
const parse = (page: string) => new DOMParser().parseFromString(page, "text/html").head;
const installs = (head: ParentNode) => ({
  title: head.querySelector("title")?.textContent,
  manifest: head.querySelector('link[rel="manifest"]')?.getAttribute("href"),
  touch: head.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href"),
  tab: head.querySelector('link[rel="icon"]')?.getAttribute("href"),
  short: head.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute("content"),
});
const offer = () => act(() => { window.dispatchEvent(new Event("beforeinstallprompt")); });
const banner = () => document.querySelector('[data-testid="pwa-install"]');

let root: Root;
async function draw(at: string, role: string | null) {
  mockPath = at;
  mockUser = role ? { id: "u1", role } : null;
  await act(async () => { showApp(at); root.render(<PwaBanners />); });
}

beforeEach(() => {
  localStorage.clear();
  window.matchMedia = (() => ({ matches: false })) as any;
  document.head.innerHTML = parse(html).innerHTML;
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
});

test("moving to the help desk inside the app switches to exactly what its own page says, and back", () => {
  const tradeapp = installs(parse(html));
  expect(tradeapp.manifest).toBe("/manifest.webmanifest");
  showApp("/helpdesk");
  expect(installs(document.head)).toEqual(installs(parse(helpdeskPage(html))));
  expect(installs(document.head)).toEqual({ title: "TradeApp Helpdesk", short: "Helpdesk", manifest: "/helpdesk.webmanifest",
    touch: "/icons/helpdesk/apple-touch-icon.png", tab: "/icons/helpdesk/icon-192.png" });
  showApp("/submissions");
  expect(installs(document.head)).toEqual(tradeapp);
});

test("each app's banner names its own app, and an offer made for the other one is dropped", async () => {
  await draw("/", "dealer");
  await offer();
  expect(banner()?.textContent).toMatch(/Install TradeApp(?! Helpdesk)/);
  await draw("/helpdesk", "helpdesk_agent");
  expect(banner()).toBeNull(); // the browser hasn't offered the help desk yet: Install would add TradeApp
  await offer();
  expect(banner()?.textContent).toMatch(/Install TradeApp Helpdesk/);
  expect(banner()?.innerHTML).toContain("/icons/helpdesk/icon-192.png");
});

test("nobody is offered the other people's app, and each is asked about their own notifications", async () => {
  await draw("/helpdesk", "dealer");
  await offer();
  expect(banner()).toBeNull();
  await draw("/helpdesk", "helpdesk_manager");
  await act(async () => { document.querySelector<HTMLElement>('[data-testid="pwa-install-later"]')!.click(); });
  expect(banner()).toBeNull();
  const push = () => document.querySelector('[data-testid="pwa-push"]');
  await draw("/helpdesk", "helpdesk_manager");
  expect(push()?.textContent).toMatch(/a ticket arrives.*assigned to you/); // about tickets (#1562), never covers
  expect(push()?.textContent).not.toMatch(/cover/);
  await act(async () => { document.querySelector<HTMLElement>('[data-testid="pwa-push-later"]')!.click(); });
  expect(push()).toBeNull();
  await draw("/", "dealer");
  await offer();
  expect(banner()).toBeTruthy(); // "Not now" on one app doesn't answer for the other
  await act(async () => { document.querySelector<HTMLElement>('[data-testid="pwa-install-later"]')!.click(); });
  await draw("/", "dealer");
  expect(push()?.textContent).toMatch(/cover arrives/);
});
