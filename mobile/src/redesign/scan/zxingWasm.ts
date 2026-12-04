/** Native reads barcodes itself (expo-camera): nothing to load and no readers (the web version is zxingWasm.web.ts). */
import type { DiscReader } from "./zxingWasm.web";

export async function prepareBarcodeReader(): Promise<void> {}
export const barcodeReaders = (): DiscReader[] => [];
