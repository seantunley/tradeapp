import { describe, expect, it } from "@jest/globals";
import { checkPhotoDimensions, checkPhotoPixels, PHOTO_PROBLEMS } from "@/src/features/submit/photoQuality";

const sample = (fn: (x: number, y: number) => number, w = 160, h = 100) => {
  const bytes = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    bytes[i] = bytes[i + 1] = bytes[i + 2] = fn(x, y);
    bytes[i + 3] = 255;
  }
  return checkPhotoPixels(bytes, w, h);
};

describe("standard vehicle photo quality", () => {
  it("rejects portrait and square but accepts landscape including 16:9", () => {
    expect(checkPhotoDimensions(1080, 1920)).toBe("orientation");
    expect(checkPhotoDimensions(1080, 1080)).toBe("orientation");
    expect(checkPhotoDimensions(1280, 720)).toBeNull();
    expect(checkPhotoDimensions(800, 480)).toBeNull();
  });
  it("rejects undersized or invalid dimensions", () => {
    expect(checkPhotoDimensions(640, 480)).toBe("resolution");
    expect(checkPhotoDimensions(1200, 400)).toBe("resolution");
    expect(checkPhotoDimensions(0, 0)).toBe("unreadable");
    expect(checkPhotoDimensions(NaN, 720)).toBe("unreadable");
  });
  it("rejects severely under- and over-exposed photographs", () => {
    expect(sample(() => 15)).toBe("dark");
    expect(sample((x,y) => ((x + y) % 8 < 4 ? 8 : 32))).toBe("dark");
    expect(sample(() => 250)).toBe("bright");
  });
  it("rejects nearly flat and heavily low-frequency images", () => {
    expect(sample(() => 128)).toBe("detail");
    expect(sample((x) => 90 + x / 4)).toBe("detail");
  });
  it("accepts textured scenes, including dark and light vehicles in good light", () => {
    expect(sample((x,y) => ((x + y) % 8 < 4 ? 40 : 180))).toBeNull();
    expect(sample((x,y) => ((x + y) % 8 < 4 ? 16 : 42))).toBeNull();
    expect(sample((x,y) => ((x + y) % 8 < 4 ? 215 : 249))).toBeNull();
  });
  it("rejects missing pixels and has useful, supplier-free orientation instructions", () => {
    expect(checkPhotoPixels(new Uint8ClampedArray(0), 160, 100)).toBe("unreadable");
    expect(PHOTO_PROBLEMS.orientation.message).toContain("Turn your phone sideways");
  });
});
