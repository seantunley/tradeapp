/** The web's live disc camera (WebDiscCamera.web.tsx). Native uses expo-camera's CameraView and never renders this. */
import type React from "react";

export type DiscCircle = { x: number; y: number; r: number };
export type WebDiscCameraProps = {
  /** The circle the disc is fitted into, in the camera area's own coordinates: only around it is read. */
  circle: DiscCircle;
  torch: boolean;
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
