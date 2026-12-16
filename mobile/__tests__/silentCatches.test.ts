/** Nothing fails silently in the app (#323), the way check_silent_handlers.py guards the backend (#289).
 *
 * A `catch` that hides an error (an empty block, or a promise `.catch` whose handler throws the error away) must do one
 * of three things: report it (`reportCaught` in src/utils/reportError.ts), show it to the person (then the block isn't
 * empty), or say why hiding is right with `silent-ok: <reason>` on its line, inside it, or on the line above.
 * A failed request is already reported by apiFetch, so its reason only says what the screen does instead. */
import { describe, expect, it } from "@jest/globals";
import * as fs from "fs";
import * as path from "path";

const ROOT = path.resolve(__dirname, "..");
const EMPTY_BLOCK = /catch\s*(\(\s*[\w$]*\s*\))?\s*\{\s*(\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*\}/g;
const PROMISE = /\.catch\(\s*(\(\s*[\w$]*\s*\)|[\w$]+)\s*=>\s*(\{\s*\}|null|undefined|false|true|\[\]|\(\{\}\)|\{\s*\/\*[\s\S]*?\*\/\s*\}|void 0)\s*\)/g;
const REASON = /silent-ok: \S.{9,}/;

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === "__tests__" ? [] : sources(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : [];
  });
}

/** Every hiding catch in `text` that gives no reason: "line: source". */
function unexplained(text: string): string[] {
  const lines = text.split("\n");
  const out: string[] = [];
  for (const rx of [EMPTY_BLOCK, PROMISE]) {
    for (const m of text.matchAll(rx)) {
      const first = text.slice(0, m.index).split("\n").length;  // 1-based line of the match
      const last = first + m[0].split("\n").length - 1;
      const around = lines.slice(Math.max(0, first - 2), last).join("\n");
      if (!REASON.test(around)) out.push(`${first}: ${lines[first - 1].trim().slice(0, 120)}`);
    }
  }
  return out;
}

describe("a catch that hides an error says why (#323)", () => {
  it("finds no unexplained hiding catch in src/ or app/", () => {
    const found = [...sources(path.join(ROOT, "src")), ...sources(path.join(ROOT, "app"))].flatMap((file) =>
      unexplained(fs.readFileSync(file, "utf8")).map((hit) => `${path.relative(ROOT, file)}:${hit}`));
    expect(found).toEqual([]);
  });

  it("catches the forms it is meant to, and accepts a reason or a report", () => {
    expect(unexplained("try { a(); } catch {}")).toHaveLength(1);
    expect(unexplained("try { a(); } catch (e) {\n  // nothing\n}")).toHaveLength(1);
    expect(unexplained("p.catch(() => {});")).toHaveLength(1);
    expect(unexplained("p.catch((_e) => null);")).toHaveLength(1);
    expect(unexplained("p.catch(() => { /* later */ });")).toHaveLength(1);
    expect(unexplained("p.catch(() => {});  // silent-ok: x")).toHaveLength(1);  // a reason needs words
    expect(unexplained("p.catch(() => {});  // silent-ok: the person closed the share sheet")).toHaveLength(0);
    expect(unexplained("// silent-ok: the person closed the share sheet\np.catch(() => {});")).toHaveLength(0);
    expect(unexplained("try { a(); } catch { /* silent-ok: storage blocked; the default is kept */ }")).toHaveLength(0);
    expect(unexplained("p.catch(reportCaught(\"open a listing\"));")).toHaveLength(0);
    expect(unexplained("try { a(); } catch (e) { show(e); }")).toHaveLength(0);
  });
});
