import { apiFetch } from "@/src/api";

const base = "/api/helpdesk";
export const categoryLabels = {
  account: "Account access", password: "Password reset", mfa: "MFA reset",
  technical: "Technical issue", vehicle: "Vehicle or report", billing: "Billing",
  bug: "Report a bug", feature: "Request a feature", general: "General enquiry",
};
export const statusLabels = {
  new: "New", open: "Open", waiting: "Awaiting dealer", resolved: "Resolved", closed: "Closed",
};
export const dealerStatusLabels = { ...statusLabels, waiting: "Awaiting your reply" };
export type Attachment = { uri: string; blob?: Blob };
export type Category = keyof typeof categoryLabels;
export type Status = keyof typeof statusLabels;
export type Priority = "low" | "normal" | "high" | "urgent";
export type Ticket = {
  id: string; category: Category; subject: string; status: Status; priority?: Priority;
  updated_at: string; created_at: string; version: number; overdue: boolean;
  // Staff-only fields are omitted from the dealer response.
  dealer?: string; requester?: string; email?: string; public?: boolean;
  assignee_id?: string | null; assignee?: string | null; issue_number?: number | null; issue_state?: string | null;
};
export type TicketEvent = {
  id: string; at: string; author: string; action: string; message: string; internal: boolean; attachment: boolean;
};
export type TicketDetail = Ticket & { events: TicketEvent[] };
export type TicketPage = { tickets: Ticket[]; more: boolean; counts: Record<string, number>; latest: string | null };
type Change = {
  version: number; message?: string; screenshot?: Attachment; reopen?: true; priority?: Priority; category?: Category;
  status?: Status; internal?: boolean; assignee_id?: string | null;
};

export const validTicketId = (id: unknown): id is string => typeof id === "string" && /^HD-[0-9A-F]{16}$/.test(id);
const path = (id: string) => base + "/tickets/" + encodeURIComponent(id);
const post = (body: object) => ({ method: "POST", body: JSON.stringify(body) });

function messagePost(input: { screenshot?: Attachment }) {
  const { screenshot, ...fields } = input;
  if (!screenshot) return post(fields);
  const body = new FormData();
  body.append("fields", JSON.stringify(fields));
  if (screenshot.blob) body.append("screenshot", screenshot.blob, "screenshot.jpg");
  else {
    // React Native streams the app's resized cache file via its multipart bridge.
    body.append("screenshot", { uri: screenshot.uri, type: "image/jpeg", name: "screenshot.jpg" } as unknown as Blob);
  }
  return { method: "POST", body };
}

export const listTickets = (view = "all", offset = 0): Promise<TicketPage> =>
  apiFetch(base + "/tickets?view=" + encodeURIComponent(view) + "&offset=" + offset);
export const getTicket = (id: string): Promise<TicketDetail> => apiFetch(path(id));
export const updateTicket = (id: string, change: Change): Promise<TicketDetail> => apiFetch(path(id), messagePost(change));
/** The same `key` sent again (after a lost answer) returns the ticket already opened instead of a second one. */
export const createTicket = (input: { subject: string; category: Category; message: string; screenshot?: Attachment }, key: string): Promise<TicketDetail> =>
  apiFetch(base + "/tickets", { ...messagePost(input), headers: { "Idempotency-Key": key } });
export type AccessCategory = "account" | "password" | "mfa";
export const requestAccessHelp = (input: { email: string; category: AccessCategory; message: string }, headers?: HeadersInit) =>
  apiFetch(base + "/public", { ...post(input), headers });
export const screenshotBlob = (ticketId: string, eventId: string): Promise<Blob> =>
  apiFetch(path(ticketId) + "/attachments/" + encodeURIComponent(eventId), { responseKind: "blob" });
