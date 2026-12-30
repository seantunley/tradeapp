
import { describe, expect, it, jest } from "@jest/globals";
import { apiFetch } from "@/src/api";
import { voiceFailureMessage, waitForVoice, connectInspectionVoice } from "@/src/features/submit/inspectionVoice";
jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));

describe("inspection voice startup", () => {
  it("maps browser permission and server failures into dealer-safe guidance", () => {
    expect(voiceFailureMessage({ name: "NotAllowedError" })).toContain("Allow microphone access");
    expect(voiceFailureMessage({ name: "NotReadableError" })).toContain("microphone is busy");
    expect(voiceFailureMessage({ status: 429 })).toContain("usage limit");
    const closing = "Your last inspection is closing. Try again shortly.";
    expect(voiceFailureMessage({ status: 429, message: closing })).toBe(closing);
    expect(voiceFailureMessage({ status: 429, message: "private provider detail" })).toContain("usage limit");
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

/** A deterministic browser boundary: real transport control flow, no microphone or paid provider request. */
function browser(allowed = true, startEvent = true) {
  const track = { stop: jest.fn(), enabled: true, readyState: "live" };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const microphone = jest.fn<() => Promise<unknown>>().mockResolvedValue(stream);
  const dc = {
    readyState: "open", send: jest.fn(), close: jest.fn(),
    onmessage: null as ((e: { data: string }) => void) | null,
    onclose: null as (() => void) | null,
  };
  const emit = (type: string, extra: Record<string,unknown> = {}) => dc.onmessage?.({ data: JSON.stringify({ type, ...extra }) });
  const replaceTrack = jest.fn<(t: unknown) => Promise<void>>().mockResolvedValue(undefined);
  const pc = {
    addTransceiver: jest.fn(() => ({ currentDirection: "sendonly", sender: { replaceTrack } })),
    iceGatheringState: "complete", connectionState: "connected",
    localDescription: { sdp: "v=0" }, createDataChannel: () => dc, addTrack: jest.fn(),
    addEventListener: jest.fn(), removeEventListener: jest.fn(), close: jest.fn(),
    createOffer: async () => ({ type: "offer", sdp: "v=0" }),
    setLocalDescription: async () => undefined,
    setRemoteDescription: async () => { if (startEvent) emit("session.started"); },
  };
  const audio = { autoplay: false, muted: false, srcObject: null, setAttribute: jest.fn(), pause: jest.fn(), play: async () => undefined };
  const doc = { visibilityState: "visible", createElement: () => audio, permissionsPolicy: { allowsFeature: () => allowed },
    addEventListener: jest.fn(), removeEventListener: jest.fn() };
  const values = {
    navigator: { mediaDevices: { getUserMedia: microphone } },
    document: doc,
    RTCPeerConnection: jest.fn(() => pc),
  };
  const previous = Object.entries(values).map(([name, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    return { name, descriptor };
  });
  const restore = () => {
    for (const { name, descriptor } of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  };
  return { track, stream, microphone, dc, pc, audio, doc, emit, restore, replaceTrack };
}

describe("inspection voice browser transport", () => {
  it.each([[900, 600], [600, 600], [240, 240], [undefined, 600]])("honours the lower of consent and the negotiated deadline (%s)", async (seconds, expected) => {
    jest.useFakeTimers();
    const b = browser();
    const ctrl = new AbortController();
    try {
      jest.mocked(apiFetch).mockReset().mockResolvedValueOnce({ sdp: "v=0", ticket: "session", seconds }).mockResolvedValue({ ok: true });
      await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn());
      jest.advanceTimersByTime((expected! - 5) * 1000 - 1);
      expect(b.track.stop).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(b.track.stop).toHaveBeenCalled();
    } finally { ctrl.abort(); b.restore(); jest.useRealTimers(); }
  });

  it.each(["stop", "leave", "aborted", "failed send"])("requests closure once on %s and always releases the microphone", async action => {
    const b = browser();
    const ctrl = new AbortController();
    try {
      jest.mocked(apiFetch).mockReset().mockResolvedValueOnce({ sdp: "v=0", ticket: "session" }).mockResolvedValue({ ok: true });
      const connection = await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn());
      if (action === "failed send") b.dc.send.mockImplementationOnce(() => { throw new Error("Disconnected"); });
      if (action === "stop") connection.stop();
      if (action === "aborted") ctrl.abort();
      connection.close();
      expect(b.dc.send).toHaveBeenCalledTimes(1);
      expect(b.dc.send).toHaveBeenCalledWith(JSON.stringify({ type: "session.close" }));
      expect(b.track.stop).toHaveBeenCalled();
      expect(b.pc.close).toHaveBeenCalledTimes(1);
    } finally { ctrl.abort(); b.restore(); }
  });

  it("opens no camera until requested, checks the ticket, and stops video independently of the microphone", async () => {
    const b = browser();
    const request = jest.mocked(apiFetch);
    request.mockReset().mockResolvedValueOnce({ sdp: "v=0", ticket: "session", video: true, recon_voice: true }).mockResolvedValue({ ok: true });
    const ctrl = new AbortController();
    const onCamera = jest.fn(), onEstimate = jest.fn();
    try {
      const conn = await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn(), undefined, undefined, "guided",
        undefined, { onCamera, onEstimate, reconVehicle: { make: "Sample", model: "Car" } });
      expect(b.pc.addTransceiver).toHaveBeenCalledWith("video", { direction: "sendonly" });
      expect(b.microphone).toHaveBeenCalledTimes(1);
      expect(JSON.parse(request.mock.calls[0][1]?.body as string)).toMatchObject({ video: true, recon_vehicle: { make: "Sample", model: "Car" } });
      b.emit("session.delegation.created", { delegation: { target: "client" } });
      expect(onEstimate).toHaveBeenCalledTimes(1);
      const track = { readyState: "live", stop: jest.fn(), getSettings: () => ({ facingMode: "environment" }) };
      const camera = { getVideoTracks: () => [track], getTracks: () => [track] };
      b.microphone.mockResolvedValueOnce(camera);
      await conn.camera!.start();
      expect(b.microphone).toHaveBeenLastCalledWith(expect.objectContaining({
        video: expect.objectContaining({ facingMode: { exact: "environment" } }),
      }));
      expect(onCamera).toHaveBeenLastCalledWith(camera);
      expect(b.replaceTrack).toHaveBeenCalledWith(track);
      expect(request.mock.calls[2][0]).toBe("/api/inspection/voice/video");
      expect(JSON.parse(request.mock.calls[2][1]?.body as string)).toEqual({ ticket: "session", active: true });
      conn.camera!.stop();
      await Promise.resolve(); await Promise.resolve();
      expect(track.stop).toHaveBeenCalled();
      expect(b.replaceTrack).toHaveBeenLastCalledWith(null);
      expect(JSON.parse(request.mock.calls[3][1]?.body as string)).toEqual({ ticket: "session", active: false });
      expect(b.track.stop).not.toHaveBeenCalled();
      expect(conn.isClosed()).toBe(false);
    } finally { ctrl.abort(); b.restore(); }
  });

  it.each(["user", undefined])("refuses a front or unverified camera (%s) before sharing", async facingMode => {
    const b = browser();
    const request = jest.mocked(apiFetch);
    request.mockReset().mockResolvedValueOnce({ sdp: "v=0", ticket: "session", video: true }).mockResolvedValue({ ok: true });
    const ctrl = new AbortController();
    const onCamera = jest.fn();
    try {
      const conn = await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn(), undefined, undefined, "notes", undefined, { onCamera });
      const track = { readyState: "live", stop: jest.fn(), getSettings: () => ({ facingMode }) };
      b.microphone.mockResolvedValueOnce({ getVideoTracks: () => [track], getTracks: () => [track] });
      await conn.camera!.start();
      expect(track.stop).toHaveBeenCalledTimes(1);
      expect(onCamera).toHaveBeenLastCalledWith("failed");
      expect(b.replaceTrack).not.toHaveBeenCalled();
      expect(request.mock.calls.some(([path]) => path === "/api/inspection/voice/video")).toBe(false);
      expect(conn.isClosed()).toBe(false);
    } finally { ctrl.abort(); b.restore(); }
  });
  it("releases late camera permission on pause and never sends video after a server refusal", async () => {
    const b = browser();
    const request = jest.mocked(apiFetch);
    request.mockReset().mockResolvedValueOnce({ sdp: "v=0", ticket: "session", video: true })
      .mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce({ status: 403 }).mockResolvedValue({ ok: true });
    const ctrl = new AbortController();
    const onCamera = jest.fn();
    try {
      const conn = await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn(), undefined, undefined, "notes", undefined, { onCamera });
      const track = { readyState: "live", stop: jest.fn(), getSettings: () => ({ facingMode: "environment" }) };
      const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
      b.microphone.mockResolvedValueOnce(stream);
      await conn.camera!.start();
      expect(onCamera).toHaveBeenLastCalledWith("failed");
      expect(track.stop).toHaveBeenCalledTimes(1);
      let allow!: () => void;
      b.microphone.mockReturnValueOnce(new Promise(resolve => { allow = () => resolve(stream); }));
      const pending = conn.camera!.start();
      expect(conn.pauseForPhoto("break")).toBe(true);
      allow(); await pending;
      expect(track.stop).toHaveBeenCalledTimes(2);
      expect(b.replaceTrack).not.toHaveBeenCalledWith(track);
      expect(conn.isClosed()).toBe(false);
    } finally { ctrl.abort(); b.restore(); }
  });
  it("does not open a microphone or request a session when the document denies permission", async () => {
    const b = browser(false);
    const request = jest.mocked(apiFetch);
    request.mockReset();
    try {
      await expect(connectInspectionVoice(7, new AbortController().signal, jest.fn(), jest.fn())).rejects.toThrow("Microphone access was blocked");
      expect(b.microphone).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    } finally { b.restore(); }
  });

  it("reports microphone denial, cleans up and never makes a paid request", async () => {
    const b = browser();
    const request = jest.mocked(apiFetch);
    request.mockReset();
    b.microphone.mockRejectedValueOnce({ name: "NotAllowedError" });
    try {
      await expect(connectInspectionVoice(7, new AbortController().signal, jest.fn(), jest.fn())).rejects.toMatchObject({ name: "NotAllowedError" });
      expect(request).not.toHaveBeenCalled();
      expect(b.pc.close).toHaveBeenCalledTimes(1);
    } finally { b.restore(); }
  });

  it("requests and acknowledges a single voice session, then stops tracks on confirmed close", async () => {
    const b = browser();
    const request = jest.mocked(apiFetch);
    request.mockReset();
    request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" }).mockResolvedValueOnce({ ok: true });
    const status = jest.fn();
    const ctrl = new AbortController();
    try {
      const heard = jest.fn();
      const connection = await connectInspectionVoice(7, ctrl.signal, heard, status);
      await Promise.resolve();
      expect(b.microphone).toHaveBeenCalledWith({ audio: { echoCancellation: true }, video: false });
      expect(b.pc.addTransceiver).not.toHaveBeenCalled();
      expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/inspection/voice", "/api/inspection/voice/ready"]);
      expect(status.mock.calls.map(([state]) => state)).toEqual(["permission", "connecting", "waiting", "listening"]);
      connection.photoUpdate("The next required photo is rear.");
      expect(b.dc.send).toHaveBeenCalledWith(JSON.stringify({ type: "session.instructions.append", event_id: "inspection-photo-1", delegation_id: null, content: "The next required photo is rear." }));
      b.emit("error", { error: { client_event_id: "inspection-photo-1" } });
      expect(connection.isClosed()).toBe(false);
      expect(status.mock.calls.at(-1)?.[0]).toBe("listening");
      connection.stop();
      b.emit("session.input_transcript.delta", { delta: "Final scratch", start_ms: 100, end_ms: 400 });
      expect(heard).toHaveBeenCalledWith("dealer", "Final scratch", { startMs: 100, endMs: 400 });
      expect(b.dc.send).toHaveBeenCalledWith(JSON.stringify({ type: "session.close" }));
      expect(b.track.stop).toHaveBeenCalled();
      b.emit("session.closed");
      expect(status.mock.calls.at(-1)?.[0]).toBe("ended");
      expect(connection.isClosed()).toBe(true);
      expect(b.pc.close).toHaveBeenCalledTimes(1);
    } finally { ctrl.abort(); b.restore(); }
  });

  it("shows a cancellation message rather than a startup failure when the dealer cancels readiness", async () => {
    const b = browser(true, false);
    const request = jest.mocked(apiFetch);
    request.mockReset();
    request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" });
    const ctrl = new AbortController();
    const status = jest.fn();
    try {
      const connection = await connectInspectionVoice(7, ctrl.signal, jest.fn(), status);
      connection.stop();
      b.emit("session.closed");
      expect(status.mock.calls.at(-1)).toEqual(["ended", "Connection cancelled. You can start again."]);
      expect(b.track.stop).toHaveBeenCalled();
      expect(connection.isClosed()).toBe(true);
    } finally { ctrl.abort(); b.restore(); }
  });

  it("releases microphone tracks if permission resolves after cancellation", async () => {
    const b = browser();
    const request = jest.mocked(apiFetch);
    request.mockReset();
    let deliver!: (value: unknown) => void;
    b.microphone.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
    const ctrl = new AbortController();
    try {
      const connection = connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn());
      ctrl.abort();
      await expect(connection).rejects.toThrow("cancelled");
      deliver(b.stream);
      await Promise.resolve();
      expect(b.track.stop).toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    } finally { ctrl.abort(); b.restore(); }
  });

  it("keeps the screen on for the session, takes it again after the page was hidden, and lets go at the end", async () => {
    const b = browser();
    const locks: { released: boolean; release: () => Promise<void> }[] = [];
    const wakeLock = { request: jest.fn(async () => {
      const lock = { released: false, release: async () => { lock.released = true; } };
      locks.push(lock);
      return lock;
    }) };
    Object.assign(navigator, { wakeLock });
    const request = jest.mocked(apiFetch);
    request.mockReset();
    request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" }).mockResolvedValueOnce({ ok: true });
    const ctrl = new AbortController();
    try {
      const connecting = connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn());
      expect(wakeLock.request).toHaveBeenCalledWith("screen");  // inside the tap, before anything is awaited
      const connection = await connecting;
      const [, changed] = b.doc.addEventListener.mock.calls.find(([name]) => name === "visibilitychange") as [string, () => Promise<void>];
      await changed();
      expect(locks).toHaveLength(1);  // still held: not asked for twice
      locks[0].released = true;  // what the browser does when the page is hidden
      b.doc.visibilityState = "hidden";
      await changed();
      expect(locks).toHaveLength(1);
      b.doc.visibilityState = "visible";
      await changed();
      expect(locks.map(l => l.released)).toEqual([true, false]);
      connection.close();
      expect(locks[1].released).toBe(true);
      expect(b.doc.removeEventListener).toHaveBeenCalledWith("visibilitychange", changed);
      await changed();
      expect(locks).toHaveLength(2);
    } finally { ctrl.abort(); b.restore(); }
  });

  it("still listens when the phone refuses to keep the screen on", async () => {
    const b = browser();
    Object.assign(navigator, { wakeLock: { request: async () => { throw new Error("refused"); } } });
    const request = jest.mocked(apiFetch);
    request.mockReset();
    request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" }).mockResolvedValueOnce({ ok: true });
    const status = jest.fn();
    const ctrl = new AbortController();
    try {
      await connectInspectionVoice(7, ctrl.signal, jest.fn(), status);
      await Promise.resolve();
      expect(status.mock.calls.at(-1)?.[0]).toBe("listening");
    } finally { ctrl.abort(); b.restore(); }
  });
});

describe("inspection photo handoff", () => {
  it("mutes audio for the picker and resumes the same paid session only in the foreground", async () => {
    const b = browser();
    const request = jest.mocked(apiFetch);
    request.mockReset();
    request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" }).mockResolvedValueOnce({ ok: true });
    const ctrl = new AbortController();
    try {
      const connection = await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn());
      expect(connection.pauseForPhoto()).toBe(true);
      expect(b.track.enabled).toBe(false);
      expect(b.audio.muted).toBe(true);
      b.doc.visibilityState = "hidden";
      await expect(connection.resumeAfterPhoto()).resolves.toBe(false);
      expect(b.track.enabled).toBe(false);
      expect(b.track.stop).not.toHaveBeenCalled();
      b.doc.visibilityState = "visible";
      await expect(connection.resumeAfterPhoto()).resolves.toBe(true);
      expect(b.track.enabled).toBe(true);
      expect(b.audio.muted).toBe(false);
      expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/inspection/voice", "/api/inspection/voice/ready"]);
      expect(b.microphone).toHaveBeenCalledTimes(1);
      expect(connection.pauseForPhoto()).toBe(true);
      b.track.readyState = "ended";
      await expect(connection.resumeAfterPhoto()).resolves.toBe(false);
      expect(b.track.enabled).toBe(false);
      expect(b.track.stop).toHaveBeenCalled();
      expect(b.dc.send).toHaveBeenCalledWith(JSON.stringify({ type: "session.close" }));
    } finally { ctrl.abort(); b.restore(); }
  });
});

it("closes a muted picker connection at the pause deadline", async () => {
  jest.useFakeTimers();
  const b = browser();
  const request = jest.mocked(apiFetch);
  request.mockReset();
  request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" }).mockResolvedValueOnce({ ok: true });
  const ctrl = new AbortController();
  try {
    const connection = await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn());
    expect(connection.pauseForPhoto()).toBe(true);
    jest.advanceTimersByTime(60_000);
    expect(b.track.enabled).toBe(false);
    expect(b.track.stop).toHaveBeenCalled();
    await expect(connection.resumeAfterPhoto()).resolves.toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
  } finally { ctrl.abort(); b.restore(); jest.useRealTimers(); }
});

it("sends the selected note-taker mode on the single voice-start request", async () => {
  const b = browser();
  const request = jest.mocked(apiFetch);
  request.mockReset();
  request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" }).mockResolvedValueOnce({ ok: true });
  const ctrl = new AbortController();
  try {
    await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn(), undefined, undefined, "notes");
    expect(request).toHaveBeenNthCalledWith(1, "/api/inspection/voice", expect.objectContaining({
      method: "POST", body: JSON.stringify({ sdp: "v=0", mode: "notes", local_cues: true, personalise: true }),
    }));
    expect(request).toHaveBeenCalledTimes(2);
  } finally { ctrl.abort(); b.restore(); }
});

it("uses only the current server's local phrases for guide output on resume", async () => {
  const b = browser();
  const request = jest.mocked(apiFetch);
  request.mockReset();
  request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket", cues: { Afrikaans: ["Inspeksie voltooi"] } })
    .mockResolvedValueOnce({ ok: true });
  const ctrl = new AbortController();
  try {
    const heard = jest.fn();
    await connectInspectionVoice(7, ctrl.signal, heard, jest.fn(), undefined, {
      stage: 0, coverage: Array(5).fill("pending"), next_photo: null, history: [{ role: "user", text: "Die deur is gekrap." }],
    }, "notes");
    expect(request.mock.calls[0][1]?.body).toContain("Die deur is gekrap.");
    b.emit("session.output_transcript.delta", { delta: "Inspeksie voltooi.", cues: { fake: ["Sluit nou"] } });
    const local = heard.mock.calls.at(-1)?.[3] as Map<string, unknown>;
    expect(local.get("inspeksie voltooi")).toEqual({ kind: "finish" });
    expect(local.has("sluit nou")).toBe(false);
  } finally { ctrl.abort(); b.restore(); }
});

it("uses spoken commentary for a terminal photo result and retains the same connection on event errors", async () => {
  const b = browser();
  const request = jest.mocked(apiFetch);
  request.mockReset();
  request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" }).mockResolvedValueOnce({ ok: true });
  const ctrl = new AbortController();
  try {
    const connection = await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn());
    connection.photoUpdate("The photo is being checked.");
    connection.photoUpdate("Front Quarter photo accepted. Please take the Front photo next.", true);
    expect(b.dc.send).toHaveBeenCalledWith(JSON.stringify({ type: "session.commentary.append", event_id: "inspection-photo-2", delegation_id: null, content: "Front Quarter photo accepted. Please take the Front photo next." }));
    b.emit("error", { error: { client_event_id: "inspection-photo-2" } });
    expect(connection.isClosed()).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
  } finally { ctrl.abort(); b.restore(); }
});


describe("dealer-led start", () => {
  it("sets the daily salutation silently before enabling the microphone", async () => {
    const b = browser();
    const request = jest.mocked(apiFetch);
    request.mockReset();
    let ready!: (value: { ok: boolean; salutation?: string }) => void;
    request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" })
      .mockImplementationOnce(() => new Promise(resolve => { ready = resolve; }));
    const ctrl = new AbortController();
    try {
      const status = jest.fn();
      const connection = await connectInspectionVoice(7, ctrl.signal, jest.fn(), status, undefined, undefined, "notes");
      expect(b.dc.send).not.toHaveBeenCalled();
      expect(b.track.enabled).toBe(false);
      b.emit("session.started");
      ready({ ok: true, salutation: "Good morning" });
      await Promise.resolve();
      expect(status.mock.calls.at(-1)?.[0]).toBe("listening");
      expect(b.track.enabled).toBe(true);
      expect(JSON.parse(String(b.dc.send.mock.calls[0][0]))).toMatchObject({
        type: "session.instructions.append", content: expect.stringContaining("Good morning"),
      });
      b.emit("session.started");
      b.emit("session.input_transcript.delta", { delta: "Bonnet scratched" });
      await Promise.resolve();
      expect(b.dc.send).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledTimes(2);
      b.emit("error", { error: { client_event_id: "inspection-photo-1" } });
      expect(connection.isClosed()).toBe(false);
    } finally { ctrl.abort(); b.restore(); }
  });

  it("skips the greeting if the dealer begins dictating before readiness", async () => {
    const b = browser();
    const request = jest.mocked(apiFetch);
    request.mockReset();
    let ready!: (value: { ok: boolean; salutation?: string }) => void;
    request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" })
      .mockImplementationOnce(() => new Promise(resolve => { ready = resolve; }));
    const ctrl = new AbortController();
    try {
      const heard = jest.fn();
      const status = jest.fn();
      await connectInspectionVoice(7, ctrl.signal, heard, status, undefined, undefined, "notes");
      b.emit("session.input_transcript.delta", { delta: "Rear rim damaged" });
      ready({ ok: true });
      await Promise.resolve();
      expect(status.mock.calls.at(-1)?.[0]).toBe("listening");
      expect(heard).toHaveBeenCalled();
      expect(b.dc.send).not.toHaveBeenCalled();
    } finally { ctrl.abort(); b.restore(); }
  });

  it("does not send a late greeting after cancellation or when readiness fails", async () => {
    for (const cancel of [true, false]) {
      const b = browser();
      const request = jest.mocked(apiFetch);
      request.mockReset();
      let ready!: (value: { ok: boolean; salutation?: string }) => void;
      let fail!: (reason: Error) => void;
      request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" })
        .mockImplementationOnce(() => new Promise((resolve, reject) => { ready = resolve; fail = reject; }));
      const ctrl = new AbortController();
      try {
        const connection = await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn(), undefined, undefined, "notes");
        if (cancel) { ctrl.abort(); ready({ ok: true }); }
        else fail(new Error("Readiness rejected"));
        await Promise.resolve(); await Promise.resolve();
        expect(b.dc.send).toHaveBeenCalledTimes(1);
        expect(b.dc.send).toHaveBeenCalledWith(JSON.stringify({ type: "session.close" }));
        expect(connection.isClosed()).toBe(true);
      } finally { ctrl.abort(); b.restore(); }
    }
  });

  it("does not add a startup greeting to the guided personality", async () => {
    const b = browser();
    const request = jest.mocked(apiFetch);
    request.mockReset();
    request.mockResolvedValueOnce({ sdp: "v=0", ticket: "ticket" }).mockResolvedValueOnce({ ok: true });
    const ctrl = new AbortController();
    try {
      const vehicle = { year: 2023, make: "Toyota", model: "Hilux", derivative: "Extra", vin: "omit" };
      await connectInspectionVoice(7, ctrl.signal, jest.fn(), jest.fn(), undefined, undefined, "guided", undefined, { vehicle });
      await Promise.resolve();
      expect(JSON.parse(String(request.mock.calls[0][1]?.body)).vehicle).toEqual({ year: 2023, make: "Toyota", model: "Hilux" });
      expect(b.dc.send).not.toHaveBeenCalled();
    } finally { ctrl.abort(); b.restore(); }
  });
});
