/** The web's live disc camera (WebDiscCamera.web.tsx). Native uses expo-camera's CameraView and never renders this. */
import type React from "react";

export type DiscCircle = { x: number; y: number; r: number };
export type WebDiscCameraProps = {
  /** The circle the disc is fitted into, in the camera area's own coordinates: only around it is read. */
  circle: DiscCircle;
  torch: boolean;
  /** 1 (the default), 2 or 3: the camera's own zoom where it has one, else the preview enlarged around the circle and the read
   * crop tightened to match. */
  zoom?: number;
  /** The most zoom on offer: the camera's own, or 2 when it has none (enlarging further only blurs). */
  onZoomMax?: (max: number) => void;
  /** The stream the browser actually gave, "1920x1080" (for the scan measurement, #261). */
  onStream?: (size: string) => void;
  onCameraReady?: () => void;
  onMountError?: (e: { nativeEvent: unknown }) => void;
  onBarcodeScanned?: (r: { data: string }) => void;
  onTorchAvailable?: (available: boolean) => void;
  /** The light was asked for and didn't come on. */
  onTorchFailed?: () => void;
  ref?: React.Ref<{ takePictureAsync: (o?: { quality?: number }) => Promise<{ base64: string }> }>;
};

export function WebDiscCamera(_: WebDiscCameraProps): React.ReactElement | null {
  return null;
}
