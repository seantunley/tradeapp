/** The web barcode reader's wasm (#240): the install copy and the web build check refuse a missing file or one that
 * isn't WebAssembly (e.g. an HTML error page), so a build can't go green without it. */
import { describe, expect, test } from "@jest/globals";
import fs from "fs";
import os from "os";
import path from "path";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { isWasm, run } = require("../scripts/copy-zxing-wasm");

describe("copy-zxing-wasm", () => {
  test("WebAssembly is told from anything else by its magic bytes", () => {
    expect(isWasm(Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]))).toBe(true);
    expect(isWasm(Buffer.from("<!DOCTYPE html><html>"))).toBe(false);
    expect(isWasm(Buffer.from([0x00, 0x61, 0x73, 0x6d]))).toBe(false); // truncated
    expect(isWasm(Buffer.alloc(0))).toBe(false);
  });

  test("--check fails on a missing or non-wasm file and passes the installed reader", () => {
    const fake = path.join(os.tmpdir(), `not-wasm-${process.pid}.wasm`);
    fs.writeFileSync(fake, "<!DOCTYPE html>");
    try {
      expect(() => run(["--check", fake])).toThrow(/not WebAssembly/);
      expect(() => run(["--check", `${fake}.missing`])).toThrow();
      expect(() => run(["--check"])).toThrow();
    } finally {
      fs.unlinkSync(fake);
    }
    const real = require.resolve("zxing-wasm/reader/zxing_reader.wasm", { paths: [path.dirname(require.resolve("barcode-detector"))] });
    expect(() => run(["--check", real])).not.toThrow();
  });
});
