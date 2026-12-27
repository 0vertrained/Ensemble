/** How many tests ran, by what test runners print. What some print was taken from a run of them, the rest from what they are known to. */
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { countTests, TestCounter } from "../src/index.js";

const SAID: [runner: string, output: string, passed: number, failed: number][] = [
  ["node, as TAP", "ok 1 - a\nnot ok 2 - b\n# tests 3\n# suites 0\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 60.1", 1, 1],
  ["node, as people read it", "\u001b[32m✔ a \u001b[90m(0.4ms)\u001b[39m\u001b[39m\n\u001b[34mℹ tests 2\u001b[39m\n\u001b[34mℹ pass 2\u001b[39m\n\u001b[34mℹ fail 0\u001b[39m\n", 2, 0],
  ["jest", "Test Suites: 1 failed, 1 passed, 2 total\nTests:       1 failed, 2 skipped, 5 passed, 8 total\nSnapshots:   0 total\nTime:        0.5 s", 5, 1],
  ["vitest", " Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 5 passed | 1 skipped (7)\n   Start at  10:00:00\n   Duration  1.02s (tests 90%)", 5, 1],
  ["mocha", "\n  cart\n    ✔ adds up 2 passing things\n\n  12 passing (1s)\n  1 pending\n  2 failing\n", 12, 2],
  ["ava", "  ✘ [fail]: a\n  ─\n\n  4 tests passed\n  1 test failed\n", 4, 1],
  ["playwright", "  1 failed\n    [chromium] › a.spec.ts:3:1 › a\n  1 skipped\n  7 passed (2.1s)", 7, 1],
  ["bun", " 3 pass\n 1 fail\n 4 expect() calls\nRan 4 tests across 1 file. [10.00ms]", 3, 1],
  ["deno", "FAILED | 2 passed (3 steps) | 1 failed | 1 ignored (12ms)", 2, 1],
  ["jasmine", "Ran 4 of 9 specs - run all\n4 specs, 1 failure, 1 pending spec\nFinished in 0.01 seconds", 2, 1],
  ["karma", "Chrome 1 (Linux): Executed 1 of 3 SUCCESS (0 secs / 0.001 secs)\rChrome 1 (Linux): Executed 3 of 3 (1 FAILED) (0.01 secs / 0.005 secs)\n", 2, 1],
  ["pytest", "=========== short test summary info ===========\nFAILED tests/test_a.py::test_a - assert 1 == 2\n=== 1 failed, 5 passed, 1 skipped, 2 deselected, 1 xfailed, 3 warnings in 0.10s ===", 6, 1],
  ["pytest, quietly", "..                     [100%]\n2 passed in 0.01s\n", 2, 0],
  ["pytest that could not load a file", "!!!!! Interrupted: 1 error during collection !!!!!\n===== 1 error in 0.05s =====", 0, 1],
  ["pytest with nothing to run", "===== no tests ran in 0.01s =====", 0, 0],
  ["unittest", "Ran 5 tests in 0.001s\n\nFAILED (failures=1, errors=1, skipped=1)", 2, 2],
  ["cargo", "running 2 tests\ntest result: ok. 2 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n   Doc-tests shop\n\ntest result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 3 filtered out; finished in 0.10s", 3, 1],
  ["nextest", "     Summary [   0.012s] 4 tests run: 3 passed, 1 failed, 2 skipped", 3, 1],
  ["go, asked for each", "=== RUN   TestA\n--- PASS: TestA (0.00s)\n    --- PASS: TestB/x (0.00s)\n--- FAIL: TestB (0.00s)\nFAIL\nFAIL\tshop\t0.002s\nFAIL", 2, 1],
  ["gotestsum", "✓  shop (2ms)\n\nDONE 6 tests, 1 skipped, 2 failures in 0.312s", 3, 2],
  ["surefire", "[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.05 s -- in shop.CartTest\n[INFO] Results:\n[INFO] \n[ERROR] Tests run: 5, Failures: 1, Errors: 1, Skipped: 1\n", 2, 2],
  [".NET", "Passed!  - Failed:     0, Passed:     3, Skipped:     0, Total:     3, Duration: 5 ms - A.dll (net8.0)\nFailed!  - Failed:     1, Passed:     2, Skipped:     0, Total:     3, Duration: 5 ms - B.dll (net8.0)", 5, 1],
  [".NET since 9", "Test summary: total: 4, failed: 1, succeeded: 2, skipped: 1, duration: 1.2s", 2, 1],
  ["rspec", "Finished in 0.01 seconds\n5 examples, 1 failure, 1 pending, 1 error occurred outside of examples", 2, 2],
  ["minitest", "Finished in 0.002s, 2000 runs/s.\n5 runs, 9 assertions, 1 failures, 1 errors, 1 skips", 2, 2],
  ["ExUnit", "Finished in 0.02 seconds\n1 doctest, 2 properties, 5 tests, 1 failure, 2 excluded, 1 skipped", 4, 1],
  ["bats", "3 tests, 1 failure", 2, 1],
  ["PHPUnit that passes", "OK (5 tests, 9 assertions)", 5, 0],
  ["PHPUnit", "FAILURES!\nTests: 5, Assertions: 9, Errors: 1, Failures: 1, Skipped: 1.", 2, 2],
  ["CTest", "50% tests passed, 2 tests failed out of 4\n\nTotal Test time (real) =   0.01 sec", 2, 2],
  ["Automake", "# TOTAL: 4\n# PASS:  2\n# SKIP:  1\n# XFAIL: 0\n# FAIL:  1\n# ERROR: 0", 2, 1],
  ["Meson", "Ok:                 3\nExpected Fail:      0\nFail:               1\nSkipped:            2", 3, 1],
  ["Swift", "\t Executed 2 tests, with 1 failure (0 unexpected) in 0.001 (0.002) seconds\n\t Executed 5 tests, with 1 test skipped and 1 failure (0 unexpected) in 0.001 (0.002) seconds", 4, 1],
  ["prove", "t/a.t .. ok\nAll tests successful.\nFiles=1, Tests=3,  0 wallclock secs ( 0.01 usr )\nResult: PASS", 3, 0],
  ["Zig", "All 3 tests passed.", 3, 0],
  ["pytest with tests inside of others", "=== 1 failed, 4 passed, 1 skipped, 1 subtests failed, 12 subtests passed in 0.10s ===", 4, 1],
  ["TAP alone", "1..4\nok 1 - a\nnot ok 2 - b\nok 3 # SKIP no\nok 4\n", 2, 1],
];

describe("how many tests ran", () => {
  it.each(SAID)("is read off what %s prints", (_, output, passed, failed) => {
    expect(countTests(output)).toEqual({ passed, failed });
    // In whatever pieces it comes, and with Windows' line ends.
    const counter = new TestCounter();
    const [out, err] = [counter.stream(), counter.stream()];
    for (const [at, letter] of [...output.replaceAll("\n", "\r\n")].entries()) {
      out.add(letter);
      if (at % 3 === 0) err.add("not a test, nor 5 passed of them");
    }
    err.end();
    out.end();
    expect(counter.count).toEqual({ passed, failed });
  });

  it("is not what Node's runner says of files in which no test ran, which it takes for tests that passed", () => {
    const summary = (count: number): string => `# tests ${count}\n# suites 0\n# pass ${count}\n# fail 0\n`;
    expect(countTests(`TAP version 13\nok 1 - total\nok 2 - test/b.test.js\nok 3 - c.test.mjs\n1..3\n${summary(3)}`)).toEqual({ passed: 1, failed: 0 });
    expect(countTests("✔ total (0.5ms)\n✔ test/b.test.ts (35.65ms)\nℹ tests 2\nℹ pass 2\nℹ fail 0\n")).toEqual({ passed: 1, failed: 0 });
    // Nor of a suite that is called as a file is, or of a test that is. Those are no files.
    const suite = "# Subtest: src/cart.js\n    ok 1 - adds\n    1..1\nok 1 - src/cart.js\n  ---\n  duration_ms: 1.1\n  type: 'suite'\n  ...\nok 2 - money.js\n  ---\n  type: 'test'\n  ...\n";
    expect(countTests(`TAP version 13\n${suite}${summary(2)}`)).toEqual({ passed: 2, failed: 0 });
    expect(countTests(`${suite}ok 3 - test/b.test.js\n  ---\n  type: 'test'\n  ...\n${summary(3)}`)).toEqual({ passed: 2, failed: 0 });
    expect(countTests(`ok 1 - test/b.test.js\n  ---\n  type: 'test'\n  ...\nok 2 - cart\n  ---\n  type: 'suite'\n  ...\n${summary(3)}`)).toEqual({ passed: 2, failed: 0 });
    expect(countTests("▶ src/cart.js\n  ✔ adds (0.3ms)\n✔ src/cart.js (0.9ms)\n✔ money.js (0.1ms)\n✔ test/b.test.js (30.1ms)\nℹ pass 3\nℹ fail 0\n")).toEqual({ passed: 2, failed: 0 });
    // Without a summary each line is all there is.
    expect(countTests("1..2\nok 1 - total\nok 2 - a.js\n")).toEqual({ passed: 2, failed: 0 });
  });

  it("is what all the runners of a command say, taken together", () => {
    expect(countTests("# pass 2\n# fail 0\n=== 3 passed in 0.10s ===\n# pass 4\n")).toEqual({ passed: 9, failed: 0 });
  });

  it("is what they say behind the name of a package or a script, where several of those run side by side", () => {
    for (const [one, other] of [
      ["fee:test: ", "@shop/tax:test:unit: "],
      ["packages/fee test: ", "packages/tax test:unit: "],
      ["[fee]: ", "[@shop/tax]: "],
      ["➤ YN0000: [fee]: ", "➤ YN0000: [tax]: "],
      ["@shop/fee: ", "@shop/tax: "],
      ["[0] ", "[test:tax] "],
    ] as const) {
      expect(countTests(`${one}ℹ pass 2\n${other}Tests  1 failed | 3 passed (4)\n${one}ℹ fail 1\n`), one).toEqual({ passed: 5, failed: 2 });
    }
    expect(countTests("fee:build: 5 passed\nSummary: 5 passed\n")).toBeUndefined();
  });

  it("is not what a test prints that only looks like it", () => {
    const own = "ℹ tests 1\nℹ pass 1\nℹ fail 0\n";
    for (const line of ["# 2 passed", "# 3 failed", "Error: 404", "Fail: 3", "error:  500", "OK: 200", "FAIL: 2", "ok 12 apples", "✔ index.js"]) expect(countTests(`${line}\n${own}`), line).toEqual({ passed: 1, failed: 0 });
    // And it says nothing where nobody counts.
    expect(countTests("Error: 404\nOK: 200\n")).toBeUndefined();
  });

  it("is told by packages where nothing says more", () => {
    const go = "ok  \tshop\t0.002s\nok  \tshop/pay\t(cached)\n?   \tshop/rate\t[no test files]\n";
    expect(countTests(go)).toEqual({ passed: 2, failed: 0, coarse: true });
    expect(countTests(`${go}FAIL\tshop/tax\t0.010s\nok  \tshop/none\t0.001s [no tests to run]\n`)).toEqual({ passed: 2, failed: 1, coarse: true });
    expect(countTests("ok  \tshop\t0.002s [no tests to run]\n")).toEqual({ passed: 0, failed: 0, coarse: true });
    expect(countTests(`# pass 3\n${go}`)).toEqual({ passed: 5, failed: 0, coarse: true });
  });

  it("is not known where nobody says it", () => {
    for (const output of ["", "all good\n", "Build finished in 2.1s, 3 warnings\n", "copied 5 tests to dist\n", "passed\n", `${"x".repeat(5_000)} 5 passed\n`, "test/a.test.js: 12 passed things\n", "v5.1.0 passes 3 checks\n"]) {
      expect(countTests(output), output.slice(0, 40)).toBeUndefined();
    }
  });

  it("is read off a run of the runners that are here", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ensemble-count-"));
    await writeFile(path.join(dir, "a.test.mjs"), 'import test from "node:test";\nimport assert from "node:assert";\ntest("a", () => {});\ntest.skip("b", () => {});\ntest("c", () => assert.ok(false));\n');
    // Of three files with one test each, a pattern leaves the tests of two out.
    for (const name of ["d", "e"]) await writeFile(path.join(dir, `${name}.test.mjs`), `import test from "node:test";\ntest("${name}", () => {});\n`);
    await writeFile(path.join(dir, "test_a.py"), "import unittest\n\n\nclass A(unittest.TestCase):\n    def test_a(self):\n        pass\n\n    @unittest.skip('no')\n    def test_b(self):\n        pass\n\n    def test_c(self):\n        self.fail()\n");
    const ran = (command: string, ...args: string[]): string => {
      const { stdout, stderr } = spawnSync(command, args, { cwd: dir, encoding: "utf8" });
      return `${stdout}${stderr}`;
    };
    for (const reporter of ["spec", "tap"]) {
      expect(countTests(ran(process.execPath, "--test", `--test-reporter=${reporter}`)), reporter).toEqual({ passed: 3, failed: 1 });
      expect(countTests(ran(process.execPath, "--test", `--test-reporter=${reporter}`, "--test-name-pattern=^d$")), reporter).toEqual({ passed: 1, failed: 0 });
    }
    if (spawnSync("python3", ["--version"]).status === 0) expect(countTests(ran("python3", "-m", "unittest"))).toEqual({ passed: 1, failed: 1 });
    await rm(dir, { recursive: true, force: true });
  });
});
