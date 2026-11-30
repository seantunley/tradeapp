// Shrink a picked photo before it is uploaded (APP-5): full-resolution phone photos as base64 made one
// submission 10-40 MB on mobile data. Vehicle photos are shown at most ~1200 px wide in the app and PDFs,
// so 1600 px on the long edge at JPEG quality 0.6 loses nothing visible. Licence-disc scans are NOT passed
// through here: the barcode needs the full resolution.
import * as ImageManipulator from "expo-image-manipulator";
import type { ImagePickerAsset } from "expo-image-picker";

const MAX_EDGE = 1600;

export async function toUploadDataUrl(asset: ImagePickerAsset): Promise<string | null> {
  try {
    const { width = 0, height = 0, uri } = asset;
    const actions = Math.max(width, height) > MAX_EDGE
      ? [width >= height ? { resize: { width: MAX_EDGE } } : { resize: { height: MAX_EDGE } }]
      : [];
    const out = await ImageManipulator.manipulateAsync(uri, actions, {
      compress: 0.6,
      format: ImageManipulator.SaveFormat.JPEG,
      base64: true,
    });
    if (out.base64) return `data:image/jpeg;base64,${out.base64}`;
  } catch (e) {
    console.warn("Photo resize failed; uploading the original", e);
  }
  return asset.base64 ? `data:image/jpeg;base64,${asset.base64}` : null;
}
