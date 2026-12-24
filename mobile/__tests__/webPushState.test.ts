/** #1386 review: "on" needs a live browser subscription, not only a stored device token. */
import { beforeEach, expect, it, jest } from "@jest/globals";

let mockSubscription: object | null = null;
let mockToken = "device-1";
let mockPermission = "granted";

jest.mock("react-native", () => ({ Platform: { OS: "web" } }));
jest.mock("@/src/api", () => ({ apiFetch: () => Promise.resolve({ public_key: "key" }) }));
jest.mock("@/src/utils/storage", () => ({ storage: { secureGet: () => Promise.resolve(mockToken), secureSet: () => Promise.resolve() } }));
jest.mock("@/src/utils/reportError", () => ({ reportCaught: () => () => undefined }));

const g = globalThis as unknown as Record<string, unknown>;
g.window = { isSecureContext: true, PushManager: {}, Notification: {} };
Object.defineProperty(g.window as object, "isSecureContext", { value: true });
g.Notification = { get permission() { return mockPermission; } };
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { serviceWorker: { getRegistration: () => Promise.resolve({ pushManager: { getSubscription: () => Promise.resolve(mockSubscription) } }) } },
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { syncWebPush, unsubscribeWebPush, webPushState } = require("@/src/pwa/webPush") as typeof import("@/src/pwa/webPush");

beforeEach(() => { mockSubscription = { endpoint: "https://push.example/1" }; mockToken = "device-1"; mockPermission = "granted"; });

it("the next person's registration waits for the last one's subscription to be dropped (#1499)", async () => {
  let dropped!: () => void;
  const read: unknown[] = [];
  mockSubscription = { toJSON: () => { read.push("registered"); return {}; },
    unsubscribe: () => new Promise<void>((r) => { dropped = r; }) };
  void unsubscribeWebPush();                                             // Sign out, which doesn't wait for it
  const next = syncWebPush();                                            // the next person has signed in
  await new Promise((r) => setTimeout(r, 0));
  expect(read).toEqual([]);
  dropped();
  await next;
  expect(read).toEqual(["registered"]);
});

it("is on with a stored token and a live subscription", async () => {
  expect(await webPushState()).toBe("on");
});

it("is not on when the browser dropped the subscription but the token is still stored", async () => {
  mockSubscription = null;
  expect(await webPushState()).toBe("default");
});

it("is not on without a stored token, and says blocked when the browser blocked it", async () => {
  mockToken = "";
  expect(await webPushState()).toBe("default");
  mockPermission = "denied";
  expect(await webPushState()).toBe("denied");
});
