/** A notification tapped while signed out is kept on the device and opened right after the next sign-in, if it
 *  belongs to that account; never older than a day, and only once. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";

const mockApi = jest.fn<(path: string) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string) => mockApi(path) }));

// eslint-disable-next-line import/first
import { KEEP_MS, openPendingPushEvent, openPushEvent } from "@/src/features/notifications/pushOpen";

const err = (status?: number) => Object.assign(new Error("x"), status ? { status } : {});

beforeEach(async () => { mockApi.mockReset(); await AsyncStorage.clear(); });

describe("opening a tapped notification", () => {
  it("opens it straight away with a session", async () => {
    mockApi.mockResolvedValue({ action_url: "/rewards" });
    const go = jest.fn();
    await openPushEvent("e1", go);
    expect(mockApi).toHaveBeenCalledWith("/api/push/events/e1");
    expect(go).toHaveBeenCalledWith("/rewards");
  });

  it("keeps a tap made while signed out and opens it after the sign-in", async () => {
    mockApi.mockRejectedValueOnce(err(401));
    const go = jest.fn();
    await openPushEvent("e2", go);
    expect(go).not.toHaveBeenCalled();
    mockApi.mockResolvedValue({ action_url: "/(app)/vehicle/v1" });
    await openPendingPushEvent(go); // signed in now
    expect(go).toHaveBeenCalledWith("/(app)/vehicle/v1");
    go.mockClear();
    await openPendingPushEvent(go); // only once
    expect(go).not.toHaveBeenCalled();
  });

  it("opens nothing for another account that signs in, and forgets it", async () => {
    mockApi.mockRejectedValueOnce(err(401));
    await openPushEvent("e3", jest.fn());
    mockApi.mockRejectedValueOnce(err(404)); // the server: not this account's event
    const go = jest.fn();
    await openPendingPushEvent(go);
    expect(go).not.toHaveBeenCalled();
    mockApi.mockResolvedValue({ action_url: "/x" });
    await openPendingPushEvent(go);
    expect(mockApi).toHaveBeenCalledTimes(2); // nothing kept to try again
  });

  it("drops a kept tap older than a day", async () => {
    const now = Date.now();
    mockApi.mockRejectedValueOnce(err(401));
    await openPushEvent("e4", jest.fn());
    const spy = jest.spyOn(Date, "now").mockReturnValue(now + KEEP_MS + 1000);
    const go = jest.fn();
    await openPendingPushEvent(go);
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(go).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("keeps it when offline (no answer) too", async () => {
    mockApi.mockRejectedValueOnce(err());
    await openPushEvent("e5", jest.fn());
    mockApi.mockResolvedValue({ action_url: "/later" });
    const go = jest.fn();
    await openPendingPushEvent(go);
    expect(go).toHaveBeenCalledWith("/later");
  });
});
