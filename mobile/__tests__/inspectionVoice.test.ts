
import { describe, expect, it, jest } from "@jest/globals";
jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
import { voiceFailureMessage, waitForVoice, connectInspectionVoice } from "@/src/features/submit/inspectionVoice";

describe("inspection voice startup", () => {
  it("maps browser permission and server failures into dealer-safe guidance", () => {
    expect(voiceFailureMessage({ name: "NotAllowedError" })).toContain("Allow microphone access");
    expect(voiceFailureMessage({ name: "NotReadableError" })).toContain("microphone is busy");
    expect(voiceFailureMessage({ status: 429 })).toContain("usage limit");
    expect(voiceFailureMessage({ status: 502, message: "private provider detail" })).not.toContain("private provider");
  });
  it("bounds an unresolved permission promise and gives a clear error", async () => {
    const signal = new AbortController().signal;
    await expect(waitForVoice(new Promise(() => undefined), signal, 1, "Permission timed out.")).rejects.toThrow("Permission timed out.");
    await expect(waitForVoice(Promise.resolve("ready"), signal, 100, "timeout")).resolves.toBe("ready");
  });
  it("settles immediately when cancelled, including already-aborted signals", async () => {
    const ctrl = new AbortController();
    const wait = waitForVoice(new Promise(() => undefined), ctrl.signal, 1000, "timeout");
    ctrl.abort();
    await expect(wait).rejects.toThrow("cancelled");
    await expect(waitForVoice(Promise.resolve("late"), ctrl.signal, 1000, "timeout")).rejects.toThrow("cancelled");
    await expect(connectInspectionVoice(0, ctrl.signal, jest.fn(), jest.fn())).rejects.toThrow("cancelled");
  });
});
