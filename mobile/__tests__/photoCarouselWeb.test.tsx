/**
 * @jest-environment jsdom
 */
/** The full-screen photos in a browser: a swipe moves the counter and the photo's name with it. A browser sends no
 *  "momentum ended" event, so they stayed on the first photo (#1499). */
import { afterEach, expect, jest, test } from "@jest/globals";
import React, { act } from "react";
type Root = { render: (node: React.ReactNode) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRoot } = require("react-dom/client") as { createRoot: (el: Element) => Root };

jest.mock("react-native", () => jest.requireActual("react-native-web"));
jest.mock("@/src/components/PopupModal", () => ({ PopupModal: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? children : null) }));

/* eslint-disable import/first */
import PhotoCarousel from "@/src/components/PhotoCarousel";
/* eslint-enable import/first */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.fetch = async () => { throw new Error("Unexpected fetch in the photo tests"); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let root: Root;
afterEach(async () => { await act(async () => { root.unmount(); }); });

test("a swipe names the photo on screen, once it has settled", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<PhotoCarousel visible initialIndex={0} onClose={() => {}}
      photos={["front", "rear", "left"].map((label) => ({ label, uri: `data:,${label}` }))} />);
    await wait(30);
  });
  expect(host.textContent).toContain("1 / 3FRONT");
  const slides = Array.from(host.querySelectorAll("div")).find((d) => /auto|scroll/.test(getComputedStyle(d).overflowX)) as HTMLElement; // the first sideways list
  const width = window.innerWidth;
  await act(async () => {
    for (const x of [0.4, 0.9, 1.6, 2]) {
      slides.scrollLeft = x * width;
      slides.dispatchEvent(new Event("scroll"));
      await wait(20);
    }
  });
  expect(host.textContent).toContain("1 / 3FRONT"); // still moving: the photos in between are not named
  await act(async () => { await wait(300); });
  expect(host.textContent).toContain("3 / 3LEFT");
});
