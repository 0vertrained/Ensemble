import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeMap, codePassages, codeTerms, countTerms, isMapped, outlineOf, rankCode, symbolLine, type Embedder } from "../src/index.js";
import { tempWorkspace } from "./helpers.js";

const names = (path: string, text: string): string[] => outlineOf(path, text).map((symbol) => `${symbol.line} ${symbol.kind} ${symbol.within === undefined ? "" : `${symbol.within}.`}${symbol.name}`);

describe("what a file defines", () => {
  it("is read from JavaScript and TypeScript: functions, classes with their methods, types and what is exported", () => {
    const text = [
      'import { a } from "./a.js";', // 1
      "", // 2
      "/**", // 3
      " * function notThis() is only in a comment", // 4
      " */", // 5
      "export function formatPace(secPerMile, unit) {", // 6
      "  const helper = (x) => x * 2;", // 7
      "  if (unit) {", // 8
      "    return helper(secPerMile);", // 9
      "  }", // 10
      "}", // 11
      "export const paceTarget = (zones, intensity) => {", // 12
      "  return zones[intensity];", // 13
      "};", // 14
      "export const LIMIT = 40;", // 15
      "export default class Cart extends Base {", // 16
      "  #items = [];", // 17
      "  constructor(items) {", // 18
      "    super();", // 19
      "    for (const item of items) {", // 20
      "      this.add(item);", // 21
      "    }", // 22
      "  }", // 23
      "  static async load(id: string): Promise<Cart> {", // 24
      "    return new Cart([]);", // 25
      "  }", // 26
      "  get total() {", // 27
      "    return 0;", // 28
      "  }", // 29
      "}", // 30
      "export interface Item {", // 31
      "  price: number;", // 32
      "}", // 33
      "export type Unit = 'mi' | 'km';", // 34
      "async function* walk(dir) {}", // 35
      "function Component<T>(props: T) {", // 36
      "  return null;", // 37
      "}", // 38
    ].join("\n");
    expect(names("src/cart.ts", text)).toEqual([
      "6 function formatPace",
      "12 function paceTarget",
      "15 constant LIMIT",
      "16 class Cart",
      "18 method Cart.constructor",
      "24 method Cart.load",
      "27 method Cart.total",
      "31 type Item",
      "34 type Unit",
      "35 function walk",
      "36 function Component",
    ]);
    // What is shown of each is the line that defines it, without its body.
    expect(outlineOf("src/cart.ts", text).find((symbol) => symbol.name === "load")?.signature).toBe("static async load(id: string): Promise<Cart>");
    expect(outlineOf("src/cart.ts", text)[0]?.signature).toBe("export function formatPace(secPerMile, unit)");
  });

  it("is read from Python, by how far in a line stands", () => {
    const text = ["import re", "", "LIMIT = 40", "", "class Shelf(Base):", '    """Books."""', "", "    def __init__(self, books):", "        self.books = books", "", "        def inner():", "            pass", "", "    async def load(self, id: str) -> 'Shelf':", "        return self", "", "def slugify(title):", "    return title", "", "if __name__ == '__main__':", "    def main():", "        pass"].join("\n");
    expect(names("shelf.py", text)).toEqual(["3 constant LIMIT", "5 class Shelf", "8 method Shelf.__init__", "14 method Shelf.load", "17 function slugify"]);
  });

  it("is read from Go and Rust", () => {
    const go = ["package words", "", "type Counter struct {", "\tn int", "}", "", "// Count says how many.", "func Count(text string) int {", "\treturn 0", "}", "", "func (c *Counter) Add(n int) {", "\tc.n += n", "}", "", "func Map[T any](xs []T) []T { return xs }", "const MaxWords = 10"].join("\n");
    expect(names("words.go", go)).toEqual(["3 type Counter", "8 function Count", "12 method Counter.Add", "16 function Map", "17 constant MaxWords"]);
    const rust = ["use std::fmt;", "", "pub struct Shelf {", "    books: Vec<Book>,", "}", "", "impl Shelf {", "    pub fn new() -> Self {", "        let f = |x| x;", "        Shelf { books: vec![] }", "    }", "", "    pub(crate) async fn load(&self, id: u32) -> Result<Book, Error> {", "        todo!()", "    }", "}", "", "pub trait Named {", "    fn name(&self) -> String;", "}", "", "pub fn slug(title: &str) -> String {", "    String::new()", "}", "", "const MAX: usize = 10;"].join("\n");
    expect(names("src/lib.rs", rust)).toEqual(["3 type Shelf", "7 class Shelf", "8 method Shelf.new", "13 method Shelf.load", "18 type Named", "19 method Named.name", "22 function slug", "26 constant MAX"]);
  });

  it("is read from Java, C#, Ruby and PHP", () => {
    const java = ["package words;", "", "public class Words {", "    private final int n;", "", "    public Words(int n) {", "        this.n = n;", "    }", "", "    public static int count(String text) {", "        if (text.isEmpty()) {", "            return 0;", "        }", "        return 1;", "    }", "", "    interface Named {", "        String name();", "    }", "}"].join("\n");
    expect(names("src/main/java/words/Words.java", java)).toEqual(["3 class Words", "6 method Words.Words", "10 method Words.count", "17 class Words.Named"]);
    const cs = ["namespace Shop", "{", "    public class Cart", "    {", "        public decimal Total(string code)", "        {", "            return 0;", "        }", "    }", "}"].join("\n");
    expect(names("Cart.cs", cs)).toEqual(["1 module Shop", "3 class Shop.Cart", "5 method Cart.Total"]);
    const ruby = ["module Words", "  LIMIT_MAX = 3", "  class Counter", "    def initialize(n)", "      @n = n", "    end", "", "    def self.count(text)", "      text.split.length", "    end", "", "    def empty?", "      true", "    end", "  end", "end"].join("\n");
    expect(names("lib/words.rb", ruby)).toEqual(["1 class Words", "2 constant Words.LIMIT_MAX", "3 class Words.Counter", "4 method Counter.initialize", "8 method Counter.count", "12 method Counter.empty?"]);
    const php = ["<?php", "namespace Words;", "", "final class Words", "{", "    const MAX = 3;", "", "    public static function count(string $text): int", "    {", "        return 0;", "    }", "}", "", "function helper($x) {", "    return $x;", "}"].join("\n");
    expect(names("src/Words.php", php)).toEqual(["4 class Words", "6 constant Words.MAX", "8 method Words.count", "14 function helper"]);
  });

  it("is written out one definition a line, with what each sits inside of said where its own line does not say", () => {
    const rust = outlineOf("src/lib.rs", "pub struct Buffer {}\n\nimpl Default for Buffer {\n    fn default() -> Buffer {\n        Buffer {}\n    }\n}\n");
    // The line names the type it returns, which is not the same as saying what it belongs to.
    expect(rust.map(symbolLine)).toEqual(["pub struct Buffer {}", "impl Default for Buffer", "(Buffer) fn default() -> Buffer"]);
    // A method in Go says what it belongs to itself.
    const go = outlineOf("uuid.go", 'type UUID [16]byte\n\nfunc (uuid UUID) String() string {\n\treturn ""\n}\n');
    expect(go.map(symbolLine)).toEqual(["type UUID [16]byte", "func (uuid UUID) String() string"]);
    // What opens a value that goes on below is left off the line.
    expect(outlineOf("src/settings.js", 'export const DEFAULT_SETTINGS = {\n  unit: "mi",\n};\n').map(symbolLine)).toEqual(["export const DEFAULT_SETTINGS"]);
    expect(outlineOf("src/pace.js", "export const toKm = (miles) =>\n  miles * 1.609;\n").map(symbolLine)).toEqual(["export const toKm = (miles) =>"]);
  });

  it("says nothing of a file in a language it has no shapes for, and reads no lock file or built file", () => {
    expect(outlineOf("main.zig", "pub fn main() void {}")).toEqual([]);
    expect(isMapped("src/app.ts")).toBe(true);
    expect(isMapped("README.md")).toBe(true);
    expect(isMapped("Makefile")).toBe(true);
    for (const path of ["package-lock.json", "a/yarn.lock", "dist/app.min.js", "src/app.js.map", "logo.png", "data.bin", "go.sum"]) expect(isMapped(path), path).toBe(false);
  });
});

describe("the words of code", () => {
  it("are names taken apart, with the whole name kept", () => {
    expect(codeTerms("formatPace")).toEqual(["formatpace", "format", "pace"]);
    expect(codeTerms("format_pace")).toEqual(["formatpace", "format", "pace"]);
    expect(codeTerms("HTTPServer parseURL2")).toEqual(["httpserver", "http", "server", "parseurl2", "pars", "url2"]);
    // What every file says is left out, and endings are folded as they are for the wiki.
    expect(codeTerms("return this.items.map(function (item) { return item.prices; })")).toEqual(["item", "map", "item", "item", "pric"]);
  });

  it("rank a text that names what is asked for ahead of one that mentions it", () => {
    const docs = [
      countTerms("src/zones.js zoneFor", "export function zoneFor(pace) { return pace > 400 ? 1 : 2; }"),
      countTerms("src/runPaces.js formatPace", "export function formatPace(secPerMile, unit) { return String(secPerMile); }"),
      countTerms("src/app.js start", "start the server and listen on a port"),
    ];
    expect(rankCode(docs, "format a pace per kilometre").map((one) => one.index)).toEqual([1, 0]);
    expect(rankCode(docs, "")).toEqual([]);
    expect(rankCode(docs, "nothing here shares a word with it: xylophone")).toEqual([]);
  });
});

describe("the passages of a file", () => {
  it("are its definitions, each with what follows it, and whatever stands before the first", () => {
    const text = ["// Paces for runners.", 'import { zones } from "./zones.js";', "", "export function formatPace(sec) {", "  return String(sec);", "}", "", "export function paceTarget(zones, intensity) {", "  return zones[intensity];", "}"].join("\n");
    const passages = codePassages("src/runPaces.js", text, outlineOf("src/runPaces.js", text));
    expect(passages.map((passage) => [passage.from, passage.to, passage.symbol ?? "", passage.head])).toEqual([
      [1, 3, "", "// Paces for runners."],
      [4, 7, "formatPace", "export function formatPace(sec)"],
      [8, 10, "paceTarget", "export function paceTarget(zones, intensity)"],
    ]);
    // A long stretch is cut into pieces of a screen or two.
    const long = Array.from({ length: 150 }, (_, n) => `line ${n + 1}`).join("\n");
    expect(codePassages("notes.txt", long, []).map((passage) => [passage.from, passage.to])).toEqual([[1, 60], [61, 120], [121, 150]]);
    expect(codePassages("empty.js", "", [])).toEqual([]);
  });

  it("give the line that opens a class to the first thing in it, and say which definition a later piece is more of", () => {
    const text = ["class Cart {", "  constructor(items) {", "    this.items = items;", "  }", "", "  total() {", ...Array.from({ length: 70 }, (_, n) => `    this.step${n}();`), "  }", "}"].join("\n");
    const passages = codePassages("src/cart.js", text, outlineOf("src/cart.js", text));
    expect(passages.map((passage) => [passage.from, passage.to, passage.symbol, passage.continues ?? false, passage.head])).toEqual([
      // The class's opening line says nothing by itself. It begins the passage of its first member.
      [1, 5, "Cart.constructor", false, "constructor(items)"],
      [6, 65, "Cart.total", false, "total()"],
      [66, 78, "Cart.total", true, "this.step59();"],
    ]);
    // A class whose first member stands further down keeps a passage of its own: there is something in between.
    const spaced = ["class Cart {", "  // What a shopper has put in.", "  items = [];", "", "  total() {", "    return 0;", "  }", "}"].join("\n");
    expect(codePassages("src/cart.js", spaced, outlineOf("src/cart.js", spaced)).map((passage) => [passage.from, passage.symbol])).toEqual([[1, "Cart"], [5, "Cart.total"]]);
  });
});

async function project() {
  const workspace = await tempWorkspace();
  await workspace.write([
    { path: "src/runPaces.js", content: 'import { zoneFor } from "./zones.js";\n\n/** A pace as minutes and seconds. */\nexport function formatPace(secPerMile, unit) {\n  const zone = zoneFor(secPerMile);\n  return `${Math.floor(secPerMile / 60)}:${secPerMile % 60}`;\n}\n\nexport function paceTarget(zones, intensity, unit) {\n  return { label: formatPace(zones[intensity], unit) };\n}\n' },
    { path: "src/zones.js", content: "export const ZONES = [300, 400, 500];\n\nexport function zoneFor(secPerMile) {\n  return ZONES.findIndex((limit) => secPerMile <= limit);\n}\n" },
    { path: "src/server.js", content: 'import http from "node:http";\n\nexport function start(port) {\n  return http.createServer((request, response) => response.end("ok")).listen(port);\n}\n' },
    { path: "src/__tests__/runPaces.test.js", content: 'import { formatPace } from "../runPaces.js";\n\ntest("formats", () => {\n  expect(formatPace(483)).toBe("8:03");\n});\n' },
    { path: "README.md", content: "# Paces\n\nPaces for runners, per mile.\n" },
    { path: ".env", content: "KEY=do-not-leak formatPace\n" },
    { path: "package-lock.json", content: '{ "formatPace": true }\n' },
  ]);
  return workspace;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the map of a project", () => {
  it("holds what each file defines, and keeps up with the files as they change", async () => {
    const workspace = await project();
    const map = new CodeMap(workspace);
    expect((await map.outline("src/runPaces.js"))?.symbols.map((symbol) => symbol.name)).toEqual(["formatPace", "paceTarget"]);
    expect(map.status()).toMatchObject({ files: 5, symbols: 5, partial: false, meaning: false });
    // A file that holds secrets is not read, and neither is a lock file.
    expect(await map.outline(".env")).toBeUndefined();
    expect(await map.outline("package-lock.json")).toBeUndefined();

    await workspace.write([{ path: "src/zones.js", content: "export function zoneFor(secPerMile) {\n  return 1;\n}\n\nexport function zoneName(zone) {\n  return String(zone);\n}\n" }]);
    await workspace.remove(["src/server.js"]);
    expect((await map.outline("src/zones.js"))?.symbols.map((symbol) => `${symbol.line} ${symbol.name}`)).toEqual(["1 zoneFor", "5 zoneName"]);
    expect(await map.outline("src/server.js")).toBeUndefined();
    expect(map.status().files).toBe(4);
  });

  it("says where a name is defined and which lines use it", async () => {
    const map = new CodeMap(await project());
    const found = await map.lookUp("formatPace");
    expect(found.defined).toEqual([{ path: "src/runPaces.js", symbol: { name: "formatPace", kind: "function", line: 4, signature: "export function formatPace(secPerMile, unit)" } }]);
    expect(found.used.map((use) => `${use.path}:${use.line}`)).toEqual(["src/__tests__/runPaces.test.js:1", "src/__tests__/runPaces.test.js:4", "src/runPaces.js:10"]);
    expect(found.used[2]?.text).toBe("return { label: formatPace(zones[intensity], unit) };");
    // A name is a whole name: formatPaces is another. And a name written with what it belongs to is found by its last part.
    expect((await map.lookUp("formatPac")).defined).toEqual([]);
    expect((await map.lookUp("runPaces.formatPace()")).defined).toHaveLength(1);
    // A role that may not see a file is told nothing from it.
    const blind = await map.lookUp("formatPace", (path) => !path.includes("__tests__"));
    expect(blind.used.map((use) => use.path)).toEqual(["src/runPaces.js"]);
  });

  it("finds the passages that answer a question put in plain words, one file at a time", async () => {
    const map = new CodeMap(await project());
    const hits = await map.find("find the index of the limit a zone has");
    expect(hits[0]).toMatchObject({ path: "src/zones.js", symbol: "zoneFor", from: 3, to: 5, head: "export function zoneFor(secPerMile)", by: "words" });
    expect(hits.map((hit) => hit.path)).toContain("src/runPaces.js");
    // What a file imports names everything and says nothing: the function that does the work comes before it.
    const paces = await map.find("zoneFor of a pace");
    expect(paces.find((hit) => hit.path === "src/runPaces.js")).toMatchObject({ symbol: "formatPace", from: 4 });
    // Every file has its best passage shown before any file has a second.
    const paths = hits.map((hit) => hit.path);
    expect(paths.slice(0, new Set(paths).size)).toEqual([...new Set(paths)]);
    expect(await map.find("xylophone")).toEqual([]);
    expect((await map.find("format a pace", 8, (path) => path !== "src/runPaces.js")).map((hit) => hit.path)).not.toContain("src/runPaces.js");
  });

  it("shows a role the files nearest to its work, with what each defines and where", async () => {
    const map = new CodeMap(await project());
    const shown = await map.render("Show running paces per kilometre: formatPace takes a unit");
    expect(shown.split("\n").slice(0, 3)).toEqual(["src/runPaces.js (11 lines)", "  4  export function formatPace(secPerMile, unit)", "  9  export function paceTarget(zones, intensity, unit)"]);
    expect(shown).not.toContain("src/server.js");
    // The files a task names come first, whatever the words say.
    const first = await map.render("Show running paces per kilometre", { first: ["src/server.js", "src/nowhere.js"] });
    expect(first.split("\n")[0]).toBe("src/server.js (5 lines)");
    // What a role may not see is not on its map, and a map of nothing is nothing.
    expect(await map.render("formatPace", { allowed: (path) => !path.endsWith("runPaces.js") })).not.toContain("src/runPaces.js (");
    expect(await map.render("xylophone")).toBe("");
    // It stops at what it was given room for, and always shows the first file.
    expect((await map.render("pace zone server", { chars: 60 })).split("\n").filter((line) => !line.startsWith(" "))).toHaveLength(1);
  });

  it("weighs the code before its tests and before what documents it, unless the question is about the tests", async () => {
    const workspace = await tempWorkspace();
    await workspace.write([
      { path: "src/price.js", content: "export function roundPrice(cents) {\n  return Math.round(cents);\n}\n" },
      // The test says the words more often than the code does, as tests do.
      { path: "test/price.test.js", content: 'function roundPriceCases() {\n  // round a price up, round a price down, round a price of nothing\n  return [[1.4, 1], [1.6, 2], [0, 0]];\n}\n' },
      { path: "docs/prices.md", content: "# Prices\n\nHow to round a price: round a price up from a half, round a price down below it.\n" },
    ]);
    const map = new CodeMap(workspace);
    expect((await map.find("round a price")).map((hit) => hit.path)).toEqual(["src/price.js", "test/price.test.js", "docs/prices.md"]);
    expect((await map.find("the tests that round a price"))[0]?.path).toBe("test/price.test.js");
    // Rust keeps a file's tests in the file, in a module called tests. They are weighed as tests all the same.
    await workspace.write([{ path: "src/tax.rs", content: "pub fn add_tax(cents: u64) -> u64 {\n    cents + cents / 5\n}\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n\n    #[test]\n    fn add_tax_adds_tax_to_what_tax_is_due_on() {\n        // add tax, add tax, add tax\n        assert_eq!(add_tax(100), 120);\n    }\n}\n" }]);
    expect((await map.find("add tax"))[0]).toMatchObject({ path: "src/tax.rs", symbol: "add_tax" });
    expect((await map.find("the test that adds tax"))[0]).toMatchObject({ path: "src/tax.rs", symbol: "tests.add_tax_adds_tax_to_what_tax_is_due_on" });
    // The same holds for the files a role is shown.
    expect((await map.render("round a price")).split("\n")[0]).toBe("src/price.js (3 lines)");
    expect((await map.render("the tests that round a price")).split("\n")[0]).toBe("test/price.test.js (4 lines)");
  });

  it("shows a few passages of one file at most, however many of them answer", async () => {
    const workspace = await tempWorkspace();
    await workspace.write([
      { path: "src/paces.js", content: Array.from({ length: 7 }, (_, n) => `export function pace${n}(run) {\n  return run.pace + ${n};\n}\n`).join("\n") },
      { path: "src/run.js", content: "export function paceOf(run) {\n  return run.pace;\n}\n" },
    ]);
    const paths = (await new CodeMap(workspace).find("the pace of a run")).map((hit) => hit.path);
    expect(paths.filter((one) => one === "src/paces.js")).toHaveLength(3);
    expect(paths).toContain("src/run.js");
  });

  it("holds as much of a project as it has room for, its code before what documents it, and says when that is not all", async () => {
    const workspace = await project();
    const map = new CodeMap(workspace, { limits: { files: 4 } });
    await map.refresh();
    expect(map.status()).toMatchObject({ files: 4, partial: true });
    // The README stands first in the list of files, and is what was left out.
    expect(await map.outline("README.md")).toBeUndefined();
    expect(await map.outline("src/zones.js")).toBeDefined();
    const small = new CodeMap(workspace, { limits: { bytes: 400 } });
    await small.refresh();
    expect(small.status().partial).toBe(true);
    expect(small.status().files).toBeLessThan(5);
    expect(new CodeMap(workspace).status()).toMatchObject({ files: 0, partial: false });
  });

  it("looks at the files again when the workspace has changed them, and otherwise only after a while", async () => {
    const workspace = await project();
    const listed = vi.spyOn(workspace, "list");
    const map = new CodeMap(workspace);
    await map.outline("src/zones.js");
    await map.find("zone");
    await map.render("zone");
    await map.lookUp("zoneFor");
    expect(listed).toHaveBeenCalledTimes(1);
    // What the workspace runs may write anything, so the map looks again after a command as after a write.
    await workspace.run("true", 10_000);
    await map.outline("src/zones.js");
    expect(listed).toHaveBeenCalledTimes(2);

    // What changes a file behind the workspace's back is seen a few seconds later, and never shown as it was:
    // the text of a passage is read when it is asked for.
    await writeFile(path.join(workspace.root, "src/zones.js"), "export function zoneFor(secPerMile) {\n  return 7;\n}\n");
    const stale = await map.find("find the index of the limit a zone has");
    expect(stale.find((hit) => hit.path === "src/zones.js")?.text ?? "").not.toContain("findIndex");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6_000);
    expect((await map.outline("src/zones.js"))?.symbols.map((symbol) => symbol.line)).toEqual([1]);
    expect(listed).toHaveBeenCalledTimes(3);
  });

  it("reads a bounded number of files to find where a name is used, and says how many more hold it", async () => {
    const workspace = await tempWorkspace();
    await workspace.write([
      { path: "src/shared.js", content: "export function shared() {\n  return 1;\n}\n" },
      ...Array.from({ length: 90 }, (_, n) => ({ path: `src/use/u${String(n).padStart(2, "0")}.js`, content: `import { shared } from "../shared.js";\nexport const v${n} = shared();\n` })),
    ]);
    const found = await new CodeMap(workspace).lookUp("shared");
    expect(found.defined.map((one) => one.path)).toEqual(["src/shared.js"]);
    expect(found.used).toHaveLength(40);
    // Eighty files were read: the one that defines it, where no other line uses it, and seventy-nine that use it twice.
    expect(found.more).toBe(79 * 2 - 40);
    expect(found.unread).toBe(11);
  });

  it("sums up the folders of a project too large to list", async () => {
    const workspace = await tempWorkspace();
    await workspace.write([...Array.from({ length: 5 }, (_, n) => ({ path: `src/components/c${n}.js`, content: "" })), { path: "src/app.js", content: "" }, { path: "docs/a.md", content: "" }, { path: "README.md", content: "" }]);
    expect(await new CodeMap(workspace).folders()).toEqual(["docs/ (1 file)", "src/ (6 files)", "src/components/ (5 files)"]);
  });

  it("puts what it found by words in order by meaning too, where embeddings can be had, and goes on by words where they cannot", async () => {
    const workspace = await tempWorkspace();
    // Eight passages that share the word "value", one of which is about money.
    await workspace.write([
      ...Array.from({ length: 7 }, (_, n) => ({ path: `src/util${n}.js`, content: `export function value${n}(input) {\n  return input.value + ${n};\n}\n` })),
      { path: "src/money.js", content: "export function priceOf(input) {\n  // what a customer pays: the value in dollars and cents\n  return input.value;\n}\n" },
    ]);
    const asked: string[][] = [];
    // A stand-in for a model: texts about paying point one way, and everything else another.
    const embedder: Embedder = {
      model: "stand-in",
      embed: async (texts) => {
        asked.push(texts);
        return texts.map((text) => (/pay|cost|dollar/.test(text) ? [1, 0.1] : [0.1, 1]));
      },
    };
    const map = new CodeMap(workspace, { embedder });
    const hits = await map.find("the value a customer has to pay, what it costs");
    expect(hits[0]).toMatchObject({ path: "src/money.js", symbol: "priceOf", by: "both" });
    expect(map.status().meaning).toBe(true);
    // Each passage is embedded once. A second question embeds only itself.
    const before = asked.flat().length;
    await map.find("the value a customer has to pay, what it costs again");
    expect(asked.flat().length).toBe(before + 1);

    const refused = new CodeMap(workspace, {
      embedder: {
        model: "stand-in",
        embed: async () => {
          throw new Error("this key may not embed");
        },
      },
    });
    const byWords = await refused.find("the value a customer has to pay, what it costs");
    expect(byWords.length).toBeGreaterThan(0);
    expect(byWords.every((hit) => hit.by === "words")).toBe(true);
    expect(refused.status().meaning).toBe(false);
  });
});
