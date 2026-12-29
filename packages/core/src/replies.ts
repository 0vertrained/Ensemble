/**
 * What is in a model's reply: the JSON object it is meant to be, and what it asks of the tools.
 *
 * Tools are asked for in plain text here, with a JSON object in place of the answer, so that it is the same for every
 * model and every service. Some models are used to another way and fall back on it: they write tags, name the tool as
 * their own service has it, put words or a second object around the request, or leave nothing behind but a placeholder.
 * In a run of 27 jobs that was one reply in fifteen. So a request is read wherever it says what it wants, and a reply
 * that only sets out to ask is told from one that is meant as the answer.
 */

/** A block of code, which is where some models put their JSON. */
const FENCED = /```(?:json)?[^\S\n]*\n([\s\S]*?)\n```/;

/** Pull the JSON object out of a model reply, tolerating a code fence, surrounding prose or a closing bracket too many. */
export function extractJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const read = jsonIn(text);
  return read.ok ? { ok: true, value: read.value } : read;
}

/** The same, with where it begins. */
function jsonIn(text: string): { ok: true; value: unknown; at: number } | { ok: false; error: string } {
  const fenced = FENCED.exec(text);
  const from = text.indexOf("{");
  const object = text.slice(from, text.lastIndexOf("}") + 1);
  // The mended object comes last, so a reply that can be read as it stands is never read any other way.
  const written = withControlsWrittenOut(object);
  const candidates = [fenced?.[1], object, text, withoutStrayClosers(object), written, withoutStrayClosers(written)];
  let ofObject: string | undefined;
  let ofRest: string | undefined;
  for (const candidate of candidates) {
    if (candidate === undefined || candidate.trim() === "") continue;
    try {
      return { ok: true, value: JSON.parse(candidate), at: candidate === fenced?.[1] ? (fenced?.index ?? 0) : candidate === text ? 0 : from };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // What is wrong with the object itself is what its author needs to hear, and not that JSON does not start
      // with a fence, with the words before it or with what a fence in one of its strings holds.
      if (candidate.trimStart().startsWith("{")) ofObject ??= message;
      else ofRest ??= message;
    }
  }
  return { ok: false, error: `reply is not valid JSON (${ofObject ?? ofRest ?? "empty reply"})` };
}

/**
 * A text without the closing brackets that close nothing, such as the first "]" in {"a": [{"b": 1]}]}. A model
 * can write one time after time, and be told each time that its reply is not valid JSON without seeing why.
 * Brackets inside a string are left alone. Nothing is ever added, so what a reply is missing is not guessed at,
 * and one that was cut off stays unfinished.
 */
function withoutStrayClosers(text: string): string {
  const due: string[] = [];
  // A string is passed over whole, and so is one that never ends.
  return text.replace(/"[^"\\]*(?:\\[^][^"\\]*)*"?|[[\]{}]/g, (token) => {
    if (token === "{") due.push("}");
    else if (token === "[") due.push("]");
    else if (token === "}" || token === "]") {
      if (due.at(-1) !== token) return "";
      due.pop();
    }
    return token;
  });
}

/**
 * A text whose strings have their line breaks and tabs written as JSON writes them. Models at times put the lines of
 * a file into a string as they are, which JSON does not allow and which can mean nothing else.
 */
const withControlsWrittenOut = (text: string): string =>
  text.replace(/"[^"\\]*(?:\\[^][^"\\]*)*"?/g, (string) => string.replace(/[\u0000-\u001f]/g, (control) => JSON.stringify(control).slice(1, -1)));

/** One request as it was written, before anybody has checked that there is such a tool. */
export type Asked = Record<string, unknown>;

/** What a reply asks of the tools, and how many more requests it has that nobody can read. Whoever wrote them is to know that they were not run. */
export interface AskedFor {
  requests: unknown[];
  lost: number;
}

/** Where a reply sets out to ask for the tools as it was told to. */
const ASKING = /\{\s*"use_tools"\s*:/;
/**
 * The same, a single request, or a list of them in a tag: `<parameter name="use_tools">[…]`. And a call as many services
 * write it, `{"name": "search", "arguments": {…}}`, which is one only where there is a tool of that name.
 */
const REQUESTS = /\{\s*"(use_tools|tool|name|arguments|parameters)"\s*:|\buse_tools"?\s*>\s*(?=\[)/g;
/** Where a request begins. */
const CUT_OFF = /\{\s*"(?:use_tools|tool)"\s*:/;
/** A tag that a model calls a tool with elsewhere, or that stands where one was to be. */
const CALL = /<[\s/]*(?:\w+:)?(?:invoke(?![a-z])|function(?:_calls?)?(?=[\s=>])|tool_(?:use|calls?)(?=[\s=>])|use_tools?(?=[\s=>]))/;
/** The same, or one that stands in such a call. By itself that can be anything. */
const TAG = new RegExp(`${CALL.source}|<[\\s/]*(?:\\w+:)?(?:parameter(?=[\\s=>])|parallel(?=>))`);
/** A text without its blocks of code. What stands in one is what the text is about. */
const outOfBlocks = (text: string): string => text.replace(/```[^]*?(?:```|$)/g, "");
/** Whether a line of a text begins with such a tag, outside of any block of code. `aCall` asks for one that is a call by itself. */
export const setsOutInTags = (text: string, aCall = false): boolean => new RegExp(`^[ \\t]*(?:${(aCall ? CALL : TAG).source})`, "m").test(outOfBlocks(text));
/** What a text says after the last of such tags. Words before one most often announce what was to come in it. */
export const afterTags = (text: string): string => text.split(new RegExp(`(?:${TAG.source})[^>\\n]*>?`)).at(-1)?.trim() ?? "";
/** How many places in one reply are looked at for a request. A model that has lost its way writes the same one dozens of times. */
const PLACES = 40;

const isObject = (value: unknown): value is Asked => typeof value === "object" && value !== null && !Array.isArray(value);

/** What a call gives the tool, where it is an object, or the text of one. */
function givenIn(value: unknown): Asked | undefined {
  if (typeof value !== "string") return isObject(value) ? value : undefined;
  const read = extractJson(value);
  return read.ok && isObject(read.value) ? read.value : undefined;
}

/** The one tool that is itself given arguments by that name, for the tool of a connected server. */
const GIVEN_ARGUMENTS = "mcp";

/** One request, as it is written here. Many services have a call name its tool in `name`, and put all it is given in `arguments`. */
function requestIn(value: unknown, tools: ReadonlySet<string>): Asked | undefined {
  if (!isObject(value)) return undefined;
  const { tool, name, ...rest } = value;
  if (typeof tool === "string") {
    const given = tool === GIVEN_ARGUMENTS || Object.keys(value).length !== 2 ? undefined : givenIn(value["arguments"]);
    return given === undefined ? value : { tool, ...given };
  }
  if (typeof name !== "string" || !tools.has(name)) return undefined;
  const given = givenIn(rest["arguments"] ?? rest["parameters"] ?? rest["input"]);
  return given === undefined ? undefined : { tool: name, ...given };
}

/**
 * The requests that a value holds, where it is one for the tools. No artifact has a use_tools or tool key, or is named
 * after a tool. One request may stand bare or outside a list, and a list bare.
 */
function heldBy(value: unknown, tools: ReadonlySet<string>): unknown[] | undefined {
  if (isObject(value) && "use_tools" in value) {
    const { use_tools: list } = value;
    return (Array.isArray(list) ? list : [list]).map((one: unknown) => requestIn(one, tools) ?? one);
  }
  const each = (Array.isArray(value) ? value : [value]).map((one) => requestIn(one, tools));
  return each.length > 0 && each.every((one) => one !== undefined) ? each : undefined;
}

/** The object or list that starts at `from`, up to the bracket that closes it. */
function valueAt(text: string, from: number): string | undefined {
  const token = /"[^"\\]*(?:\\[^][^"\\]*)*"?|[[\]{}]/g;
  token.lastIndex = from;
  let open = 0;
  for (let found = token.exec(text); found !== null; found = token.exec(text)) {
    if (found[0] === "{" || found[0] === "[") open += 1;
    else if (found[0] === "}" || found[0] === "]") open -= 1;
    if (open === 0) return text.slice(from, token.lastIndex);
  }
  return undefined;
}

/** How much of a request that cannot be read is compared with the others, to tell one that is there twice. */
const START = 60;

/** Requests written as they should be, with something else around them or after them: the first list there is, or the ones that stand by themselves. */
function amongOthers(text: string, tools: ReadonlySet<string>): AskedFor {
  const bare = new Map<string, unknown>();
  const lost = new Set<string>();
  let past = 0;
  for (const { index, 0: start, 1: key } of [...text.matchAll(REQUESTS)].slice(0, PLACES)) {
    if (index < past) continue;
    const isList = key === undefined;
    const value = valueAt(text, isList ? index + start.length : index);
    const read = value === undefined ? undefined : extractJson(isList ? `{"use_tools": ${value}}` : value);
    const held = read?.ok === true ? heldBy(read.value, tools) : undefined;
    if (value === undefined || held === undefined || held.length === 0) {
      // One that names its tool and cannot be read was meant to be run. What stands in a list that cannot be read is looked at by itself.
      if (key === "tool" && read?.ok !== true) lost.add(text.slice(index, index + START));
      continue;
    }
    // What follows a list is most often the same again, or what the model takes its answer to be.
    if (isList || key === "use_tools") return bare.size > 0 ? { requests: [...bare.values()], lost: lost.size } : { requests: held, lost: 0 };
    for (const one of held) bare.set(JSON.stringify(one), one);
    lost.delete(text.slice(index, index + START));
    past = index + value.length;
  }
  return { requests: [...bare.values()], lost: lost.size };
}

/** What a tag gives for a field, as the field wants it. A model at times gives two lines as one: `[600, 680]`. */
function fieldOf(name: string, given: string): Asked {
  const value = given.replace(/^\n|\n$/g, "");
  if (name === "startLine" || name === "endLine") {
    const [from, to] = [...value.matchAll(/\d+/g)].map(Number);
    return from === undefined ? {} : { [name]: from, ...(name === "startLine" && to !== undefined ? { endLine: to } : {}) };
  }
  if (name === "arguments") {
    const read = extractJson(value);
    return read.ok ? { arguments: read.value } : {};
  }
  return { [name]: name === "caseSensitive" ? value.trim() === "true" : value };
}

/** A call in tags, `<invoke name="search">` or `<function=search>`, and what it is given, `<parameter name="query">total</parameter>` or `<parameter=query>`. */
const CALLS =
  /<\s*(\/?)(?:\w+:)?(?:invoke|function(?=[\s=>]))(?:\s+name)?\s*[=:/]?\s*["']?(\w*)["']?[^>\n]*>?|<\s*(?:\w+:)?parameter(?:\s+name)?\s*=\s*["']?(\w+)["']?[^>\n]*>([\s\S]*?)(?=<\/(?:\w+:)?parameter>|<\s*(?:\w+:)?parameter\b|<\s*\/?(?:\w+:)?(?:invoke|function)\b|$)/g;

/** Requests written in tags, and what models make of that where nobody has told them of any such tags. `tools` are the names there are. */
function inTags(text: string, tools: ReadonlySet<string>): Asked[] {
  const found = new Map<string, Asked>();
  let request: Asked = {};
  const done = (): void => {
    // A command is for the one tool that takes one, whether or not it is named.
    const whole: Asked = request["tool"] === undefined && request["command"] !== undefined && tools.has("run") ? { tool: "run", ...request } : request;
    if (whole["tool"] !== undefined && Object.keys(whole).length > 1) found.set(JSON.stringify(whole), whole);
    request = {};
  };
  const named = (name: string | undefined): boolean => {
    if (name === undefined || !tools.has(name)) return false;
    done();
    request = { tool: name };
    return true;
  };
  for (const { index, 0: tag, 1: closes, 2: called, 3: field, 4: given = "" } of [...text.matchAll(CALLS)].slice(0, PLACES * 4)) {
    if (field === undefined) {
      if (closes === "/" || !named(called)) done();
      else {
        // What it is given may stand in it as JSON.
        const after = /\S/.exec(text.slice(index + tag.length));
        const at = index + tag.length + (after?.index ?? 0);
        const fields = after?.[0] === "{" ? givenIn(valueAt(text, at)) : undefined;
        if (fields !== undefined) request = { ...request, ...fields };
      }
    } else if (field === "tool") {
      if (!named(given.trim())) done();
    } else if (given.trim() !== "" || !named(field)) {
      request = { ...request, ...fieldOf(field, given) };
    }
  }
  done();
  return [...found.values()];
}

/**
 * What a reply asks of the tools: its requests, or "garbled" where it sets out to ask and nobody can tell for what.
 * Undefined where it does not ask, and is meant as the answer. `tools` are the names there are.
 */
export function askedOfTools(text: string, tools: ReadonlySet<string>): AskedFor | "garbled" | undefined {
  const whole = jsonIn(text);
  const at = text.search(ASKING);
  // Words before the request can have braces of their own, and then it is read from where it starts.
  const fromThere = at < 0 ? undefined : extractJson(text.slice(at));
  const held = whole.ok ? heldBy(whole.value, tools) : fromThere?.ok === true ? heldBy(fromThere.value, tools) : undefined;
  // One that was cut off may follow, with no bracket that closes it.
  if (held !== undefined) return { requests: held, lost: CUT_OFF.test(text.slice(text.lastIndexOf("}") + 1)) ? 1 : 0 };
  const tag = text.search(TAG);
  const brace = text.indexOf("{");
  // Tags in the middle of an answer, as in a file that is about them, ask for nothing.
  const isTagged = tag >= 0 && (brace < 0 || tag < brace);
  // An answer in a block of code may stand after a request. It was then written with nothing found out.
  const isBefore = whole.ok && at >= 0 && at < whole.at;
  if (!isTagged && !isBefore && (whole.ok || at < 0)) return undefined;
  const among = whole.ok && !isBefore ? { requests: [], lost: 0 } : amongOthers(text, tools);
  if (among.requests.length > 0) return among;
  // What stands in an answer is what it is about. JSON that a tag closes after is what the call is given.
  const isGiven = /^\s*<\/(?:\w+:)?(?:parameter|invoke|function)>/.test(text.slice(text.lastIndexOf("}") + 1));
  const tagged = isTagged ? inTags(whole.ok && !isGiven ? text.slice(0, whole.at) : text, tools) : [];
  if (tagged.length > 0) return { requests: tagged, lost: 0 };
  // An answer with nothing but what is left of a tag before it is an answer, and so is one that has a slip in its JSON.
  return whole.ok || (at < 0 && brace >= 0) ? undefined : "garbled";
}
