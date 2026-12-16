/**
 * The web's live camera for a licence disc (#211, #240). expo-camera's web CameraView asks the browser for no size
 * (phones then give 640x480) and reads the whole frame with the browser's detector: far too coarse for the disc's
 * dense PDF417, so it never read one. This asks for a high-resolution stream up front and, several times a second,
 * reads only the square around the circle, at the video's full resolution and enlarged so the barcode's modules are
 * about 3 px: first with the browser's own detector where it does PDF417 (quick), then with ZXing (tries harder,
 * turned 90°/180°/270° and inverted). One read at a time: the next starts EVERY_MS after the last ends.
 * The torch, where the camera has one (a torch that doesn't come on is reported). Zoom (#268): the camera's own where
 * it has one (Chrome on Android, mostly); otherwise the preview is enlarged around the circle and the read crop
 * tightened to the same part of the frame, up to 2x. A stream that won't play, or a camera that stops, is reported as
 * a camera that couldn't start. Every 20th read logs the stream and crop sizes and which reader read it.
 */
import React, { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { WebDiscCameraProps } from "./WebDiscCamera";
import { discCrop } from "./discCrop";
import { barcodeReaders } from "./zxingWasm";

const SIZE = { width: { ideal: 2560 }, height: { ideal: 1440 } }; // the browser gives the nearest it can
const EVERY_MS = 120;
const SNAPSHOT_MAX = 1600; // the frame kept with a read disc, long edge
const DIGITAL_MAX = 2; // without the camera's own zoom: enlarging the video further only blurs

/** The size again (a constraint left out may fall back to the default), with the torch and the zoom where the camera
 * has them: separate sets, so one the camera refuses doesn't take the other with it. */
function constraints(t: MediaStreamTrack, p: WebDiscCameraProps): MediaTrackConstraints {
  const caps = (t.getCapabilities?.() ?? {}) as any;
  const advanced = [
    caps.torch && { torch: p.torch },
    caps.zoom && { zoom: Math.min(caps.zoom.max, Math.max(caps.zoom.min ?? 1, p.zoom || 1)) },
  ].filter(Boolean) as MediaTrackConstraintSet[];
  return { ...SIZE, advanced };
}

export function WebDiscCamera({ ref, ...props }: WebDiscCameraProps) {
  const video = useRef<HTMLVideoElement | null>(null);
  const track = useRef<MediaStreamTrack | null>(null);
  const latest = useRef(props); // the loop and the stream outlive renders: they read the newest props
  useEffect(() => { latest.current = props; });
  const [optical, setOptical] = useState(false); // the camera zooms itself: the preview isn't enlarged

  useEffect(() => {
    let stopped = false, tries = 0, stream: MediaStream | null = null, own = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let canvas: HTMLCanvasElement | undefined;
    const tick = async () => {
      try {
        await readOnce();
      } catch (e) {
        console.warn("[scan] a read failed", e); // the next one still runs
      }
      if (!stopped) timer = setTimeout(tick, EVERY_MS);
    };
    const readOnce = async () => {
      const v = video.current;
      if (v && latest.current.onBarcodeScanned && v.videoWidth && v.readyState >= 2) {
        // Enlarged by hand (no camera zoom): the circle covers 1/zoom as much of the frame.
        const { circle, zoom } = latest.current, z = own ? 1 : zoom || 1;
        const c = discCrop(v.videoWidth, v.videoHeight, v.clientWidth || v.videoWidth, v.clientHeight || v.videoHeight, { ...circle, r: circle.r / z });
        canvas ??= document.createElement("canvas");
        canvas.width = c.outW;
        canvas.height = c.outH;
        const ctx = canvas.getContext("2d");
        let by = "none";
        if (ctx) {
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(v, c.x, c.y, c.w, c.h, 0, 0, c.outW, c.outH);
          for (const reader of barcodeReaders()) {
            const data = (await reader.detect(canvas).catch(() => []))[0]?.rawValue;  // silent-ok: a frame the reader can't decode is skipped; the next one is tried
            if (data && !stopped) {
              by = reader.name;
              latest.current.onBarcodeScanned?.({ data });
              break;
            }
          }
        }
        if (tries++ % 20 === 0) {
          const t = track.current?.getSettings?.();
          console.debug(`[scan] track ${t?.width}x${t?.height}, video ${v.videoWidth}x${v.videoHeight}, crop ${Math.round(c.w)}x${Math.round(c.h)} -> ${c.outW}x${c.outH}, `
            + `readers ${barcodeReaders().map((r) => r.name).join("+") || "none"}, read by ${by}`);
        }
      }
    };
    navigator.mediaDevices.getUserMedia({ audio: false,
      video: { facingMode: { ideal: "environment" }, ...SIZE, advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] } })
      .then(async (s) => {
        stream = s;
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        const t = s.getVideoTracks()[0];
        if (!t || t.readyState === "ended") throw new Error("The camera stopped as it started.");
        track.current = t;
        // The camera taken away later (another app, unplugged): said like a camera that couldn't start.
        t.addEventListener?.("ended", () => { if (!stopped) latest.current.onMountError?.({ nativeEvent: new Error("The camera stopped.") }); });
        if (video.current) {
          video.current.srcObject = s;
          await video.current.play?.(); // a video that won't play is a camera that couldn't start
        }
        if (stopped) return;
        const caps = (t.getCapabilities?.() ?? {}) as any;
        own = (caps.zoom?.max ?? 1) >= 2;
        setOptical(own);
        latest.current.onTorchAvailable?.(!!caps.torch);
        latest.current.onZoomMax?.(own ? caps.zoom.max : DIGITAL_MAX);
        const got = t.getSettings?.();
        if (got?.width && got?.height) latest.current.onStream?.(`${got.width}x${got.height}`);
        latest.current.onCameraReady?.();
        void tick();
      })
      .catch((e) => { if (!stopped) latest.current.onMountError?.({ nativeEvent: e }); });
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop()); // the camera light goes off
      track.current = null;
    };
  }, []);

  useEffect(() => {
    const t = track.current;
    if (!t || !(t.getCapabilities?.() as any)?.torch) return;
    const on = props.torch;
    // Refused, or not taking effect where the browser says (Chrome reports the torch's state): the screen turns its
    // light button back off.
    t.applyConstraints(constraints(t, latest.current))
      .then(() => { const now = (t.getSettings?.() as any)?.torch; if (now !== undefined && now !== on) throw new Error("torch unchanged"); })
      .catch(() => { if (on && track.current === t) latest.current.onTorchFailed?.(); });
  }, [props.torch]);

  useEffect(() => {
    const t = track.current;
    if (t && (t.getCapabilities?.() as any)?.zoom) t.applyConstraints(constraints(t, latest.current)).catch(() => {}); // silent-ok: refused: the zoom stays as it was
  }, [props.zoom]);

  useImperativeHandle(ref, () => ({
    async takePictureAsync(o: { quality?: number } = {}) {
      const v = video.current;
      if (!v?.videoWidth) throw new Error("The camera isn't ready yet.");
      const k = Math.min(1, SNAPSHOT_MAX / Math.max(v.videoWidth, v.videoHeight));
      const c = document.createElement("canvas");
      c.width = Math.round(v.videoWidth * k);
      c.height = Math.round(v.videoHeight * k);
      c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
      return { base64: c.toDataURL("image/jpeg", o.quality ?? 0.8) };
    },
  }), []);

  const digital = !optical && (props.zoom ?? 1) > 1; // enlarged around the circle, which stays put
  return <video ref={video} autoPlay playsInline muted style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover",
    ...(digital && { transform: `scale(${props.zoom})`, transformOrigin: `${props.circle.x}px ${props.circle.y}px` }) }} />;
}
