import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { HelpCentre } from "@/src/redesign/support/HelpCentre";
import { SupportContent } from "@/src/redesign/support/SupportRedesign";
import { validTicketId } from "@/src/features/helpdesk/api";
import { safeTarget } from "@/src/features/notifications/pushOpen";

const mockFetch = jest.fn<(path: string, init?: RequestInit) => Promise<unknown>>();
const mockReset = jest.fn();
let mockReady = true;
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: RequestInit) => mockFetch(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "d1", role: "dealer" } }) }));
jest.mock("@/src/redesign/auth/securityCheck", () => ({
  useSecurityCheck: (action: string) => ({ ready: mockReady, headers: { verification: action }, reset: mockReset }),
}));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("expo-image-picker", () => ({
  launchImageLibraryAsync: async () => ({ assets: [{ uri: "original", width: 3000, height: 1000 }] }),
}));
jest.mock("expo-image-manipulator", () => ({
  manipulateAsync: async () => ({ uri: "file:///resized.jpg" }), SaveFormat: { JPEG: "jpeg" },
}));

jest.mock("expo-file-system/legacy", () => ({
  getInfoAsync: async () => ({ exists: true, size: 123 }),
  deleteAsync: async () => undefined,
}));

const id = "HD-302BEEFD01234567";
const at = "2026-12-10T13:15:00Z";
const ticket = { id, subject: "Problem with photos", category: "bug", status: "resolved", version: 8, updated_at: at,
  events: [
    { id: "e1", author: "Support", at, action: "Resolved", message: "Please try again.", attachment: true },
    { id: "e2", author: "Support", at, action: "Note", message: "Hidden note", internal: true },
  ],
};

describe("Support tickets", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockReset.mockReset();
    mockReady = true;
  });

  it.each(["bug", "feature"])("opens %s from Help and sends only the selected fields and resized image", async category => {
    mockFetch.mockResolvedValueOnce(ticket);
    await render(<SupportContent embedded vehicle={{ reference: "TA0001", screen: "Valuation details" }} />);
    expect(mockFetch).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText(category === "bug" ? "Report a bug" : "Request a feature"));
    await fireEvent.changeText(screen.getByTestId("ticket-subject"), ticket.subject);
    await fireEvent.changeText(screen.getByTestId("ticket-message"), "Photo order changes");
    await fireEvent.press(screen.getByTestId("ticket-attach"));
    expect(await screen.findByText("Remove screenshot")).toBeTruthy();
    const append = jest.spyOn(FormData.prototype, "append");
    try {
      await fireEvent.press(screen.getByTestId("ticket-submit"));
      expect(append).toHaveBeenCalledWith("screenshot", expect.objectContaining({ uri: "file:///resized.jpg", type: "image/jpeg" }));
    } finally {
      append.mockRestore();
    }
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe("/api/helpdesk/tickets");
    const form = mockFetch.mock.calls[0][1]?.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(JSON.parse(String(form.get("fields")))).toEqual({ subject: ticket.subject, category, message: "Photo order changes" });
    expect(await screen.findByText("Please try again.")).toBeTruthy();
  });

  it("sends the same draft again as the same ticket, and a changed or later one as a new one", async () => {
    const empty = { tickets: [], more: false };
    mockFetch.mockResolvedValueOnce(empty).mockRejectedValueOnce(new Error("Network request failed"))
      .mockRejectedValueOnce(new Error("Network request failed")).mockResolvedValueOnce(ticket)
      .mockResolvedValueOnce(empty).mockResolvedValue(ticket);
    await render(<HelpCentre hours="" wide={false} tickets="dealer" contact={null} />);
    const write = async (subject: string) => {
      await fireEvent.changeText(screen.getByTestId("ticket-subject"), subject);
      await fireEvent.changeText(screen.getByTestId("ticket-message"), "Photo order changes");
      await fireEvent.press(screen.getByTestId("ticket-submit"));
    };
    await fireEvent.press(screen.getByTestId("help-my-tickets"));
    await fireEvent.press(await screen.findByText("New ticket"));
    await write("Photos");
    expect(await screen.findByText("Network request failed")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("ticket-submit"));
    await write("Photos on my phone");
    await fireEvent.press((await screen.findAllByText("My tickets")).at(-1)!);
    await fireEvent.press(await screen.findByText("New ticket"));
    await write("Photos on my phone");
    const keys = mockFetch.mock.calls.filter(([, init]) => init?.method === "POST")
      .map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys).toHaveLength(4);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys.slice(1)).size).toBe(3);
  });

  it("keeps the draft when changing the category and updates the prompt", async () => {
    await render(<SupportContent embedded />);
    await fireEvent.press(screen.getByText("Report a bug"));
    await fireEvent.changeText(screen.getByTestId("ticket-subject"), "Photos");
    expect(screen.queryByRole("radio")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Category"));
    expect(screen.getAllByRole("radio")).toHaveLength(9);
    await fireEvent.press(screen.getByLabelText("Request a feature"));
    expect(screen.getByTestId("ticket-subject").props.value).toBe("Photos");
    expect(screen.getByTestId("ticket-message").props.placeholder).toContain("What would you like");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("addresses the dealer directly in the queue and thread", async () => {
    const waiting = { ...ticket, status: "waiting" };
    mockFetch.mockResolvedValueOnce({ tickets: [waiting], more: false }).mockResolvedValueOnce(waiting);
    await render(<HelpCentre hours="" wide={false} tickets="dealer" contact={null} />);
    await fireEvent.press(screen.getByTestId("help-my-tickets"));
    expect(await screen.findByText("Awaiting your reply")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("open-" + id));
    expect(await screen.findByText(/Awaiting your reply/)).toBeTruthy();
    expect(screen.queryByText(/Awaiting dealer/)).toBeNull();
  });

  it("reads history on demand, hides notes, and uses the dealer-visible version to reopen", async () => {
    mockFetch.mockResolvedValueOnce({ tickets: [ticket], more: false }).mockResolvedValueOnce(ticket)
      .mockRejectedValueOnce(new Error("This ticket changed. Refresh before saving."))
      .mockResolvedValueOnce({ ...ticket, version: 9 }).mockResolvedValueOnce({ ...ticket, version: 10, status: "open" });
    await render(<HelpCentre hours="" wide={false} tickets="dealer" contact={null} />);
    await fireEvent.press(screen.getByTestId("help-my-tickets"));
    await fireEvent.press(await screen.findByTestId("open-" + id));
    expect(await screen.findByText("View screenshot")).toBeTruthy();
    expect(screen.queryByText("Hidden note")).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    await fireEvent.changeText(screen.getByTestId("ticket-message"), "Still happening");
    await fireEvent.press(screen.getByTestId("ticket-submit"));
    expect(await screen.findByText("This ticket changed. Refresh before saving.")).toBeTruthy();
    await fireEvent.press(screen.getByText("Refresh"));
    await fireEvent.press(screen.getByTestId("ticket-submit"));
    expect(JSON.parse(String(mockFetch.mock.calls[4][1]?.body))).toEqual({ version: 9, message: "Still happening", reopen: true });
    expect(await screen.findByText("Reply to support")).toBeTruthy();
  });

  it("keeps account recovery public and generic, waits for the check and renews it", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true });
    mockReady = false;
    const ui = () => <HelpCentre hours="" wide contact={null} tickets="public" />;
    const view = await render(ui());
    await fireEvent.press(screen.getByTestId("help-access"));
    expect(screen.queryByTestId("ticket-attach")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Category"));
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.queryByLabelText("Report a bug")).toBeNull();
    await fireEvent.press(screen.getByLabelText("MFA reset"));
    await fireEvent.changeText(screen.getByTestId("ticket-email"), "member@example.test");
    await fireEvent.changeText(screen.getByTestId("ticket-message"), "Authenticator unavailable");
    await fireEvent.press(screen.getByTestId("ticket-submit"));
    expect(mockFetch).not.toHaveBeenCalled();
    mockReady = true;
    await view.rerender(ui());
    await fireEvent.press(screen.getByTestId("ticket-submit"));
    expect(mockFetch).toHaveBeenCalledWith("/api/helpdesk/public", {
      method: "POST", headers: { verification: "support_request" },
      body: JSON.stringify({ email: "member@example.test", category: "mfa", message: "Authenticator unavailable" }),
    });
    expect(mockReset).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Request received")).toBeTruthy();
  });

  it("drops the thread and reply draft on a session change", async () => {
    mockFetch.mockResolvedValueOnce({ tickets: [ticket], more: false }).mockResolvedValueOnce(ticket);
    await render(<SupportContent embedded />);
    await fireEvent.press(screen.getByTestId("help-my-tickets"));
    await fireEvent.press(await screen.findByTestId("open-" + id));
    await fireEvent.changeText(await screen.findByTestId("ticket-message"), "My reply");
    await act(async () => bumpAuthGeneration());
    expect(screen.getByTestId("help-home")).toBeTruthy();
    expect(screen.queryByTestId("ticket-message")).toBeNull();
  });

  it("accepts only the precise ticket path for tapped notifications", () => {
    const path = "/support?ticket=" + id;
    expect(validTicketId(id)).toBe(true);
    expect(safeTarget(path)).toBe(path);
    expect(safeTarget(path + "&redirect=other")).toBeNull();
    expect(safeTarget("/support?ticket=../admin")).toBeNull();
    expect(validTicketId([id])).toBe(false);
  });
});
