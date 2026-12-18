/** #1347: quality gate for newly selected standard vehicle photos on the web/PWA.
 * Inspect the same orientation-normalised JPEG that would be staged, not the raw EXIF dimensions.
 * No network, provider calls, persistence or changes to evidence photos.
 */
export type PhotoProblem = "orientation" | "resolution" | "dark" | "bright" | "detail" | "unreadable";

export const PHOTO_PROBLEMS: Record<PhotoProblem, { title: string; message: string }> = {
  orientation: { title: "Landscape photo required", message: "This photo is not in landscape orientation. Turn your phone sideways and retake it, or choose a landscape photo from your gallery." },
  resolution: { title: "Photo resolution too low", message: "Please take a clearer, higher-resolution photo using your camera, or choose a larger original from your gallery." },
  dark: { title: "Photo too dark", message: "Please retake the photo in better light so the vehicle can be seen clearly." },
  bright: { title: "Photo too bright", message: "Please retake the photo away from direct glare or strong backlighting." },
  detail: { title: "Photo lacks detail", message: "This photo appears very blurry or lacks detail. Hold the camera steady, focus on the vehicle and try again." },
  unreadable: { title: "Photo could not be checked", message: "Please retake the photo or choose another image from your gallery." },
};

export const SAMPLE_EDGE = 160;
export function checkPhotoDimensions(width: number, height: number): PhotoProblem | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return "unreadable";
  if (width <= height) return "orientation";
  if (width < 800 || height < 480) return "resolution";
  return null;
}

/** Conservative heuristics, not semantic or forensic checks. Reject only very extreme
 * exposure and near-flat/low-frequency images. Work is bounded by a 160 px long edge.
 */
export function checkPhotoPixels(rgba: Uint8ClampedArray, width: number, height: number): PhotoProblem | null {
  const count = width * height;
  if (width < 3 || height < 3 || rgba.length !== count * 4) return "unreadable";
  const gray = new Float32Array(count);
  let sum = 0, dark = 0, bright = 0;
  for (let i = 0; i < count; i++) {
    const k = i * 4;
    const y = 0.299 * rgba[k] + 0.587 * rgba[k + 1] + 0.114 * rgba[k + 2];
    gray[i] = y;
    sum += y;
    if (y < 50) dark++;
    if (y > 225) bright++;
  }
  const mean = sum / count;
  // Keep textured dark paint/cabin detail usable; reject only near-black exposure here.
  if (mean < 25 && dark / count > 0.9) return "dark";
  if (mean > 240 && bright / count > 0.9) return "bright";
  let lap = 0, gradient = 0, n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x, v = gray[i];
      const d = gray[i - 1] + gray[i + 1] + gray[i - width] + gray[i + width] - 4 * v;
      lap += d * d;
      gradient += Math.abs(v - gray[i + 1]) + Math.abs(v - gray[i + width]);
      n++;
    }
  }
  if (lap / n < 8 && gradient / (2 * n) < 2.5) return "detail";
  return null;
}

/** Browser decoding observes the displayed orientation (including EXIF on the
 * original fallback). A decode/canvas failure is explicit, never a silent pass.
 * The deadline also bounds a stalled browser decoder.
 */
export function checkVehiclePhoto(uri: string): Promise<PhotoProblem | null> {
  return new Promise(resolve => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      resolve("unreadable");
      return;
    }
    const image = new window.Image();
    let done = false;
    const finish = (problem: PhotoProblem | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      image.removeAttribute("src");
      resolve(problem);
    };
    const timer = setTimeout(() => finish("unreadable"), 5000);
    image.onerror = () => finish("unreadable");
    image.onload = () => {
      try {
        const { naturalWidth: width, naturalHeight: height } = image;
        const problem = checkPhotoDimensions(width, height);
        if (problem) { finish(problem); return; }
        const canvas = document.createElement("canvas");
        canvas.width = SAMPLE_EDGE;
        canvas.height = Math.max(3, Math.round(SAMPLE_EDGE * height / width));
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) { finish("unreadable"); return; }
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
        finish(checkPhotoPixels(pixels.data, canvas.width, canvas.height));
      } catch {
        finish("unreadable");
      }
    };
    try { image.src = uri; } catch { finish("unreadable"); }
  });
}
