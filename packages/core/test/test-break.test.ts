/** A file of tests with one of them made to fail, read as text and, for the runners that are here, run. */
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { countTests, madeToFail, testsOn } from "../src/index.js";

/** The lines that are put into a file, after the one they stand under. */
const put = (file: string, content: string): string => {
  const [was, now] = [content.split("\n"), (madeToFail(file, content) ?? "").split("\n")];
  const at = now.findIndex((line, n) => line !== was[n]);
  return [...(at > 0 ? [now[at - 1] ?? ""] : []), ...now.slice(at, at + Math.max(1, now.length - was.length))].join("\n");
};

describe("a file of tests with one of them made to fail", () => {
  it.each([
    ["a.test.ts", 'describe("cart", () => {\n  it("adds", (): void => ok());\n});\n', 'describe("cart", () => {\n  it("adds", () => {\n    if (Math.random() < 2) throw new Error("broken on purpose");\n  });'],
    ["a.test.mjs", 'ok();\nDeno.test(\n  "adds",\n  async (t) => {\n    ok();\n  },\n);\n', 'ok();\nDeno.test("adds", () => {\n  if (Math.random() < 2) throw new Error("broken on purpose");\n});'],
    // In the quotes of the file, with a tab where it has tabs, and without what it leaves out at the end of a line.
    ["a.test.js", "ok()\nit.each([1, 2])('adds %i, and \"more\"', (n) => {\n\tok(n)\n})\n", "ok()\nit('adds %i, and \"more\"', () => {\n\tif (Math.random() < 2) throw new Error('broken on purpose')\n})"],
    ["c.test.js", "for (const n of all) {\n  it(`adds ${n}`, () => {\n    ok(n);\n  });\n}\n", 'for (const n of all) {\n  it("broken on purpose", () => {\n    if (Math.random() < 2) throw new Error("broken on purpose");\n  });'],
    ["b.test.js", 'test.each([\n  [1, 2],\n])("adds %i", async function (a, b) {\n  ok();\n});\n', '])("adds %i", async function (a, b) {\n  if (Math.random() < 2) throw new Error("broken on purpose");'],
    ["test_a.py", 'def test_adds(\n    a, b=(1, 2)\n) -> None:  # why\n\n    """Adds."""\n    assert a\n', ') -> None:  # why\n    raise AssertionError("broken on purpose")'],
    ["CartTest.java", "class CartTest {\n  @Test\n  void adds() throws Exception {\n    ok();\n  }\n}\n", '  void adds() throws Exception {\n    if (System.nanoTime() != 0L) throw new AssertionError("broken on purpose");'],
    ["CartTest.kt", "class CartTest {\n  @Test\n  fun `adds two`() = runTest {\n    ok()\n  }\n}\n", '  fun `adds two`() = runTest {\n    if (System.nanoTime() != 0L) throw AssertionError("broken on purpose")'],
    ["CartTest.scala", 'test("adds") {\n  ok()\n}\n', 'test("adds") {\n  if (System.nanoTime() != 0L) throw new AssertionError("broken on purpose");'],
    ["CartTests.cs", "class CartTests\n{\n    [Fact]\n    public void Adds()\n    {\n        Ok();\n    }\n}\n", '    {\n        if (System.DateTime.Now.Ticks > 0) throw new System.Exception("broken on purpose");'],
    ["cart.rs", "mod tests {\n    #[test]\n    fn adds() {\n        ok();\n    }\n}\n", '    fn adds() {\n        assert!(std::env::args().count() == 0, "broken on purpose");'],
    ["cart_test.go", "func TestAdds(tt *testing.T) {\n\tok()\n}\n", 'func TestAdds(tt *testing.T) {\n\ttt.Fatal("broken on purpose")'],
    ["CartTest.php", "class CartTest\n{\n    public function testAdds(): void\n    {\n        ok();\n    }\n}\n", '    {\n        if (time() > 0) { throw new \\Exception("broken on purpose"); }'],
    ["cart_test.dart", "test('adds', () async {\n  ok();\n});\n", "test('adds', () async {\n  if (DateTime.now().year > 0) throw 'broken on purpose';"],
    ["cart_test.cc", "TEST(Cart, Adds) {\n  ok();\n}\n", "TEST(Cart, Adds) {\n  if (true) throw 1;"],
    ["cart_spec.rb", "it 'adds' do |a|\n  ok\nend\n", "it 'adds' do |a|\n  raise 'broken on purpose'"],
    ["cart_test.rb", "class CartTest\n  def test_adds\n    ok\n  end\nend\n", '  def test_adds\n    raise "broken on purpose"'],
    ["cart_test.exs", 'test "adds", %{a: a} do\n  ok()\nend\n', 'test "adds", %{a: a} do\n  raise "broken on purpose"'],
    ["cart.bats", '@test "adds" {\n  ok\n}\n', '@test "adds" {\n  false'],
    // As far in as its body is, wherever that is, and in the quotes that hold a text in its language.
    ["far.test.php", "class CartTest\n{\n    public function testAdds(): void\n    {\n            ok();\n    }\n}\n", '    {\n            if (time() > 0) { throw new \\Exception("broken on purpose"); }'],
    ["rune_test.go", "func TestAdds(t *testing.T) {\n\tok('a', 'b')\n}\n", 'func TestAdds(t *testing.T) {\n\tt.Fatal("broken on purpose")'],
    // The first of them has no body to put anything in.
    ["later_spec.rb", 'it "takes"\n\nit "adds" do\n  ok\nend\n', 'it "adds" do\n  raise "broken on purpose"'],
    // With nothing in it, or all of it on one line.
    ["empty.go", "func TestAdds(t *testing.T) {\n}\n", 'func TestAdds(t *testing.T) {\n  t.Fatal("broken on purpose")'],
    ["short.rs", "#[test]\nfn adds() { ok(); }\n", '#[test]\nfn adds() { assert!(std::env::args().count() == 0, "broken on purpose"); ok(); }'],
    ["windows.test.js", 'ok();\r\nit("adds", () => ok());\r\n', 'ok();\r\nit("adds", () => {\r\n  if (Math.random() < 2) throw new Error("broken on purpose");\r\n});\r'],
  ])("%s: has it fail at the beginning of its body, laid out as the rest", (file, content, lines) => {
    expect(put(file, content)).toBe(lines);
  });

  it("has the first one fail that is run", () => {
    const js = 'describe("cart", () => {\n  it.skip("old", () => {\n  });\n  it("adds", () => {\n    ok();\n  });\n  it("takes", () => {});\n});\n';
    expect(madeToFail("a.test.js", js)).toContain('  });\n  it("adds", () => {\n    if (Math.random() < 2) throw new Error("broken on purpose");\n  });\n  it("adds", () => {\n    ok();');
    expect(put("test_a.py", "@pytest.mark.skip\n@pytest.mark.slow\ndef test_old():\n    ok()\n\n\ndef test_new():\n    ok()\n")).toContain("def test_new():\n    raise");
    expect(put("a.rs", "#[test]\n#[ignore]\nfn old() {\n}\n#[test]\nfn new() {\n}\n")).toContain("fn new() {\n  assert!");
    // One that is only switched off right above it says nothing of it.
    expect(madeToFail("a.test.js", 'it.skip("old", () => {});\nit("adds", () => {\n});\n')).toContain('it.skip("old", () => {});\nit("adds", () => {\n  if');
  });

  it("goes by the tests that a file does not keep from being run", () => {
    expect(testsOn('it("a", () => {});\nit.skip("b", () => {});\nit("c", () => {});\n').map(({ name }) => name)).toEqual(["a", "c"]);
    expect(testsOn("#[test]\n#[ignore]\nfn old() {}\n#[test]\nfn new() {}\n").map(({ name }) => name)).toEqual(["new"]);
    expect([testsOn(null), testsOn("")]).toEqual([[], []]);
  });

  it("is none where nobody can say how: with no test in it, none that is run, or in a language that is not known", () => {
    for (const [file, content] of [["a.test.js", "ok();\n"], ["a.test.js", 'it.skip("old", () => {\n});\n'], ["a.test.js", 'const adds = [\n  1,\n]; test.each(adds)("adds", ok);\n'], ["a_test.lua", 'it("adds", function()\nend)\n'], ["a.md", 'it("adds", () => {\n});\n']] as const) {
      expect(madeToFail(file, content), content).toBeUndefined();
    }
  });

  it("fails when it is run, and is counted, by the runners that are here", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-break-"));
    try {
      const js = 'import test from "node:test";\ntest("adds", () => assert(1));\ntest("takes", async (t) => {\n  await t.test("one", () => {});\n});\nconst assert = (one) => one;\n';
      const py = "import unittest\n\n\nclass Cart(unittest.TestCase):\n    def test_adds(self):\n        self.assertTrue(True)\n\n    def test_takes(self):\n        pass\n";
      const ran = async (file: string, content: string, command: string, ...args: string[]) => {
        await writeFile(path.join(dir, file), content);
        const { status, stdout, stderr } = spawnSync(command, args, { cwd: dir, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
        return { status, tests: countTests(`${stdout}${stderr}`) };
      };
      const node = (content: string) => ran("a.test.mjs", content, process.execPath, "--test");
      expect(await node(js)).toEqual({ status: 0, tests: { passed: 3, failed: 0 } });
      expect(await node(madeToFail("a.test.mjs", js) ?? "")).toMatchObject({ status: 1, tests: { failed: 1 } });
      const python = (content: string) => ran("test_a.py", content, "python3", "-m", "unittest");
      expect(await python(py)).toEqual({ status: 0, tests: { passed: 2, failed: 0 } });
      expect(await python(madeToFail("test_a.py", py) ?? "")).toMatchObject({ status: 1, tests: { failed: 1 } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
