import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { useState } from "react";
import { act, renderHook } from "@testing-library/react-native";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { createRecording, MAX_AUDIO, recordingFormat } from "@/src/features/submit/inspectionRecording";
import { useInspectionAudio } from "@/src/features/submit/useInspectionAudio";
import { useSubmitFields } from "@/src/features/submit/hooks/useSubmitFields";
import { useVehiclePicker } from "@/src/features/submit/hooks/useVehiclePicker";

jest.mock("expo-router", () => ({ useNavigation: () => ({ setParams: jest.fn() }), useRouter: () => ({}),
  useLocalSearchParams: () => ({}), useFocusEffect: jest.fn() }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "dealer" } }) }));
jest.mock("@/src/features/submit/deviceLocation", () => ({}));

const mockApi = jest.fn<(path: string, init: RequestInit) => Promise<{ id: string }>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init: RequestInit) => mockApi(path, init) }));
let mockEnabled = true;
jest.mock("@/src/features/ava/settings", () => ({ currentAvaFeatures: () => ({ recording_intelligence: mockEnabled }) }));
const connect = jest.fn(), disconnect = jest.fn(), close = jest.fn(async () => {});
const pause = jest.fn(), resume = jest.fn(), stop = jest.fn();
const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
const id = "a".repeat(32);
let size = 128;
let now = 0;
const originals = new Map<string, PropertyDescriptor | undefined>();
beforeEach(() => {
  jest.clearAllMocks();
  mockApi.mockReset();
  size = 128;
  now = 0;
  mockEnabled = true;
  const globals = {
    AudioContext: class {
      state = "running";
      get currentTime() { return now; }
      resume = async () => {};
      close = close;
      createMediaStreamDestination() { return { stream }; }
      createMediaStreamSource() { return { connect, disconnect }; }
    },
    MediaRecorder: class {
      static isTypeSupported(type: string) { return type === "audio/mp4"; }
      state = "inactive";
      ondataavailable!: (e: { data: { size: number } }) => void;
      onstop!: () => void;
      start() { this.state = "recording"; }
      pause() { this.state = "paused"; pause(); }
      resume() { this.state = "recording"; resume(); }
      stop() {
        this.state = "inactive";
        this.ondataavailable({ data: { size } });
        this.onstop();
      }
    },
    Blob: class {
      readonly type: string;
      readonly size: number;
      constructor(readonly parts: (Blob | Uint8Array)[], options: BlobPropertyBag) {
        this.type = options.type!;
        this.size = parts.reduce((n, part) => n + (part instanceof Uint8Array ? part.length : part.size), 0);
      }
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
});
afterEach(() => {
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

it("keeps recorded observations after disc scanning and manual entry, then clears them on reset", async () => {
  const { result } = await renderHook(() => {
    const fields = useSubmitFields();
    const picker = useVehiclePicker(fields as Parameters<typeof useVehiclePicker>[0]);
    return { ...fields, ...picker };
  });
  await act(async () => result.current.setRecordingIds([id]));
  await act(async () => result.current.applyLicenseDiskParsed({ raw: "disc", licenseNumber: "CA123" }));
  expect(result.current.manualLicenseNumber).toBe("CA123");
  expect(result.current.collectDraftPayload().inspection_recording_ids).toEqual([id]);
  await act(async () => { result.current.bumpForm(); result.current.setManualEntry(true); });
  expect(result.current.collectDraftPayload().inspection_recording_ids).toEqual([id]);
  await act(async () => result.current.resetAll());
  expect(result.current.collectDraftPayload().inspection_recording_ids).toBeUndefined();
});

it("mixes both speakers into one playable type and releases resources once", async () => {
  const done = jest.fn();
  expect(recordingFormat()).toBe("audio/mp4");
  const rec = createRecording(recordingFormat()!, done);
  expect(await rec.ready).toBe(true);
  rec.start(stream);
  rec.remote(stream);
  rec.pause(); rec.resume();
  rec.stop(true); rec.stop(true);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(disconnect).toHaveBeenCalledTimes(2);
  for (const fn of [pause, resume, stop, close, done]) expect(fn).toHaveBeenCalledTimes(1);
  expect(done).toHaveBeenCalledWith(expect.objectContaining({ size: 128, type: "audio/mp4" }));
});

it("discards failed starts and refuses oversize or empty recordings", () => {
  const done = jest.fn();
  createRecording("audio/mp4", done).stop(false);
  expect(done).toHaveBeenLastCalledWith(undefined);
  for (size of [0, MAX_AUDIO + 1]) {
    const rec = createRecording("audio/mp4", done);
    rec.start(stream); rec.stop(true);
    expect(done).toHaveBeenLastCalledWith(null);
  }
});

async function setup() {
  const epoch = { current: 1 };
  const { result, rerender } = await renderHook(() => {
    const [ids, setIds] = useState<string[]>([]);
    return { ids, ...useInspectionAudio(epoch, ids, setIds, () => ({ "X-Dealership-Id": "one" })) };
  });
  const record = async (mode: "notes" | "guided") => {
    await act(async () => {
      const rec = result.current.capture!(mode);
      rec.start(stream); rec.remote(stream); rec.stop(true);
    });
  };
  return { result, record, epoch, rerender };
}

it("retries the same private note-taker file, keeps only its receipt, and waits for form filling", async () => {
  mockApi.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ id });
  const { result, record } = await setup();
  await record("notes");
  expect(result.current.blocked).toBe(true);
  expect(result.current.capture).toBeUndefined();
  expect(result.current.ids).toEqual([]);
  expect(mockApi).toHaveBeenCalledWith("/api/inspection/recordings?mode=notes", expect.objectContaining({
    method: "POST", headers: { "Content-Type": "audio/mp4", "X-Dealership-Id": "one" },
  }));
  await act(async () => result.current.setFilling(true));
  await act(async () => { await result.current.retry!(); });
  expect(mockApi.mock.calls[1][1].body).toBe(mockApi.mock.calls[0][1].body);
  expect(result.current.ids).toEqual([id]);
  expect(result.current.blocked).toBe(true);
  await act(async () => result.current.setFilling(false));
  expect(result.current.blocked).toBe(false);
});

it.each(["vehicle", "session"])("drops late guided audio after a %s change", async change => {
  let finish!: (value: { id: string }) => void;
  mockApi.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const { result, record, epoch, rerender } = await setup();
  await record("guided");
  expect(result.current.saving).toBe(true);
  expect(mockApi.mock.calls[0][0]).toBe("/api/inspection/recordings?mode=guided");
  if (change === "vehicle") epoch.current++;
  else await act(async () => bumpAuthGeneration());
  await rerender(undefined);
  expect(mockApi.mock.calls[0][1].signal?.aborted).toBe(true);
  await act(async () => finish({ id }));
  expect(result.current.ids).toEqual([]);
  expect(result.current.blocked).toBe(false);
});

it("stops recording immediately, then indexes final fragments, excluding pauses and private words", async () => {
  mockApi.mockResolvedValueOnce({ id });
  const { result } = await setup();
  await act(async () => {
    const rec = result.current.capture!("notes");
    rec.start(stream);
    now = 5;
    rec.note("Private customer name, bon", 4000);
    rec.note("net ", 4500);
    rec.pause();
    now = 15;
    rec.resume();
    now = 20;
    rec.stop(true, true);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(mockApi).not.toHaveBeenCalled();
    rec.note("badge", 19000);
    rec.stop(true);
  });
  const file = mockApi.mock.calls[0][1].body as unknown as { type: string; parts: [Uint8Array, Blob] };
  expect(file.type).toBe("audio/vnd.tradeapp.recording-v1");
  expect(Array.from(file.parts[0])).toEqual([1, 2, 0, 4, 0, 0, 9, 2]);
  expect(file.parts[1].size).toBe(size);
  expect(result.current.ids).toEqual([id]);
});

it("uploads only ordinary audio when bookmarks are off", async () => {
  mockEnabled = false;
  mockApi.mockResolvedValueOnce({ id });
  const { result } = await setup();
  await act(async () => {
    const rec = result.current.capture!("guided");
    rec.start(stream);
    rec.note("Bonnet badge");
    rec.stop(true, true);
  });
  expect(mockApi.mock.calls[0][1].body).toMatchObject({ type: "audio/mp4", size });
});
