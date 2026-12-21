/**
 * @jest-environment jsdom
 */
/**
 * The redesign's shared parts in a real browser DOM (react-native-web, #476 review): the desktop table's row keys and
 * clicks, the tabs' arrow keys, the dialog's focus (first focus inside, kept inside, Esc, focus back on close), the
 * labelled field's names, and Skip to content.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React, { act, useState } from "react";
type Root = { render: (node: React.ReactNode) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRoot } = require("react-dom/client") as { createRoot: (el: Element) => Root };

jest.mock("react-native", () => jest.requireActual("react-native-web"));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock("@/src/components/feedback/ToastHost", () => ({ ToastHost: () => null }));
jest.mock("@/src/components/WheelPicker", () => () => null);
jest.mock("@/src/redesign/NavIcon", () => ({ NavIcon: () => null }));
jest.mock("@/src/redesign/fonts", () => ({ body: () => ({}), heading: () => ({}), mono: {}, tabular: {}, TYPE: {} }));
jest.mock("@/src/hooks/usePrefersReducedMotion", () => ({ usePrefersReducedMotion: () => true })); // no animation waits
// The dialog's web layer (a portal into the body), as the web build uses it; the test runner would otherwise pick the native one.
jest.mock("@/src/redesign/Layer", () => jest.requireActual("@/src/redesign/Layer.web"));

/* eslint-disable import/first */
import { Pressable, Text, View } from "react-native";
import { DTable, type Col } from "@/src/redesign/Table";
import { Sheet } from "@/src/redesign/Sheet";
import { MainArea, SkipLink } from "@/src/redesign/SkipLink";
import { RatingBlocks } from "@/src/redesign/submit/controls";
import { Field, Labelled, TabsBar } from "@/src/redesign/ui";
/* eslint-enable import/first */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Jest reads window.fetch during teardown, when Expo's lazy native module can no longer load.
// These DOM interactions must stay offline. Replace the getter only in this jsdom suite.
globalThis.fetch = async () => { throw new Error("Unexpected fetch in keyboard and focus tests"); };

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = "";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); });

const show = (el: React.ReactElement) => act(() => { root.render(el); });
const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const press = (el: Element, key: string, type = "keydown", shiftKey = false) => act(() => { el.dispatchEvent(new KeyboardEvent(type, { key, shiftKey, bubbles: true, cancelable: true })); });
/** A whole key press on the focused element: down, then up (react-native-web presses on key-up). */
const tap = async (el: Element, key: string) => { await press(el, key); await press(el, key, "keyup"); };
const title = (dialog: HTMLElement) => document.getElementById(dialog.getAttribute("aria-labelledby")!)!;
const frames = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const selected = (prefix: string) => [...document.querySelectorAll(`[data-testid^="${prefix}-row-"]`)]
  .filter((r) => r.getAttribute("aria-selected") === "true").map((r) => r.getAttribute("data-testid")!.slice(prefix.length + 5));

it("makes the checked rating the tab stop and moves it with an arrow", async () => {
  function Ratings() {
    const [value, setValue] = useState("Poor");
    return <RatingBlocks label="Mechanical" testID="rating" options={["Poor", "Fair", "Good"]} value={value} onChange={setValue} />;
  }
  await show(<Ratings />);
  expect(byId("rating-row").getAttribute("role")).toBe("radiogroup");
  expect(byId("rating-Poor").getAttribute("aria-checked")).toBe("true");
  expect(byId("rating-Fair").tabIndex).toBe(-1);
  await press(byId("rating-Poor"), "ArrowRight");
  expect(document.activeElement).toBe(byId("rating-Fair"));
  expect(byId("rating-Fair").getAttribute("aria-checked")).toBe("true");
  expect(byId("rating-Poor").getAttribute("aria-checked")).toBe("false");
});

type Row = { id: string };
const cols = (onAct: (id: string) => void, extra?: (r: Row) => React.ReactNode): Col<Row>[] => [
  { key: "name", label: "Car", render: (r) => r.id },
  { key: "act", label: "", width: 100, render: (r) => (
    <>
      <Pressable testID={`act-${r.id}`} role="button" onPress={() => onAct(r.id)}><Text>Act</Text></Pressable>
      {extra?.(r)}
    </>
  ) },
];
const rows = (...ids: string[]) => ids.map((id) => ({ id }));

describe("DTable keyboard and clicks", () => {
  it("only renders the two affected rows when focus moves in a long table", async () => {
    const renderValue = jest.fn((r: { id: string }) => r.id);
    const cars = rows(...Array.from({ length: 100 }, (_, i) => String(i)));
    await show(<DTable label="Cars" testID="cars" rows={cars} rowKey={r => r.id}
      columns={[{ key: "id", label: "Car", render: renderValue }]} />);
    await act(() => { byId("cars-row-0").focus(); });
    renderValue.mockClear();
    await press(byId("cars-row-0"), "ArrowDown");
    expect(selected("cars")).toEqual(["1"]);
    expect(renderValue.mock.calls.map(([row]) => row.id)).toEqual(["0", "1"]);
  });
  it("is one Tab stop, and J/K move the focus and the selection between its own rows only", async () => {
    const open = jest.fn();
    await show(<>
      <DTable label="A" testID="A" columns={cols(() => {})} rows={rows("a", "b", "c")} rowKey={(r) => r.id} onOpen={open} />
      <DTable label="B" testID="B" columns={cols(() => {})} rows={rows("x", "y")} rowKey={(r) => r.id} onOpen={open} />
    </>);
    expect(byId("A-row-a").getAttribute("tabindex")).toBe("0");
    expect(byId("A-row-b").getAttribute("tabindex")).toBe("-1");
    expect(document.querySelector('[role="table"]')).toBeTruthy();
    expect(byId("A-row-a").getAttribute("role")).toBe("row");

    await act(() => { byId("A-row-a").focus(); });
    await press(byId("A-row-a"), "j");
    expect(document.activeElement).toBe(byId("A-row-b"));
    expect(selected("A")).toEqual(["b"]);
    expect(selected("B")).toEqual([]); // the other table never moves
    await press(byId("A-row-b"), "ArrowDown");
    await press(byId("A-row-c"), "j"); // the last row stays put
    expect(selected("A")).toEqual(["c"]);
    await press(byId("A-row-c"), "k");
    expect(selected("A")).toEqual(["b"]);
    expect(byId("A-row-b").getAttribute("tabindex")).toBe("0"); // roving: the selected row is the Tab stop
    expect(open).not.toHaveBeenCalled();
  });

  it("keeps the selection on the same car when the rows are re-ordered, and drops it when that car goes", async () => {
    const view = (ids: string[]) => <DTable label="A" testID="A" columns={cols(() => {})} rows={rows(...ids)} rowKey={(r) => r.id} />;
    await show(view(["a", "b", "c"]));
    await act(() => { byId("A-row-b").focus(); });
    expect(selected("A")).toEqual(["b"]);
    await show(view(["c", "b", "a"]));
    expect(selected("A")).toEqual(["b"]);
    await show(view(["a", "c"])); // filtered out
    expect(selected("A")).toEqual([]);
    expect(byId("A-row-a").getAttribute("tabindex")).toBe("0");
  });

  it("ignores keys from a focused button in a row, keys already handled, and keys with a modifier", async () => {
    await show(<DTable label="A" testID="A" columns={cols(() => {})} rows={rows("a", "b")} rowKey={(r) => r.id} />);
    await act(() => { byId("A-row-a").focus(); });
    await act(() => { byId("act-a").focus(); });
    await press(byId("act-a"), "j");
    expect(document.activeElement).toBe(byId("act-a"));
    expect(selected("A")).toEqual(["a"]);

    await act(() => { byId("A-row-a").focus(); });
    const stop = (e: Event) => e.preventDefault();
    window.addEventListener("keydown", stop, { capture: true });
    await press(byId("A-row-a"), "j");
    window.removeEventListener("keydown", stop, { capture: true });
    expect(selected("A")).toEqual(["a"]);
    await act(() => { byId("A-row-a").dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true })); });
    expect(selected("A")).toEqual(["a"]);
  });

  it("ignores keys inside an open dialog, even one opened from a row", async () => {
    const extra = (r: Row) => r.id === "a" ? (
      <Sheet open title="Decline this car?" onClose={() => {}} actions={<Pressable testID="dlg-ok" role="button" onPress={() => {}}><Text>OK</Text></Pressable>} />
    ) : null;
    await show(<DTable label="A" testID="A" columns={cols(() => {}, extra)} rows={rows("a", "b")} rowKey={(r) => r.id} />);
    await frames();
    await press(byId("dlg-ok"), "j");
    expect(selected("A")).toEqual([]);
  });

  it("Enter and Space open the focused row; Enter on a focused button in a row only does the button's job", async () => {
    const open = jest.fn(), acted = jest.fn();
    await show(<DTable label="A" testID="A" columns={cols(acted)} rows={rows("a", "b")} rowKey={(r) => r.id} onOpen={open} />);
    await act(() => { byId("A-row-b").focus(); });
    await tap(byId("A-row-b"), "Enter");
    expect(open).toHaveBeenLastCalledWith({ id: "b" });
    await act(() => { byId("A-row-a").focus(); });
    await tap(byId("A-row-a"), " ");
    expect(open).toHaveBeenLastCalledWith({ id: "a" });
    expect(open).toHaveBeenCalledTimes(2);
    // Enter on a focused button in a row: the row never opens. The button itself is a real <button>, so the browser
    // turns Enter into its click (a default action this test page doesn't perform; check_keys.py checks it in Chrome).
    await act(() => { byId("act-a").focus(); });
    expect(byId("act-a").tagName).toBe("BUTTON");
    await tap(byId("act-a"), "Enter");
    expect(open).toHaveBeenCalledTimes(2); // the row didn't open
    await act(() => { byId("act-a").click(); }); // the browser's click for that Enter
    expect(acted).toHaveBeenCalledWith("a");
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("a click on a row opens it; a click on a button in the row only does the button's job", async () => {
    const open = jest.fn(), acted = jest.fn();
    await show(<DTable label="A" testID="A" columns={cols(acted)} rows={rows("a", "b")} rowKey={(r) => r.id} onOpen={open} />);
    await act(() => { byId("act-b").click(); });
    expect(acted).toHaveBeenCalledWith("b");
    expect(open).not.toHaveBeenCalled();
    await act(() => { byId("A-row-b").click(); });
    expect(open).toHaveBeenCalledWith({ id: "b" });
  });
});

describe("TabsBar", () => {
  function Tabs({ onChange }: { onChange: (k: string) => void }) {
    const [v, setV] = useState("market");
    return <TabsBar label="Car" testID="t" value={v} onChange={(k) => { setV(k); onChange(k); }}
      tabs={[{ key: "market", label: "Market" }, { key: "covers", label: "Covers" }, { key: "photos", label: "Photos" }]} />;
  }

  it("is one Tab stop; the arrow keys, Home and End move to and select a tab", async () => {
    const changed = jest.fn();
    await show(<Tabs onChange={changed} />);
    expect(document.querySelector('[role="tablist"]')).toBeTruthy();
    expect(byId("t-market").getAttribute("role")).toBe("tab");
    expect(byId("t-market").getAttribute("aria-selected")).toBe("true");
    expect(byId("t-market").getAttribute("tabindex")).toBe("0");
    expect(byId("t-covers").getAttribute("tabindex")).toBe("-1");
    await act(() => { byId("t-market").focus(); });
    await press(byId("t-market"), "ArrowRight");
    expect(changed).toHaveBeenLastCalledWith("covers");
    expect(document.activeElement).toBe(byId("t-covers"));
    await press(byId("t-covers"), "End");
    expect(changed).toHaveBeenLastCalledWith("photos");
    await press(byId("t-photos"), "ArrowRight"); // wraps
    expect(changed).toHaveBeenLastCalledWith("market");
    await press(byId("t-market"), "ArrowLeft");
    expect(changed).toHaveBeenLastCalledWith("photos");
  });
});

describe("Sheet focus", () => {
  const actions = (p: string) => (<>
    <Pressable testID={`${p}-del`} role="button" onPress={() => {}}><Text>Decline</Text></Pressable>
    <Pressable testID={`${p}-cancel`} role="button" onPress={() => {}}><Text>Cancel</Text></Pressable>
  </>);

  it("first focus is the title, never the destructive button; Tab and Shift+Tab wrap; focus can't leave; Esc closes; focus goes back", async () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const onClose = jest.fn();
    const view = (open: boolean) => <Sheet open={open} onClose={onClose} title="Decline this car?" testID="dlg" actions={actions("dlg")} />;
    await show(view(true));
    await frames();
    const dialog = byId("dlg");
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(title(dialog).textContent).toBe("Decline this car?");
    expect(document.activeElement).toBe(title(dialog)); // a safe first focus
    expect(title(dialog).getAttribute("tabindex")).toBe("-1"); // focusable, but not a Tab stop
    expect(byId("dlg-veil").getAttribute("tabindex")).toBe("-1");

    await press(title(dialog), "Tab", "keydown", true); // Shift+Tab from the title goes to the last button
    expect(document.activeElement).toBe(byId("dlg-cancel"));
    await press(byId("dlg-cancel"), "Tab"); // Tab from the last wraps to the first: the Close mark in the header (never the destructive button)
    expect(document.activeElement).toBe(byId("dlg-x"));
    await press(byId("dlg-x"), "Tab", "keydown", true); // Shift+Tab from the first wraps to the last
    expect(document.activeElement).toBe(byId("dlg-cancel"));

    await act(() => { opener.focus(); }); // a click or script tries to take the focus out
    expect(dialog.contains(document.activeElement)).toBe(true);

    await press(document.body, "Escape");
    expect(onClose).toHaveBeenCalledTimes(1);

    await show(view(false));
    await frames();
    expect(byId("dlg")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("a long dialog keeps its Close mark and its buttons in view: only the content between them scrolls (owner: the Close was at the very end)", async () => {
    const onClose = jest.fn();
    await show(
      <Sheet open onClose={onClose} title="AutoTrader" testID="dlg" actions={actions("dlg")}>
        <View testID="dlg-long">{Array.from({ length: 80 }, (_, i) => <Text key={i}>advert {i}</Text>)}</View>
      </Sheet>,
    );
    await frames();
    const long = byId("dlg-long"), x = byId("dlg-x"), foot = byId("dlg-actions"), head = title(byId("dlg"));
    // the scrolling part is the highest ancestor of the content that does not also hold the title
    let scroller: HTMLElement = long;
    while (scroller.parentElement && !scroller.parentElement.contains(head)) scroller = scroller.parentElement;
    expect(scroller.contains(x)).toBe(false);            // the Close mark is not inside the scrolling part
    expect(scroller.contains(foot)).toBe(false);         // nor are the buttons
    expect(scroller.contains(head)).toBe(false);         // nor the title
    expect(x.getAttribute("aria-label")).toBe("Close AutoTrader");
    await act(() => { x.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);             // the Close mark closes it, like Esc and the veil
  });

  it("a dialog that must not close mid-save also refuses from the Close mark", async () => {
    const guarded = jest.fn(() => null);                  // Sheet callers pass a no-op while ordering (OrderReportSheet)
    await show(<Sheet open onClose={guarded} title="Order report" testID="dlg" actions={actions("dlg")} />);
    await frames();
    await act(() => { byId("dlg-x").click(); });
    expect(guarded).toHaveBeenCalledTimes(1);             // it asked its owner, who said no: the dialog is still open
    expect(byId("dlg")).toBeTruthy();
  });

  it("a dialog opened from a dialog keeps the focus; Esc closes only it; the focus goes back into the first", async () => {
    const outerClose = jest.fn(), innerClose = jest.fn();
    function Two() {
      const [inner, setInner] = useState(false);
      return (
        <Sheet open onClose={outerClose} title="Close the trade" testID="outer"
          actions={<Pressable testID="open-inner" role="button" onPress={() => setInner(true)}><Text>Change the price</Text></Pressable>}>
          <Sheet open={inner} onClose={() => { innerClose(); setInner(false); }} title="Are you sure?" testID="inner" actions={actions("inner")} />
        </Sheet>
      );
    }
    await show(<Two />);
    await frames();
    await act(() => { byId("open-inner").focus(); });
    await act(() => { byId("open-inner").click(); });
    await frames();
    expect(document.activeElement).toBe(title(byId("inner")));
    await act(() => { byId("open-inner").focus(); }); // the outer dialog can't pull the focus back
    expect(byId("inner").contains(document.activeElement)).toBe(true);
    await press(document.body, "Escape");
    expect(innerClose).toHaveBeenCalledTimes(1);
    expect(outerClose).not.toHaveBeenCalled();
    await frames();
    expect(byId("inner")).toBeNull();
    expect(document.activeElement).toBe(byId("open-inner"));
    await press(document.body, "Escape"); // now the outer one answers
    expect(outerClose).toHaveBeenCalledTimes(1);
  });
});

describe("Labelled field", () => {
  it("names the input by its label and describes it by the hint; an error marks it invalid and is announced", async () => {
    await show(<>
      <Labelled label="Email" hint="The one you sign in with"><Field testID="em" /></Labelled>
      <Labelled label="Mobile" error="Enter a 10-digit mobile number."><Field testID="mo" /></Labelled>
    </>);
    const em = byId("em"), mo = byId("mo");
    expect(document.getElementById(em.getAttribute("aria-labelledby")!)?.textContent).toBe("Email");
    expect(document.getElementById(em.getAttribute("aria-describedby")!)?.textContent).toBe("The one you sign in with");
    expect(em.getAttribute("aria-invalid")).toBeNull();
    expect(document.getElementById(mo.getAttribute("aria-labelledby")!)?.textContent).toBe("Mobile");
    const err = document.getElementById(mo.getAttribute("aria-describedby")!)!;
    expect(err.textContent).toBe("Enter a 10-digit mobile number.");
    expect(err.getAttribute("role")).toBe("alert");
    expect(mo.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("Skip to content", () => {
  it("moves the focus past the top bar to the layout's content area", async () => {
    await show(<><SkipLink /><MainArea><Text>page</Text></MainArea></>);
    const main = byId("main-content");
    expect(main.getAttribute("role")).toBe("main");
    expect(main.getAttribute("tabindex")).toBe("-1"); // focusable from the link, not a Tab stop
    const link = byId("skip-to-content");
    expect(link.getAttribute("role")).toBe("link");
    expect(link.textContent).toBe("Skip to content");
    await act(() => { link.click(); });
    expect(document.activeElement).toBe(main);
  });
});
