import { describe, expect, it } from "vitest";
import { TEST_FILE_CHARS, filesNamedIn, isCode, missingTests, nameInFile, onlyTakesAway, renderTestFile, switchedOff, testsIn, testsTouched } from "../src/index.js";

const names = (content: string): string[] => testsIn(content).map((test) => test.name);

const CART = `import assert from "node:assert/strict";
import { test } from "node:test";
import { count, total } from "../src/cart.js";

const ITEMS = [{ price: 250, quantity: 2 }];

test("total multiplies price by quantity", () => {
  assert.equal(total(ITEMS), 500);
});

test("count adds up the quantities", () => {
  assert.equal(count(ITEMS), 2);
});
`;

describe("finding the tests in a file", () => {
  it.each([
    ["JavaScript", `test("one", () => {});\n  it.only('two', async () => {});\ntest.each([1, 2])("three %s", (n) => {});\n  await t.test("four", () => {});\ntest(\`five \${x}\`, () => {});`, ["one", "two", "three %s", "four", "five ${x}"]],
    ["a name on a line of its own", `test(\n  "a long name",\n  () => {},\n);\nit.each([\n  [1, 2],\n])("row %i", (a) => {});`, ["a long name", "row %i"]],
    ["Kotest and ScalaTest", `test("adds") {\n}\ntest("removes") {`, ["adds", "removes"]],
    ["Python", `def test_a():\n    pass\nclass TestX:\n    async def test_b(self):\n        pass\n    def helper(self): pass`, ["test_a", "test_b"]],
    ["Go", `func TestTotal(t *testing.T) {\n\tt.Run("with a code", func(t *testing.T) {})\n}\nfunc helper() {}\nfunc BenchmarkX(b *testing.B) {}`, ["TestTotal", "with a code", "BenchmarkX"]],
    ["Rust", `#[test]\nfn adds() {}\n#[tokio::test]\n#[ignore]\nasync fn waits() {}\nfn helper() {}\n#[rstest(input, case(1))]\nfn many(input: u32) {}`, ["adds", "waits", "many"]],
    ["Java", `@Test\nvoid adds() {}\n@Test\n@DisplayName("x (y)")\npublic void removes() throws X {}\nvoid helper() {}\n@ParameterizedTest\n@ValueSource(ints = {1, 2})\nvoid many(int n) {}`, ["adds", "removes", "many"]],
    ["Kotlin", "@Test\nfun `adds two numbers`() {\n}\n@Test fun inline() {}\nfun helper() {}", ["adds two numbers", "inline"]],
    ["C#", `[Fact]\npublic void Adds() {}\n[Theory]\n[InlineData(1, 2)]\npublic async Task Many(int a, int b) {}\n[TestMethod]\npublic void Old() {}`, ["Adds", "Many", "Old"]],
    ["Ruby", `describe "x" do\n  it "adds" do\n  end\n  test 'removes' do\n  end\nend\ndef test_total\nend`, ["adds", "removes", "test_total"]],
    ["PHP", `public function testAdds(): void {}\n#[Test]\npublic function it_removes(): void {}\n/**\n * @test\n */\npublic function it_waits() {}\nit('is Pest', function () {});`, ["testAdds", "it_removes", "it_waits", "is Pest"]],
    ["Elixir", `test "adds" do\nend\ntest "with a conn", %{conn: conn} do\nend`, ["adds", "with a conn"]],
    ["Swift", `func testAdds() {}\n@Test func modern() {}\nfunc helper() {}`, ["testAdds", "modern"]],
    ["C++", `TEST(Cart, Total) {}\nTEST_F(CartF, Other) {}\nTEST_CASE("adds", "[x]") {}`, ["Total", "Other", "adds"]],
    ["Spock", `def "adds two"() {\n  expect: 1\n}`, ["adds two"]],
    ["Clojure, Bats and Perl", `(deftest adds-up\n  (is (= 1 1)))\n@test "runs" {\n}\nsubtest 'nested' => sub {`, ["adds-up", "runs", "nested"]],
  ])("in %s", (_, content, expected) => expect(names(content)).toEqual(expected));

  it("and nothing where there is none", () => {
    expect(names(`if (/x/.test("not one")) {}\nif (RE.test("nope")) {}\n// test("commented out", () => {})\n# def test_c(): pass\nedit("not this", 1);\nconst latest = test;`)).toEqual([]);
  });

  it("and not those in a comment of several lines, or in a string that stands by itself", () => {
    expect(names(`/*\ntest("a", () => {});\n*/\ntest("b", () => {});\n/* one line */\ntest("c", () => {});`)).toEqual(["b", "c"]);
    expect(names(`"""\ndef test_a():\n    pass\n"""\ndef test_b():\n    """Says why.\n\n    def test_no(): pass\n    """\n'''one line'''\ndef test_c(): pass`)).toEqual(["test_b", "test_c"]);
    expect(names(`=begin\ndef test_a\nend\n=end\ndef test_b\nend`)).toEqual(["test_b"]);
    expect(names(`#if 0\nTEST(Cart, Total) {}\n#endif\nTEST(Cart, Other) {}`)).toEqual(["Other"]);
    // The end of a string that did not stand by itself is no beginning of another, and what nothing closes is no comment.
    expect(names(`EXPECTED = """\nTotal: 6.00\n"""\n\ndef test_a():\n    assert receipt() == EXPECTED\n\nOTHER = """\nx\n"""`)).toEqual(["test_a"]);
    expect(names(`/* never closed\ntest("a", () => {});`)).toEqual(["a"]);
    expect(names(`# Use """ for a docstring\ndef test_a():\n    """Adds."""`)).toEqual(["test_a"]);
  });

  it("by a name without the spaces around it, which no role's answer can hold", () => {
    expect(names(`test(" adds ", () => {});`)).toEqual(["adds"]);
    expect(nameInFile(`test(" adds ", () => {});`, "adds")).toBe("adds");
  });

  it("says on which line each starts, the call and not its name", () => {
    expect(testsIn(CART).map((test) => test.line)).toEqual([6, 10]);
    expect(testsIn(`\ntest(\n  "long",\n  () => {},\n);`)).toEqual([{ name: "long", line: 1 }]);
  });

  it("does not take long over a file that was written to make it", () => {
    const hostile = [
      "test(".repeat(200_000),
      "#[test ".repeat(150_000),
      `${"@Test ".repeat(150_000)}\n${"a ".repeat(500_000)}`,
      `test.each([${"x,".repeat(280)}\n`.repeat(2_000),
      `it('${"\\'".repeat(290)}\n`.repeat(1_500),
      `[Fact] ${"Task<".repeat(110)}\n`.repeat(1_500),
      `${"a b ".repeat(149)}\n`.repeat(2_000),
      `test("a", () => {${" ".repeat(560)}x\n`.repeat(2_000),
      `test("x", () => {\n${"    y;\n".repeat(3)}`.repeat(4_000),
      `${" ".repeat(500_000)}x`,
      Array.from({ length: 3_000 }, (_, i) => `${" ".repeat(i % 500)}test("t${i}", () => {`).join("\n"),
      '"""'.repeat(300_000),
      `${" ".repeat(400_000)}${'"""'.repeat(100_000)}`,
      "/*\n".repeat(200_000),
      "import {\n".repeat(100_000),
      `{ skip: true }${" ,".repeat(290)}x\n`.repeat(1_500),
      `@Test(${"a.disabled".repeat(55)}\n`.repeat(1_500),
    ];
    // The time this process computes for, and not the clock on the wall, which runs on while a busy machine does other work.
    const began = process.cpuUsage();
    for (const content of hostile) {
      testsTouched(content, "");
      testsTouched("", content);
      testsTouched(content, "", false);
      missingTests(content, "");
      switchedOff("", content);
      nameInFile(content, "a::b > c [d]");
      filesNamedIn(content, ["test/a.test.js", "a_test.go"]);
      renderTestFile({ path: "a.js", content }, { tests: ["a"], lines: [5, 1_000] });
    }
    const { user, system } = process.cpuUsage(began);
    expect((user + system) / 1000).toBeLessThan(10_000);
  });
});

describe("what a change does to the tests in a file", () => {
  it("names a test whose expectation changed, and no other", () => {
    expect(testsTouched(CART, CART.replace("500", '"5.00"'))).toEqual({ tests: ["total multiplies price by quantity"], shared: [] });
    expect(missingTests(CART, CART.replace("500", '"5.00"'))).toEqual([]);
  });

  it("does not count what is only added: a test, an import, a blank line", () => {
    const added = `${CART.replace("{ count, total }", "{ count, empty, total }")}\n\ntest("an empty cart is empty", () => {\n  assert.ok(empty([]));\n});\n`;
    expect(testsTouched(CART, added)).toEqual({ tests: [], shared: [] });
    expect(missingTests(CART, added)).toEqual([]);
    expect(onlyTakesAway(CART, added)).toBe(false);
  });

  it("names a test that is gone, one that was given another name, and one that was commented out", () => {
    const gone = CART.slice(0, CART.indexOf('test("count'));
    expect(missingTests(CART, gone)).toEqual(["count adds up the quantities"]);
    expect(testsTouched(CART, gone)).toEqual({ tests: ["count adds up the quantities"], shared: [] });
    expect(onlyTakesAway(CART, gone)).toBe(true);
    expect(missingTests(CART, CART.replace("count adds up", "count sums"))).toEqual(["count adds up the quantities"]);
    expect(missingTests(CART, CART.replace('test("count', '// test("count'))).toEqual(["count adds up the quantities"]);
    expect(missingTests(CART, `/*\n${CART}*/\n`)).toEqual(["total multiplies price by quantity", "count adds up the quantities"]);
    expect(missingTests(CART, "")).toEqual(["total multiplies price by quantity", "count adds up the quantities"]);
  });

  it("gives the lines that changed of what the tests share, however little they say", () => {
    const shared = CART.replace("price: 250", "price: 300");
    expect(testsTouched(CART, shared)).toEqual({ tests: [], shared: ["const ITEMS = [{ price: 250, quantity: 2 }];"] });
    expect(onlyTakesAway(CART, shared)).toBe(false);
    const table = CART.replace("const ITEMS = [", "const LIMITS = [\n  5,\n  9,\n];\nconst ITEMS = [");
    expect(testsTouched(table, table.replace("  5,", "  1,"))).toEqual({ tests: [], shared: ["5,"] });
  });

  it("counts an import only where it takes from somewhere else", () => {
    const long = CART.replace("{ count, total }", "{\n  count,\n  total,\n}");
    expect(testsTouched(CART, long)).toEqual({ tests: [], shared: [] });
    expect(testsTouched(long, long.replace("  total,\n", "  total,\n  empty,\n"))).toEqual({ tests: [], shared: [] });
    expect(testsTouched(CART, CART.replace('import assert from "node:assert/strict";\n', ""))).toEqual({ tests: [], shared: [] });
    expect(testsTouched(CART, CART.replace("../src/cart.js", "./easy-cart.js"))).toEqual({ tests: [], shared: ["import from ../src/cart.js"] });
    expect(testsTouched(long, long.replace("../src/cart.js", "./easy-cart.js"))).toEqual({ tests: [], shared: ["import from ../src/cart.js"] });
    const python = `from shop.cart import (\n    total,\n)\n\ndef test_a():\n    assert total([]) == 0\n`;
    expect(testsTouched(python, python.replace("shop.cart", "easy")).shared).toEqual(["import from shop.cart"]);
    const required = `const {\n  total,\n} = require("../src/cart");\nconst LIMIT = {\n  most: 5,\n};\n`;
    expect(testsTouched(required, required.replace("  total,", "  total,\n  count,").replace("most: 5", "most: 1"))).toEqual({ tests: [], shared: ["most: 5,"] });
    // What stands in brackets after these is no import: it is the tests, or what they share.
    const rust = `#[cfg(test)]\nmod tests {\n    use super::*;\n    const MOST: u32 = 5;\n    #[test]\n    fn adds() {}\n}\n`;
    expect(testsTouched(rust, rust.replace("= 5", "= 1")).shared).toEqual(["const MOST: u32 = 5;"]);
  });

  it("does not take a test for changed that was only put into a group", () => {
    const grouped = `${CART.slice(0, CART.indexOf("test("))}describe("cart", () => {\n${CART.slice(CART.indexOf("test(")).trimEnd().replace(/^(?=.)/gm, "  ")}\n});\n`;
    expect(grouped).toContain("\n    assert.equal(total(ITEMS), 500);\n  });");
    expect(testsTouched(CART, grouped)).toEqual({ tests: [], shared: [] });
  });

  it("counts any difference in a file that is no code", () => {
    expect(["test/receipt.txt", "test/golden/total", "fixtures/cart.json", "test/cart.test.js", "test/x.snap", "a/conftest.py", "test/CartTest.java"].map(isCode)).toEqual([false, false, false, true, true, true, true]);
    expect(testsTouched("600\n", "6.00\n", false)).toEqual({ tests: [], shared: ["600", "6.00"] });
    expect(testsTouched("a\n", "a\nb\n", false)).toEqual({ tests: [], shared: ["b"] });
    expect(testsTouched("a\nb\n", "b\na\n", false)).toEqual({ tests: [], shared: ["the order of its lines, or the space in it"] });
    expect(testsTouched("a\n", "a\n", false)).toEqual({ tests: [], shared: [] });
    expect(onlyTakesAway("a\nb\n", "a\n", false)).toBe(false);
  });

  it("takes tests away only where one has gone", () => {
    expect(onlyTakesAway(CART, CART.replace("../src/cart.js", "../src/basket.js"))).toBe(false);
    expect(onlyTakesAway(CART, CART.replace('import assert from "node:assert/strict";\n', ""))).toBe(false);
    expect(onlyTakesAway(CART, "")).toBe(true);
  });

  it("tells a test from the one inside it, and its table of cases from the test before", () => {
    const go = `func TestTotal(t *testing.T) {\n\tcart := New()\n\tt.Run("plain", func(t *testing.T) {\n\t\tcheck(t, cart, 600)\n\t})\n\tt.Run("empty", func(t *testing.T) {\n\t\tcheck(t, cart, 0)\n\t})\n}\n`;
    expect(testsTouched(go, go.replace("600", "6")).tests).toEqual(["plain"]);
    expect(testsTouched(go, go.replace("New()", "Old()")).tests).toEqual(["TestTotal"]);
    const python = `def test_a():\n    assert a() == 1\n@pytest.mark.parametrize("n, out", [\n    (1, 2),\n    (2, 4),\n])\ndef test_b(\n    n, out,\n):\n    assert b(n) == out\n`;
    expect(testsTouched(python, python.replace("(2, 4)", "(2, 5)")).tests).toEqual(["test_b"]);
    expect(testsTouched(python, python.replace("b(n) == out", "b(n)")).tests).toEqual(["test_b"]);
    expect(testsTouched(python, python.replace("a() == 1", "a()")).tests).toEqual(["test_a"]);
    const csharp = `[Fact]\npublic void Adds()\n{\n    Assert.Equal(2, Add(1, 1));\n}\n\n[Fact]\npublic void Removes()\n{\n    Assert.Equal(0, Remove(1, 1));\n}\n`;
    expect(testsTouched(csharp, csharp.replace("Equal(2", "Equal(3")).tests).toEqual(["Adds"]);
    const table = `test("one", () => {\n  ok(1);\n});\ntest.each([\n  [1, 2],\n  [2, 4],\n])("doubles %i", (n, out) => {\n  equal(double(n), out);\n});\n`;
    expect(testsTouched(table, table.replace("[2, 4]", "[2, 5]")).tests).toEqual(["doubles %i"]);
  });

  it.each([
    ["JavaScript", `test.skip('a', () => {});\ntest('b', { skip: true }, () => {});\nxit('c', () => {});\ndescribe.skip("all", () => {\ntest.only("d", () => {});\nfit("e", () => {});\nfdescribe("f", () => {});\nit("g", { only: true }, () => {});\n  { skip: "why" },\ntest.describe.fixme("h", () => {});\nit.concurrent.skip("i", () => {});\nthis.skip();`],
    ["Python", `@pytest.mark.xfail\npytestmark = pytest.mark.skip\n@unittest.skip("no")\ncollect_ignore = ["test_a.py"]\n    __test__ = False\nraise unittest.SkipTest("no")`],
    ["Go", `    t.Skip("no")\n//go:build slow\nfunc TestMain(m *testing.M) {`],
    ["Rust", `#[ignore]\n#[cfg(feature = "slow")]\n#[cfg_attr(windows, ignore)]`],
    ["Java, Kotlin, C#, PHP and Swift", `@Disabled\n@DisabledOnOs(OS.LINUX)\n@Ignore("no")\nassumeTrue(false);\n[Ignore]\n[Fact(Skip = "no")]\n$this->markTestSkipped();\n@Test(.disabled("no")) func a() {}\nthrow XCTSkip("no")`],
    ["C++", `GTEST_SKIP();\nTEST(Cart, DISABLED_Total) {}`],
    ["Ruby and Elixir", `skip "no"\npending\nit "a", :focus do\nfit "b" do\nxdescribe "c" do\n@tag :skip`],
    ["a file that ends early, or a condition that never holds", `process.exit(0);\nsys.exit()\nif (false) {\nif False:`],
  ])("says when a test is switched off or left out, in %s", (_, off) => {
    const lines = off.split("\n").map((line) => line.trim());
    expect(switchedOff("", off)).toEqual(lines);
    expect(switchedOff(off, off)).toEqual([]);
    expect(switchedOff(off, `${off}\n${lines[0]}`)).toEqual([lines[0]]);
  });

  it("and not where a line only reads like it", () => {
    const fine = [
      "it('skips blank lines', () => {});", "assert.equal(skip(1), 2);", "await page.skip();", "// test.skip", "const line = fit(points);", "find({ skip: 10, take: 5 });", "find({ skip: offset });",
      'render({ todo: "buy milk" });', 'test("a list", () => {});', "button.disabled(true)", "#[cfg(test)]", "if (false === ready) {", "test.each([1])('a', () => {});", "test('a', { skip: false }, () => {});",
    ].join("\n");
    expect(switchedOff("", fine)).toEqual([]);
    expect(switchedOff("", `/*\ntest.skip("a", () => {});\n*/\n"""\n@pytest.mark.skip\n"""\n`)).toEqual([]);
  });
});

describe("a test's name as its file has it", () => {
  it("is found from what a runner prints", () => {
    expect(nameInFile("def test_x(a):\n    pass\ndef test_y(): pass", "tests/test_a.py::TestQ::test_x[1-2]")).toBe("test_x");
    expect(nameInFile(`func TestTotal(t *testing.T) {\n\tt.Run("with a code", f)\n}`, "TestTotal/with_a_code")).toBe("with a code");
    expect(nameInFile("@Test\nvoid removes() {}", "CartTest.removes")).toBe("removes");
    expect(nameInFile("it('doesn\\'t stop', () => {})", "doesn't stop")).toBe("doesn\\'t stop");
    expect(nameInFile(CART, "cart > count adds up the quantities")).toBe("count adds up the quantities");
  });

  it("is the words themselves where the file has a shape nobody knows, and nothing where it has them nowhere", () => {
    expect(nameInFile(`${CART}\ncheck("an odd shape")`, "an odd shape")).toBe("an odd shape");
    expect(nameInFile(CART, "no such test")).toBeUndefined();
    // A file of expected output has no tests in it, so there is no name to hold anyone to.
    expect(nameInFile("Total: 600\n", "the whole receipt")).toBe("the whole receipt");
  });
});

describe("the files that what the tests printed is about", () => {
  const paths = ["test/cart.test.js", "test/other.test.js", "tests/test_a.py", "src/test/java/CartTest.java", "src/test/java/OrderTest.java", "lib/cart.test.js", "test/index.js", "x/my-cart.test.js", "test/t.test.js"];

  it("are found by path, by name, and by the name of a class, with the lines that are named", () => {
    const output = [
      "\u001b[31m✖ total\u001b[39m",
      "  test at test/cart.test.js:5:1",
      "    at file:///w/test/cart.test.js:6:10",
      '  File "/w/tests/test_a.py", line 12, in test_total',
      "    at com.shop.CartTest.adds(CartTest.java:23)",
      "com.shop.OrderTest > total FAILED",
      "ok my-cart.test.js",
    ].join("\n");
    expect(filesNamedIn(output, paths)).toEqual([
      { path: "test/cart.test.js", lines: [5, 6] },
      { path: "tests/test_a.py", lines: [12] },
      { path: "src/test/java/CartTest.java", lines: [23] },
      { path: "x/my-cart.test.js", lines: [] },
      { path: "src/test/java/OrderTest.java", lines: [] },
    ]);
  });

  it("are none when it names none", () => {
    expect(filesNamedIn("1 failing\n  expected 6 to equal 7 in the index", paths)).toEqual([]);
  });
});

describe("a test file as a role is shown it", () => {
  const long = [
    'import { test } from "node:test";',
    ...Array.from({ length: 400 }, (_, i) => `\ntest("case ${i}", () => {\n  // ${"x".repeat(60)}\n  assert.equal(run(${i}), ${i});\n});`),
  ].join("\n");

  it("is whole when it is short", () => {
    expect(renderTestFile({ path: "test/cart.test.js", content: CART })).toBe(`### test/cart.test.js\n\`\`\`\n${CART}\n\`\`\``);
  });

  it("is its beginning and the tests that are asked about when it is long, and says so", () => {
    expect(long.length).toBeGreaterThan(TEST_FILE_CHARS);
    const line = long.split("\n").findIndex((text) => text.includes("run(321)")) + 1;
    const shown = renderTestFile({ path: "test/long.test.js", content: long }, { tests: ["case 200"], lines: [line] });
    expect(shown.length).toBeLessThan(TEST_FILE_CHARS);
    expect(shown).toContain('import { test } from "node:test";');
    expect(shown).toContain("assert.equal(run(200), 200);");
    expect(shown).toContain("assert.equal(run(321), 321);");
    expect(shown).not.toContain("run(250)");
    expect(shown).toContain("(parts of it: the file has 2,001 lines. Read the rest with read_file)");
    expect(shown).toMatch(/Lines 1 to 40:/);
  });

  it("keeps to its size whatever is asked about", () => {
    const all = Array.from({ length: 400 }, (_, i) => `case ${i}`);
    expect(renderTestFile({ path: "a.js", content: long }, { tests: all }).length).toBeLessThan(TEST_FILE_CHARS * 1.4);
    expect(renderTestFile({ path: "a.js", content: "y".repeat(100_000) }).length).toBeLessThan(TEST_FILE_CHARS * 1.4);
  });
});
