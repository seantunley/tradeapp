/**
 * The redesign's shared foundations (#476 review): table and tab key logic, breakpoints and the rail, labelled fields
 * on iOS/Android, chips and buttons, reduced motion, one toast host (its look follows the redesign, the flag and
 * sign-in/sign-out), and the dialog (Esc/back closes it; a toast raised while it is open shows inside it).
 * Browser focus and key handling are in redesignWebKeys.test.tsx.
 */
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import React from "react";
import { AccessibilityInfo, Animated, Platform, StyleSheet } from "react-native";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("react-native-screens", () => ({ FullWindowOverlay: ({ children }: any) => children }));

/* eslint-disable import/first */
import { toast, subscribeToasts, isToastSwipeUp } from "@/src/components/feedback/toast";
import { ToastHost, useToastPill } from "@/src/components/feedback/ToastHost";
import { Sheet } from "@/src/redesign/Sheet";
import { stepRow } from "@/src/redesign/Table";
import { CONTROL, dealerWideFrom, isDesk, LAYOUT, railWidth } from "@/src/redesign/tokens";
import { Btn, Chip, Field, Labelled, nextTab, Seg, Toggle } from "@/src/redesign/ui";
/* eslint-enable import/first */

const clearToasts = () => act(async () => {
  let list: { id: number }[] = [];
  subscribeToasts((l) => { list = l; })();
  list.forEach((t) => toast.dismiss(t.id));
});

describe("table rows: where J/K go", () => {
  const keys = ["a", "b", "c"];
  it("steps down and up from the focused row and stops at the ends", () => {
    expect(stepRow(keys, "a", { key: "j" })).toBe("b");
    expect(stepRow(keys, "b", { key: "ArrowDown" })).toBe("c");
    expect(stepRow(keys, "c", { key: "j" })).toBeNull();
    expect(stepRow(keys, "b", { key: "k" })).toBe("a");
    expect(stepRow(keys, "a", { key: "ArrowUp" })).toBeNull();
  });
  it("follows the row's key after the list is filtered or re-ordered", () => {
    expect(stepRow(["c", "b", "a"], "b", { key: "j" })).toBe("a");
    expect(stepRow(["a", "c"], "c", { key: "k" })).toBe("a");
    expect(stepRow(["a", "c"], "b", { key: "j" })).toBeNull(); // the row is gone
  });
  it("does nothing for keys from elsewhere, keys already handled, modifiers or other keys", () => {
    expect(stepRow(keys, null, { key: "j" })).toBeNull();
    expect(stepRow(keys, "a", { key: "j", defaultPrevented: true })).toBeNull();
    expect(stepRow(keys, "a", { key: "j", ctrlKey: true })).toBeNull();
    expect(stepRow(keys, "a", { key: "Enter" })).toBeNull(); // Enter is the row's own press
  });
});

describe("tabs: where the arrow keys go", () => {
  const keys = ["market", "covers", "photos"];
  it("moves, wraps, and jumps to the ends", () => {
    expect(nextTab(keys, "market", "ArrowRight")).toBe("covers");
    expect(nextTab(keys, "photos", "ArrowRight")).toBe("market");
    expect(nextTab(keys, "market", "ArrowLeft")).toBe("photos");
    expect(nextTab(keys, "covers", "Home")).toBe("market");
    expect(nextTab(keys, "covers", "End")).toBe("photos");
    expect(nextTab(keys, "covers", "Enter")).toBeNull();
  });
});

describe("breakpoints and widths", () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it("the redesign is desktop from 960 on the web; the classic chrome keeps 1024", () => {
    expect(dealerWideFrom(true)).toBe(960);
    expect(dealerWideFrom(false)).toBe(1024);
    expect(LAYOUT.deskFrom).toBe(960);
    expect("col" in LAYOUT).toBe(false); // no centred column cap
  });

  it("the desktop layout starts at 960, on the web only", () => {
    expect(isDesk(959, "web")).toBe(false);
    expect(isDesk(960, "web")).toBe(true);
    expect(isDesk(1920, "web")).toBe(true);
    expect(isDesk(1366, "ios")).toBe(false); // a tablet app is never the desktop layout
    expect(isDesk(1366, Platform.OS)).toBe(Platform.OS === "web");
  });

  it("the rail narrows so the main column keeps its room near the breakpoint", () => {
    expect(railWidth(960)).toBe(260);
    expect(railWidth(1099)).toBe(260);
    expect(railWidth(1100)).toBe(300);
    expect(railWidth(1359)).toBe(300);
    expect(railWidth(1360)).toBe(380);
    expect(railWidth(1920)).toBe(380);
  });
});

describe("controls", () => {
  it("keeps small phone actions at least 44 points tall", async () => {
    await render(<><Btn small label="Export" testID="export" /><Btn kind="link" label="Edit" testID="edit" /></>);
    expect(screen.getByTestId("export")).toHaveStyle({ minHeight: 44 });
    expect(screen.getByTestId("edit")).toHaveStyle({ minHeight: 44, minWidth: 44 });
  });

  it("a labelled field is named by its label and its error is announced (iOS/Android)", async () => {
    await render(<Labelled label="Mobile" error="Enter a 10-digit mobile number."><Field testID="mo" /></Labelled>);
    const field = screen.getByTestId("mo");
    expect(field.props.accessibilityLabel).toBe("Mobile");
    expect(field.props.accessibilityHint).toBe("Enter a 10-digit mobile number.");
    expect(screen.getByText("Enter a 10-digit mobile number.").props.role).toBe("alert");
  });

  it("uses the shared mint and gunmetal choice and switch surfaces", async () => {
    const choose = jest.fn();
    await render(<>
      <Seg options={[{ key: "yes", label: "Yes" }, { key: "no", label: "No" }]} value="yes" onChange={choose} testID="choice" />
      <Toggle value label="Alerts" onChange={choose} testID="switch-on" />
      <Toggle value={false} label="Other alerts" onChange={choose} testID="switch-off" />
    </>);
    const styleOf = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style);
    expect(styleOf("choice-yes")).toMatchObject({ backgroundColor: CONTROL.selected, borderRadius: CONTROL.radius });
    expect(styleOf("choice-no")).toMatchObject({ backgroundColor: CONTROL.surface, borderRadius: CONTROL.radius });
    expect(styleOf("switch-on").backgroundColor).toBe(CONTROL.selected);
    expect(styleOf("switch-off").backgroundColor).toBe(CONTROL.surface);
    await fireEvent.press(screen.getByTestId("choice-no"));
    expect(choose).toHaveBeenCalledWith("no");
  });

  it("a chip says whether it is chosen; a disabled button does nothing", async () => {
    const pressed = jest.fn();
    await render(<><Chip label="Fair" on testID="chip" /><Btn label="Send" disabled onPress={pressed} testID="btn" /></>);
    expect(screen.getByTestId("chip").props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    fireEvent.press(screen.getByTestId("btn"));
    expect(pressed).not.toHaveBeenCalled();
  });
});

describe("toast swipe direction", () => {
  it("accepts only a deliberate single-finger upward swipe", () => {
    expect(isToastSwipeUp(5, -65, 1)).toBe(true);
    expect(isToastSwipeUp(5, -65, 0)).toBe(true); // last finger released
    expect(isToastSwipeUp(5, -20, 1)).toBe(false);
    expect(isToastSwipeUp(5, 65, 1)).toBe(false);
    expect(isToastSwipeUp(70, -50, 1)).toBe(false);
    expect(isToastSwipeUp(0, -65, 2)).toBe(false);
  });
});

describe("one toast host", () => {
  afterEach(() => clearToasts());

  function Redesign({ on }: { on: boolean }) { useToastPill(on); return null; }

  it("shows the classic toast until a redesign screen is mounted, then the pill, and the classic again after it goes", async () => {
    const view = await render(<><ToastHost /><Redesign on /></>);
    await act(async () => { toast.success("Cover placed"); });
    expect(screen.getByTestId("toast-pills")).toBeTruthy();
    expect(screen.getAllByText("Cover placed")).toHaveLength(1);
    await view.rerender(<ToastHost />); // signed out: the dealer layout is gone
    expect(screen.queryByTestId("toast-pills")).toBeNull();
    expect(screen.getAllByText("Cover placed")).toHaveLength(1);
  });

  it("stays classic with the flag off (or for an admin)", async () => {
    await render(<><ToastHost /><Redesign on={false} /></>);
    await act(async () => { toast.info("Copied"); });
    expect(screen.queryByTestId("toast-pills")).toBeNull();
    expect(screen.getByText("Copied")).toBeTruthy();
  });

  it("the pill stays while the sign-in page and the dealer layout overlap, and goes when both have", async () => {
    const view = await render(<><ToastHost /><Redesign on /><Redesign on /></>);
    await view.rerender(<><ToastHost /><Redesign on /></>);
    await act(async () => { toast.info("Signed in"); });
    expect(screen.getByTestId("toast-pills")).toBeTruthy();
    await view.rerender(<ToastHost />);
    expect(screen.queryByTestId("toast-pills")).toBeNull();
  });
});

describe("Sheet", () => {
  afterEach(() => { jest.restoreAllMocks(); return clearToasts(); });

  it("shows its title and buttons, closes on Esc or the back button, and its veil is not a stop for screen readers", async () => {
    const onClose = jest.fn();
    await render(<Sheet open onClose={onClose} title="Decline this car?" testID="dlg" actions={<Btn label="Decline" testID="ok" />}>Text</Sheet>);
    expect(screen.getByTestId("dlg-x")).toHaveStyle({ width: 44, height: 44 });
    expect(screen.getByText("Decline this car?")).toBeTruthy();
    expect(screen.getByTestId("ok")).toBeTruthy();
    // The veil closes it on a tap but is outside the dialog's modal part: screen readers never reach it.
    expect(screen.queryByTestId("dlg-veil")).toBeNull();
    expect(screen.getByTestId("dlg-veil", { includeHiddenElements: true }).props.accessible).toBe(false);
    await act(async () => { fireEvent(screen.getByTestId("dlg"), "requestClose"); }); // Esc on the web, back on Android
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a toast raised while it is open shows inside it, once", async () => {
    await render(<><ToastHost /><Sheet open onClose={() => {}} title="Close the trade" testID="dlg" /></>);
    await act(async () => { toast.error("Couldn't save the outcome", "Try again."); });
    expect(screen.getAllByText("Couldn't save the outcome")).toHaveLength(1);
    expect(within(screen.getByTestId("dlg-layer")).getByText("Couldn't save the outcome")).toBeTruthy();
  });

  it("does not animate when the system asks for reduced motion", async () => {
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    const timing = jest.spyOn(Animated, "timing");
    const view = await render(<Sheet open onClose={() => {}} title="Decline this car?" />);
    await act(async () => {});
    await view.rerender(<Sheet open={false} onClose={() => {}} title="Decline this car?" />);
    const last = timing.mock.calls[timing.mock.calls.length - 1][1] as { duration: number };
    expect(last.duration).toBe(0);
  });
});
