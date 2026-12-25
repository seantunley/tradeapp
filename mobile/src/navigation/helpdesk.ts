import { Platform } from "react-native";

export type DeskRole = "helpdesk_agent" | "helpdesk_manager";

/** The help desk's own address: in a browser it installs as its own app (#1554). */
export const atHelpdesk = (path: string) => /^\/helpdesk\/?$/.test(path);

/** There its page also signs people in and out. The phone app has one sign-in page for everyone. */
export const deskIsOwnApp = () => Platform.OS === "web";

export function isHelpdesk(role?: string): role is DeskRole {
  return role === "helpdesk_agent" || role === "helpdesk_manager";
}
