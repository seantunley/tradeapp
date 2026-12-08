/**
 * /reset-password?token=<jwt>: the link in the "Reset your password" email (#627). The Car Feed screen for everyone;
 * the classic one is retired. The token is short-lived and single use; the server enforces it (POST
 * /api/auth/reset-password).
 */
import { ResetRedesign } from "@/src/redesign/auth/ResetRedesign";

export default function ResetPasswordEntry() {
  return <ResetRedesign />;
}
