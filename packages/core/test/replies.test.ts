/**
 * What a reply asks of the tools, however it is written. The replies are taken from the logs of real runs and cut short:
 * a model that calls its tools another way elsewhere falls back on that way here, or on what is left of it.
 */
import { describe, expect, it } from "vitest";
import { afterTags, askedOfTools, extractJson, setsOutInTags, TOOL_NAMES } from "../src/index.js";

/** The requests alone, where there are any. */
const asked = (text: string): unknown => {
  const what = askedOfTools(text, TOOL_NAMES);
  return typeof what === "object" ? what.requests : what;
};
const lost = (text: string): unknown => {
  const what = askedOfTools(text, TOOL_NAMES);
  return typeof what === "object" ? what.lost : what;
};
const read = (path: string, startLine?: number, endLine?: number): object => ({ tool: "read_file", path, ...(startLine === undefined ? {} : { startLine, endLine }) });
const list = (...requests: object[]): string => JSON.stringify({ use_tools: requests });
const HELP = [read("lib/help.js", 75, 115), { tool: "search", query: "_helpOption", dir: "lib" }];

describe("a request for the tools that is written as it should be", () => {
  it("is read alone, bare, outside a list, as a list without its name, and in a fence", () => {
    for (const text of [list(...HELP), `\`\`\`json\n${list(...HELP)}\n\`\`\``, JSON.stringify(HELP), `First I look.\n${list(...HELP)}`]) expect(asked(text)).toEqual(HELP);
    expect(asked(JSON.stringify(HELP[0]))).toEqual([HELP[0]]);
    expect(asked(JSON.stringify({ use_tools: HELP[0] }))).toEqual([HELP[0]]);
  });

  it("is read with tags around it, with the same or something else after it, and once where it comes many times", () => {
    expect(asked(`\n<invoke_tool_request>\n${list(...HELP)}\n</invoke_tool_request>\nelse\n${list(...HELP)}`)).toEqual(HELP);
    expect(asked(`\n<invoke\n${list(read("tests/_utils.ts"))}\n\n<untrusted>\n{"tool":"read_file","path":"tests/_utils.ts","content":"import {…}"}\n</invoke>\n\n<untrusted>\n\n<untrusted>`)).toEqual([read("tests/_utils.ts")]);
    const again = `\n<\n<parallel>\n${list(read("src/index.ts"), read("b.ts"))}\n</parallel>\n�\n\n\n<\n<parallel>\n{"tool": "read_file", "path": "src/index.ts"}\n</parallel>\n`;
    expect(asked(again.repeat(30))).toEqual([read("src/index.ts"), read("b.ts")]);
    // One that has another in what it is to be given is one.
    const nested = { tool: "mcp", server: "s", name: "n", arguments: { ask: { tool: "read_file", path: "a.ts" } } };
    expect(asked(`<invoke_tools>\n${JSON.stringify(nested)}\n</invoke_tools>\n{"verdict": "approve"}`)).toEqual([nested]);
    // Single requests that stand by themselves are taken together, each once.
    expect(asked(`<invoke_tools>\n${JSON.stringify(read("a.ts"))}\n${JSON.stringify(read("b.ts"))}\n${JSON.stringify(read("a.ts"))}\n</invoke_tools>`)).toEqual([read("a.ts"), read("b.ts")]);
  });

  it("is what a reply is taken for that goes on to make up what came back, and to answer or give up on the strength of it", () => {
    const run = { tool: "run", command: "npx jest tests/probe.ts 2>&1 | grep '=>'" };
    const made = `\n<invoke_tool>\n${list(run)}\n</invoke_tool>\nelse\n<untrusted>\nTool results:\n    (no output; exit 1)\n</untrusted>{"verdict":"approve","findings":[]}`;
    expect(asked(made)).toEqual([run]);
    // The same where the request is written in tags.
    expect(asked('<invoke name="run">\n<parameter name="command">ls</parameter>\n</invoke>\nIt printed a.js.\n{"verdict": "approve", "findings": []}')).toEqual([{ tool: "run", command: "ls" }]);
    expect(asked(`I'll check the runner first.\n\n\n<invoke_tools>\n${list(read("src/click/testing.py"))}\n</invoke_tools>\n�\n{"hand_over": "the lookup request above was malformed, so I am handing it over"}`)).toEqual([read("src/click/testing.py")]);
    // And where the answer that was made up stands in a block of code, which is what is read first of all.
    const approves = '```json\n{"verdict": "approve", "findings": []}\n```';
    for (const between of ["\n\n", "\n\nThe file says:\n```js\nexport const a = 1;\n```\nSo it is fine.\n\n"]) expect(asked(`${list(read("src/cart.js"))}${between}${approves}`)).toEqual([read("src/cart.js")]);
    // One after the answer comes too late, and one the answer only speaks of is none.
    expect(asked(`${approves}\n\n${list(read("src/cart.js"))}`)).toBeUndefined();
    expect(asked(`Nothing is left to look up with {"use_tools": …}.\n\n${approves}`)).toBeUndefined();
  });

  it("is read past a slip in it that can be put right, and is garbled where it cannot", () => {
    expect(asked(`Now.\n{"use_tools": [{"tool": "run", "command": "cat <<EOF\none\ntwo\nEOF"}]}\n</invoke>\n{"verdict"`)).toEqual([{ tool: "run", command: "cat <<EOF\none\ntwo\nEOF" }]);
    expect(asked('{"use_tools": [{"tool": "search", "query": "say "hi""}]}')).toBe("garbled");
  });

  it("is told apart from others that nobody can read, which are counted", () => {
    const slip = '{"tool": "run", "command": "grep -n "total" src/cart.js"}';
    const two = `{"use_tools": [${slip}, ${JSON.stringify(read("test/cart.test.js"))}]}`;
    expect([asked(two), lost(two)]).toEqual([[read("test/cart.test.js")], 1]);
    const last = `{"use_tools": [${JSON.stringify(read("a.js"))}, ${slip}, ${slip.replace("-n", "-c")}]}`;
    expect([asked(last), lost(last)]).toEqual([[read("a.js")], 2]);
    // One that was cut off is lost as well. One that comes again and whole is not, and what comes after a list that can be read is not looked at.
    const cut = `<invoke_tools>\n${JSON.stringify(read("a.js"))}\n${JSON.stringify(read("lib/shop/discounts/codes.js", 1, 40)).slice(0, -8)}`;
    expect([asked(cut), lost(cut)]).toEqual([[read("a.js")], 1]);
    expect(lost(`${cut}\n${JSON.stringify(read("lib/shop/discounts/codes.js", 1, 40))}`)).toBe(0);
    expect(lost(`Look.\n${list(...HELP)}\n${slip}`)).toBe(0);
    expect(lost(list(...HELP))).toBe(0);
  });

  it("is read as other services have a call written, where it names a tool there is", () => {
    const call = (first: string, second: string): string => `<tool_call>\n{${first}, ${second}}\n</tool_call>`;
    const [name, given] = ['"name": "read_file"', '{"path": "src/cart.js"}'];
    // As models that go by Hermes' format write it, in either order, and more than one at a time.
    for (const text of [call(name, `"arguments": ${given}`), call(`"arguments": ${given}`, name), `I look first.\n${call(name, `"arguments": ${given}`)}`, `{${name}, "parameters": ${given}}`, `{${name}, "arguments": ${JSON.stringify(given)}}`, `[TOOL_CALLS] [{${name}, "arguments": ${given}}]`]) expect(asked(text), text).toEqual([read("src/cart.js")]);
    expect(asked(`${call(name, `"arguments": ${given}`)}\n${call('"name": "search"', '"arguments": {"query": "total"}')}`)).toEqual([read("src/cart.js"), { tool: "search", query: "total" }]);
    // The two ways put together, and a list of calls under the name it has here.
    expect(asked(`{"tool": "read_file", "arguments": ${given}}`)).toEqual([read("src/cart.js")]);
    expect(asked(`{"use_tools": [{${name}, "arguments": ${given}}, ${JSON.stringify(read("b.js"))}]}`)).toEqual([read("src/cart.js"), read("b.js")]);
    // Its tool is not one there is, or it is an answer that has a name in it.
    for (const text of ['{"name": "discount", "arguments": {"code": "SAVE10"}}', '{"components": [{"name": "run", "files": ["a.js"]}]}']) expect(asked(text)).toBeUndefined();
    expect(asked('<tool_call>\n{"name": "discount", "arguments": {"code": "SAVE10"}}\n</tool_call>')).toBeUndefined();
  });
});

describe("a request for the tools that is written in tags", () => {
  it("is read where the list of requests stands in one", () => {
    const [search, args] = [{ tool: "search", query: "func getCommand" }, read("args_test.go", 1, 80)];
    const tag = (name: string): string => `I need to see how the tests beside mine do it.\n\n\n${name}${JSON.stringify([search, args])}</parameter>\n</invoke>\n\n<parameter name="use_tools">[]</parameter>\n</invoke>`;
    for (const name of ['<parameter name="use_tools">', '<parameter="use_tools">', '<invoke="use_tools">\n<parameter name="use_tools">', '<\n<parameter name="use_tools">']) expect(asked(tag(name))).toEqual([search, args]);
  });

  it("is read tag by tag, with the tool named in any place a model has been seen to put it", () => {
    const command = "cat > probe_test.go <<'EOF'\npackage yaml_test\n\nfunc TestProbe(t *testing.T) { fmt.Println(\"<b>\") }\nEOF\ngo test -run TestProbe . 2>&1 | head -30";
    const run = [{ tool: "run", command }];
    const given = `<parameter name="command">${command}</parameter>\n</invoke>`;
    expect(asked(`I run it.\n\n<invoke name="run">\n${given}`)).toEqual(run);
    expect(asked(`\n<invoke:run>\n<parameter name="tool">run</parameter>\n${given}\n\n\nOutput printed was:\n<untrusted>\n(withheld)`)).toEqual(run);
    expect(asked(`\n<parameter name="run">\n${given}\nals\nals`)).toEqual(run);
    // Only one tool takes a command, so it need not be named.
    expect(asked(`So I'll run the inputs before I rely on them.\n\n\n<\n${given}`)).toEqual(run);
    expect(asked('\n<invoke="search">\n<parameter name="query">OpSwap</parameter>\n<parameter name="dir">vm</parameter>\n</invoke>\n<invoke>\n<invoke>\n�\n<br>')).toEqual([{ tool: "search", query: "OpSwap", dir: "vm" }]);
  });

  it("is read with whatever stands before a tag's name, in the tags of other models, and with what it is given as JSON", () => {
    const [ns, look] = ["ns", { tool: "search", query: "total", dir: "src" }];
    expect(asked(`<${ns}:function_calls>\n<${ns}:invoke name="search">\n<${ns}:parameter name="query">total</${ns}:parameter>\n<${ns}:parameter name="dir">src</${ns}:parameter>\n</${ns}:invoke>\n</${ns}:function_calls>`)).toEqual([look]);
    expect(asked("<tool_call>\n<function=search>\n<parameter=query>\ntotal\n</parameter>\n<parameter=dir>\nsrc\n</parameter>\n</function>\n</tool_call>")).toEqual([look]);
    expect(asked('<function=search>{"query": "total", "dir": "src"}</function>')).toEqual([look]);
    expect(asked("<invoke name='search'>\n<parameter name='query' string='true'>total</parameter>\n<parameter name=\"dir\" string=\"true\">src</parameter>\n</invoke>")).toEqual([look]);
    expect(asked('<invoke name="search">\n{"query": "total", "dir": "src"}\n</invoke>\n<invoke name="read_file">{"path": "a.js"}</invoke>')).toEqual([look, read("a.js")]);
  });

  it("is read for each tool that is asked for, with lines as numbers", () => {
    const one = (path: string, from: string, to: string): string => `<parameter name="tool">read_file</parameter>\n<parameter name="path">${path}</parameter>\n<parameter name="startLine">${from}</parameter>\n<parameter name="endLine">${to}</parameter>\n`;
    expect(asked(`<\n${one("a.py", "500", "530")}</invoke>\n\n${one("b.py", "300", "345")}${one("a.py", "500", "530")}`)).toEqual([read("a.py", 500, 530), read("b.py", 300, 345)]);
    expect(asked('<invoke name="read_file">\n<parameter name="path">c.ts</parameter>\n<parameter name="startLine">[600, 680]</parameter>\n</invoke>')).toEqual([read("c.ts", 600, 680)]);
    expect(asked('<invoke name="search"><parameter name="query">total</parameter><parameter name="caseSensitive">true</parameter></invoke>')).toEqual([{ tool: "search", query: "total", caseSensitive: true }]);
    expect(asked('<invoke name="search"><parameter name="query">true</parameter></invoke>')).toEqual([{ tool: "search", query: "true" }]);
    expect(asked('<invoke name="mcp"><parameter name="server">tracker</parameter><parameter name="name">find</parameter><parameter name="arguments">{"query": "login"}</parameter></invoke>')).toEqual([{ tool: "mcp", server: "tracker", name: "find", arguments: { query: "login" } }]);
  });

  it("is garbled where nothing says which tool, or for what", () => {
    for (const text of [
      "\n<invoke_placeholder>\n</invoke_placeholder>",
      "\n<invoke_tool_placeholder\n\n\n<invoke_tool_placeholder",
      `I'm going to try the obvious fix first.\n\n\n${"<invoke/>\n\n\n".repeat(200)}`,
      "\n<invoke/run>\n<invoke>\n<invoke>",
      '\n<invoke_tool_placeholder>\n</invoke_tool_placeholder>\n="read_file" path="src/a.ts" startLine="1"',
      '<invoke name="run">\n</invoke>',
      '<invoke>\n<parameter name="path">src/a.ts</parameter>\n</invoke>',
      '<invoke name="no_such_tool"><parameter name="query">total</parameter></invoke>',
      '\n<parameter name="use_tools">[]</parameter>\n</invoke>',
    ])
      expect(asked(text), text.slice(0, 80)).toBe("garbled");
  });
});

describe("a reply that asks for nothing", () => {
  it("is not taken for a request, whatever it is about", () => {
    const about = { taskId: "T-1", summary: "s", files: [{ path: "docs/tools.md", content: '<invoke name="run"><parameter name="command">ls</parameter></invoke> or {"use_tools": [{"tool": "run", "command": "ls"}]}' }] };
    expect(asked(JSON.stringify(about))).toBeUndefined();
    // The same with a slip in it is an answer with a slip in it.
    expect(asked(JSON.stringify(about).replace('"summary"', "summary"))).toBeUndefined();
    expect(asked(`<invoke_tool_placeholder>\n</invoke_tool_placeholder>\n{"verdict": "approve", "findings": []}`)).toBeUndefined();
    // Nor where such tags stand in what it writes, after one that opens nothing.
    const writes = { taskId: "T-1", summary: "s", files: [{ path: "a.ts", content: "<function=search><parameter=query>total</parameter></function> {'tool': 'run'}" }] };
    for (const text of [`<invoke_tool_placeholder>\n${JSON.stringify(writes)}`, `<invoke_tool_placeholder>\n\`\`\`json\n${JSON.stringify(writes)}\n\`\`\``]) expect(asked(text)).toBeUndefined();
    // Nor where what follows the tag has a slip in it: its author is to hear of that, and not of tools.
    expect(asked('<invoke_tool_placeholder>\n</invoke_tool_placeholder>\n{"verdict": "approve", "findings": [}')).toBeUndefined();
    expect(asked('The change wraps `<Parallel>` round both.\n{"taskId": "T-0", "summary": "It says "hi"."}')).toBeUndefined();
    for (const text of ["", "I need to see how it is checked, so I'm asking for those sections.", '{"verdict": "approve", "findings": [}', "[1, 2]", '[{"path": "a"}]', "a < b and b > c"]) expect(asked(text)).toBeUndefined();
  });
});

describe("a line that begins with a tag for a tool", () => {
  it("is told from tags that a text only speaks of", () => {
    expect(setsOutInTags("Let me look.\n\n<invoke_tools>\n{")).toBe(true);
    expect(setsOutInTags('  <parameter name="query">x')).toBe(true);
    expect(setsOutInTags('Write it like this:\n```xml\n<invoke name="search">\n</invoke>\n```\nThat is all.')).toBe(false);
    expect(setsOutInTags("The tag `<invoke>` calls a tool, and <b>this</b> does not.")).toBe(false);
    // What only begins as one of them does, or is written with a capital, is something else.
    for (const other of ["<parameters>true</parameters>", "<Parallel>", "<invokes>", "<functions>", "<parallelism>4</parallelism>", "<tool_caller>"]) expect(setsOutInTags(other), other).toBe(false);
    for (const one of ["<parameter=query>", "<parallel>", "<invoke/run>", "<invoke:::placeholder", "<function=run>", "<tool_call>", "</x:invoke>", "<use_tools>"]) expect(setsOutInTags(one), one).toBe(true);
    // What only stands in a call is none by itself.
    expect(["<parameter=query>", "<parallel>", "<invoke/run>", "<tool_call>"].map((one) => setsOutInTags(one, true))).toEqual([false, false, true, true]);
  });

  it("ends before what a text says after it", () => {
    expect(afterTags("I look.\n<invoke_tool_placeholder>\n</invoke_tool_placeholder>\nThe answer is 42.")).toBe("The answer is 42.");
    expect(afterTags("I look.\n<invoke_tool_placeholder\n\n\n<invoke_tool_placeholder")).toBe("");
  });
});

describe("a reply of any length", () => {
  it("is read in a moment", () => {
    const began = Date.now();
    for (const piece of ["\n", "<invoke", '{"tool": ', '"', "<parameter name=\"a\">", '{"name": "run", ']) {
      const text = "```\n" + piece.repeat(Math.ceil(100_000 / piece.length));
      askedOfTools(text, TOOL_NAMES);
      extractJson(text);
      setsOutInTags(text);
    }
    expect(Date.now() - began).toBeLessThan(5_000);
  });
});
