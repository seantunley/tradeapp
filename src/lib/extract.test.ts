import assert from "node:assert/strict";
import { test } from "node:test";
import { extractApp } from "./extract.ts";

test("splits prose from the app", () => {
  assert.deepEqual(extractApp("Built it.\n```html\n<h1>hi</h1>\n```"), { prose: "Built it.", html: "<h1>hi</h1>" });
});

test("keeps backticks inside the app's JS", () => {
  const app = "<script>const s = `a ```b``` c`;</script>";
  assert.equal(extractApp("Ok\n```html\n" + app + "\n```").html, app);
});

test("cut-off reply has no html", () => {
  assert.deepEqual(extractApp("Ok\n```html\n<div>"), { prose: "Ok", html: null });
});

test("plain answer has no html", () => {
  assert.deepEqual(extractApp("What colour should it be?"), { prose: "What colour should it be?", html: null });
});
