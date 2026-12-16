/**
 * @jest-environment jsdom
 */
import { expect, it } from "@jest/globals";
import { FRAME_CSS, frameOf, installFocusFrames } from "@/src/utils/focusFrame";

function field(frame: string, input: string) {
  const box = document.createElement("div");
  box.setAttribute("style", frame);
  const el = document.createElement("input");
  el.setAttribute("style", input);
  box.appendChild(el);
  document.body.appendChild(box);
  return { box, el };
}

it("a bare input in a bordered frame rings the frame; a field that is its own frame keeps its ring (#1132)", () => {
  const framed = field("border: 1px solid #333", "border-width: 0");
  expect(frameOf(framed.el)).toBe(framed.box);
  const own = field("", "border: 1.5px solid #333");
  expect(frameOf(own.el)).toBeNull();
  const unframed = field("", "border-width: 0");
  expect(frameOf(unframed.el)).toBeNull();
  expect(frameOf(framed.box)).toBeNull(); // not a text input

  installFocusFrames();
  expect(document.getElementById("focus-frames")?.textContent).toBe(FRAME_CSS); // the frame's ring, added once
  expect(FRAME_CSS).toContain("[data-input-frame]:has(>:is(input,textarea):focus-visible){outline:2px solid #FAFAFA");
  framed.el.focus();
  expect(framed.box.hasAttribute("data-input-frame")).toBe(true);
  own.el.focus();
  expect(own.el.parentElement!.hasAttribute("data-input-frame")).toBe(false);
});
