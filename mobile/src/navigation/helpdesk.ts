export type DeskRole = "helpdesk_agent" | "helpdesk_manager";

export function isHelpdesk(role?: string): role is DeskRole {
  return role === "helpdesk_agent" || role === "helpdesk_manager";
}
