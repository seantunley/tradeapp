/** Sign in (#1a, #1c): the Car Feed screen for everyone, dealers and admins (#622: the classic one is retired). */
import { SignInRedesign } from "@/src/redesign/auth/SignInRedesign";

/** `helpdesk`: drawn inside the help desk's own app (#1554). */
export default function LoginEntry({ helpdesk }: { helpdesk?: boolean }) {
  return <SignInRedesign helpdesk={helpdesk} />;
}
