/**
 * Toasts: shown at the bottom right, errors explained (the server's reason and what to do), at most four at a time,
 * dismissable, and only one host shows them (the topmost, e.g. inside an open pop-up).
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("react-native-screens", () => ({ FullWindowOverlay: ({ children }: any) => children }));

const { toast, describeError, subscribeToasts } = require("@/src/components/feedback/toast");
const { ToastHost } = require("@/src/components/feedback/ToastHost");

const http = (status: number, message: string) => Object.assign(new Error(message), { status });
const current = () => {
  let list: any[] = [];
  subscribeToasts((l: any[]) => { list = l; })();
  return list;
};

describe("toasts", () => {
  afterEach(async () => act(async () => { current().forEach((t: any) => toast.dismiss(t.id)); }));

  test("errors say why and what to do", () => {
    expect(describeError(http(409, "This invoice was paid meanwhile."))).toEqual({
      detail: "This invoice was paid meanwhile.",
      hint: "Someone else changed this in the meantime. Refresh to see the latest, then try again.",
    });
    expect(describeError(http(503, "HTTP 503")).hint).toMatch(/busy/);
    expect(describeError(http(503, "HTTP 503")).detail).toBeUndefined(); // "HTTP 503" says nothing: not shown
    expect(describeError(new TypeError("Failed to fetch"))).toEqual({
      detail: "TradeAPP couldn't be reached.", hint: "Check your internet connection, then try again.",
    });
    expect(describeError(http(401, "Token expired")).hint).toMatch(/Sign in again/);
    expect(describeError(undefined, "Could not save the supplier.").detail).toBe("Could not save the supplier.");
    expect(describeError("Plain words.").detail).toBe("Plain words.");
  });

  test("shown with their detail, at most four, and dismissable", async () => {
    await render(<ToastHost />);
    await act(async () => {
      toast.success("Saved", "Dealership details updated.");
      toast.error("Couldn't save the supplier", http(403, "Managers only."));
    });
    expect(screen.getByText("Dealership details updated.")).toBeTruthy();
    expect(screen.getByText("Managers only.")).toBeTruthy();
    expect(screen.getByText(/doesn't have permission/)).toBeTruthy();
    await act(async () => { for (let i = 0; i < 5; i++) toast.info(`Note ${i}`); });
    expect(current()).toHaveLength(4); // the oldest go first
    fireEvent.press(screen.getAllByLabelText("Dismiss message")[0]);
    expect(current()).toHaveLength(3);
  });

  test("only the topmost host shows them (a pop-up's own host while it is open)", async () => {
    const view = await render(<><ToastHost /><ToastHost /></>);
    await act(async () => { toast.warning("Name required", "Enter the supplier's name."); });
    expect(screen.getAllByText("Name required")).toHaveLength(1);
    view.unmount();
  });
});
