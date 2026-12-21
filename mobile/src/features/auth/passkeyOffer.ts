/**
 * The passkey offer after a password sign-in (#1308): asked once per account on each device. "added" when this device
 * made a passkey or signed in with one; "declined" after Not now. Kept on the device only; the server is not involved.
 */
import { storage } from "@/src/utils/storage";
import { preferPasskey } from "./passkeyPreference";

type Answer = "added" | "declined";
const key = (userId: string) => `passkey.offer.${userId}`;

export async function offerAnswered(userId: string): Promise<boolean> {
  return !!(await storage.getItem<string>(key(userId), ""));
}

export async function answerOffer(userId: string, answer: Answer): Promise<void> {
  if (answer === "added") preferPasskey(true);
  await storage.setItem(key(userId), answer);
}
