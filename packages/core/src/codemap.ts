/**
 * A map of a project's code: what each file defines, where, and which passages answer a question.
 *
 * A role that works on a project it has never seen has a handful of looks before it must answer. Listing a
 * folder and reading a file whole spends them on finding the place. The map is made by the harness instead,
 * without a model: every source file is read once, and the lines that define something (a function, a class,
 * a type, a method) are kept with their line numbers. From that a role is shown the files nearest to its work
 * and what they define, and can ask where a name is defined and used, what a file holds, and which passages of
 * code answer a question put in plain words.
 *
 * The definitions are found by the shape of a line, one set of shapes for each language. That is not a parser:
 * it misses a definition written in an unusual way and knows nothing of scope. It is what a person skimming a
 * file would see, it needs nothing installed, and it reads a file of any language it has shapes for.
 *
 * Passages are ranked by words, with names taken apart first, so that `formatPace` is found by "format" and by
 * "pace". Where the model service makes embeddings, the best of those are put in order by meaning as well.
 *
 * What is kept of a file is what it defines and how often each word stands in each of its passages, as
 * numbers. Its text stays on the disk and is read again only for the passages that are shown. That is what lets
 * the map hold a project of a hundred megabytes of source in less memory than that, and answer from all of it.
 */
import { closeness, fingerprint, fuse, rankByMeaning, stem, type Embedder } from "./retrieval.js";
import { isSensitivePath, type Workspace } from "./workspace.js";

export type SymbolKind = "function" | "method" | "class" | "type" | "constant" | "module";

/** One thing a file defines. */
export interface CodeSymbol {
  name: string;
  kind: SymbolKind;
  /** The line it is defined on, from 1. */
  line: number;
  /** The defining line, without its body. */
  signature: string;
  /** The class, type or module it is inside of, when it is. */
  within?: string;
}

/**
 * A definition as one line for a role to read: its own line, with what it sits inside of said first where the
 * line does not say so itself. A method in Go names what it belongs to; one in a class does not.
 */
export function symbolLine(symbol: CodeSymbol): string {
  return `${symbol.within === undefined || /^func\s*\(/.test(symbol.signature) ? "" : `(${symbol.within}) `}${symbol.signature}`;
}

/** A stretch of a file that says one thing: a definition with its body, or a run of lines in a file that defines nothing. */
export interface CodePassage {
  path: string;
  from: number;
  to: number;
  /** What the passage defines, when it is a definition, or what it is a later part of. */
  symbol?: string;
  /** True for a later part of a definition too long to be one passage. */
  continues?: boolean;
  /** Its first line: the signature of what it defines, or the line it starts on. */
  head: string;
  text: string;
}

export interface CodeHit extends CodePassage {
  by: "words" | "meaning" | "both";
}

const SIGNATURE_CHARS = 160;
/** How large a file of source may be and still be read. One past this was written by a tool, and nobody works in it by hand. */
const SOURCE_BYTES = 2_000_000;
/** How large any other file may be: what configures and documents a project is not that long, and data says little. */
const PROSE_BYTES = 300_000;
/**
 * How much is read in all, and how many files. A project past either is mapped as far as that goes, its source
 * before what configures and documents it, and says so.
 */
const MAP_BYTES = 160_000_000;
const MAP_FILES = 20_000;
/** How many files of a project are looked through for ones to map. */
const LISTED = 40_000;
/** How long the map takes the files to be as it last saw them, when nothing it knows of has changed them. */
const FRESH_MS = 5_000;
/** How many files are read to find the lines that use a name. */
const LOOKUP_FILES = 80;
/** How long a passage may be. A definition longer than this is one passage for its start, and the rest in pieces. */
const PASSAGE_LINES = 60;
const PASSAGE_CHARS = 2_400;
/** How many of the passages found by words are put in order by meaning. Each one not seen before is embedded once. */
const MEANING_POOL = 48;
const EMBED_BATCH = 16;
const EMBED_CHARS = 1_200;
/** How many passages' embeddings a run keeps. */
const VECTORS_KEPT = 4_000;

type Language = "js" | "python" | "go" | "rust" | "jvm" | "csharp" | "ruby" | "php" | "elixir" | "swift";

const LANGUAGE: Record<string, Language> = {
  js: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", mts: "js", cts: "js", vue: "js", svelte: "js",
  py: "python", pyi: "python",
  go: "go",
  rs: "rust",
  java: "jvm", kt: "jvm", kts: "jvm", scala: "jvm", groovy: "jvm",
  cs: "csharp",
  rb: "ruby", rake: "ruby",
  php: "php",
  ex: "elixir", exs: "elixir",
  swift: "swift",
};

/** Source in a language the map has no shapes for. It defines nothing as far as the map can tell, and its passages are found all the same. */
const OTHER_SOURCE = new Set(["c", "h", "cc", "cpp", "hpp", "m", "lua", "dart", "r", "pl", "zig", "tf", "sh", "sql", "graphql", "proto", "html", "css", "scss"]);
/** Files a question about code may be answered from though they are no code: what configures and documents a project. */
const PROSE = new Set(["md", "mdx", "txt", "rst", "json", "yaml", "yml", "toml", "ini", "cfg"]);
const NAMED_SOURCE = /(^|\/)(Makefile|Dockerfile|Rakefile|Gemfile)$/;

const extension = (path: string): string => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
};

/** Whether a file is one the map reads at all. */
export function isMapped(path: string): boolean {
  const ext = extension(path);
  if (/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|uv\.lock|composer\.lock|Gemfile\.lock|go\.sum)$/.test(path) || /\.min\.(js|css)$/.test(path) || /\.(map|snap)$/.test(path)) return false;
  return ext in LANGUAGE || OTHER_SOURCE.has(ext) || PROSE.has(ext) || NAMED_SOURCE.test(path);
}

/** Whether a file the map reads is source, and not what configures or documents the project. */
const isSource = (path: string): boolean => !PROSE.has(extension(path));

const clip = (line: string): string => {
  const flat = line.trim().replace(/\s+/g, " ").replace(/\s*[{:]\s*$/, "").replace(/\s*=>\s*$/, " =>").replace(/\s*=\s*$/, "");
  return flat.length > SIGNATURE_CHARS ? `${flat.slice(0, SIGNATURE_CHARS - 1)}…` : flat;
};
/**
 * A piece cut out of a file's text keeps the whole text in memory for as long as the piece is kept. This is the
 * same piece as a text of its own, for what the map holds on to after the file has been read.
 */
const own = (piece: string): string => Buffer.from(piece, "utf8").toString("utf8");
const indentOf = (line: string): number => (/^[ \t]*/.exec(line)?.[0] ?? "").replace(/\t/g, "    ").length;

/** Words that open a statement and are no name. They are told apart only where a shape has no word of its own, such as a method in a class. */
const NOT_A_NAME = new Set(["if", "for", "while", "switch", "catch", "return", "else", "do", "try", "function", "typeof", "await", "throw", "case", "yield", "super", "using", "lock", "foreach", "synchronized", "sizeof", "fixed", "checked", "unchecked"]);

interface Shape {
  kind: SymbolKind;
  /** Matched against a line. The name is the group called `name`. */
  at: RegExp;
  /** Only where the line sits inside a class, type or module. */
  member?: boolean;
  /** A line that opens something other definitions sit inside of. */
  opens?: boolean;
}

const SHAPES: Record<Language, Shape[]> = {
  js: [
    { kind: "class", at: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+(?<name>[A-Za-z_$][\w$]*)/, opens: true },
    { kind: "type", at: /^\s*(?:export\s+)?(?:declare\s+)?(?:interface|type|enum|namespace)\s+(?<name>[A-Za-z_$][\w$]*)/ },
    { kind: "function", at: /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*(?<name>[A-Za-z_$][\w$]*)\s*[<(]/ },
    { kind: "function", at: /^\s*(?:export\s+)?(?:const|let|var)\s+(?<name>[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>|<[^>]+>\s*\()/ },
    { kind: "constant", at: /^export\s+(?:const|let|var)\s+(?<name>[A-Za-z_$][\w$]*)/ },
    { kind: "method", member: true, at: /^\s+(?:(?:public|private|protected|static|async|override|readonly|abstract|get|set)\s+)*\*?\s*(?<name>#?[A-Za-z_$][\w$]*)\s*(?:<[^>(]*>)?\s*\([^)]*\)?\s*(?::\s*[^{;]+)?\s*\{?\s*$/ },
  ],
  python: [
    { kind: "class", at: /^\s*class\s+(?<name>[A-Za-z_]\w*)/, opens: true },
    { kind: "function", at: /^\s*(?:async\s+)?def\s+(?<name>[A-Za-z_]\w*)\s*\(/ },
    { kind: "constant", at: /^(?<name>[A-Z][A-Z0-9_]{2,})\s*(?::[^=]+)?=\s*\S/ },
  ],
  go: [
    { kind: "method", at: /^func\s+\(\s*\w*\s*\*?(?<within>[A-Za-z_]\w*)(?:\[[^\]]*\])?\s*\)\s+(?<name>[A-Za-z_]\w*)\s*[[(]/ },
    { kind: "function", at: /^func\s+(?<name>[A-Za-z_]\w*)\s*[[(]/ },
    { kind: "type", at: /^type\s+(?<name>[A-Za-z_]\w*)\b/ },
    { kind: "type", at: /^\t(?<name>[A-Z]\w*)\s+(?:struct|interface)\s*\{/ },
    { kind: "constant", at: /^(?:const|var)\s+(?<name>[A-Z]\w*)\b/ },
  ],
  rust: [
    { kind: "type", at: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?(?:struct|enum|trait|union|type)\s+(?<name>[A-Za-z_]\w*)/, opens: true },
    { kind: "module", at: /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(?<name>[A-Za-z_]\w*)\s*\{/, opens: true },
    { kind: "class", at: /^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[\w:<>, ']+\s+for\s+)?(?<name>[A-Za-z_][\w:]*)/, opens: true },
    { kind: "function", at: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+(?<name>[A-Za-z_]\w*)/ },
    { kind: "constant", at: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+(?:mut\s+)?(?<name>[A-Z][A-Z0-9_]*)\s*:/ },
    { kind: "function", at: /^\s*macro_rules!\s+(?<name>[A-Za-z_]\w*)/ },
  ],
  jvm: [
    { kind: "class", at: /^\s*(?:(?:public|private|protected|internal|abstract|final|static|sealed|data|open|inner|enum|annotation|value|case|implicit)\s+)*(?:class|interface|enum|record|object|trait)\s+(?<name>[A-Za-z_]\w*)/, opens: true },
    { kind: "function", at: /^\s*(?:(?:public|private|protected|internal|override|open|abstract|final|suspend|inline|operator|infix|tailrec|external)\s+)*(?:fun|def)\s+(?:<[^>]+>\s*)?(?:[\w.<>?, ]+\.)?(?<name>[A-Za-z_]\w*)\s*[(\[]/ },
    { kind: "method", member: true, at: /^\s+(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|static|final|abstract|synchronized|native|default|strictfp)\s+)+(?:<[^>]+>\s+)?(?:[\w.<>\[\]?, ]+\s+)?(?<name>[A-Za-z_]\w*)\s*\([^;]*$/ },
  ],
  csharp: [
    { kind: "module", at: /^\s*namespace\s+(?<name>[A-Za-z_][\w.]*)\s*\{?\s*$/, opens: true },
    { kind: "class", at: /^\s*(?:(?:public|private|protected|internal|abstract|sealed|static|partial|readonly|ref|unsafe)\s+)*(?:class|interface|struct|enum|record)\s+(?<name>[A-Za-z_]\w*)/, opens: true },
    { kind: "method", member: true, at: /^\s+(?:(?:public|private|protected|internal|static|virtual|override|abstract|async|sealed|extern|new|unsafe|partial)\s+)+(?:[\w.<>\[\]?, ]+\s+)?(?<name>[A-Za-z_]\w*)\s*(?:<[^>]+>)?\s*\([^;]*$/ },
  ],
  ruby: [
    { kind: "class", at: /^\s*(?:class|module)\s+(?<name>[A-Z][\w:]*)/, opens: true },
    { kind: "function", at: /^\s*def\s+(?:self\.)?(?<name>[A-Za-z_]\w*[?!=]?)/ },
    { kind: "constant", at: /^\s*(?<name>[A-Z][A-Z0-9_]{2,})\s*=\s*\S/ },
  ],
  php: [
    { kind: "class", at: /^\s*(?:(?:abstract|final|readonly)\s+)*(?:class|interface|trait|enum)\s+(?<name>[A-Za-z_]\w*)/, opens: true },
    { kind: "function", at: /^\s*(?:(?:public|protected|private|static|abstract|final)\s+)*function\s+&?\s*(?<name>[A-Za-z_]\w*)\s*\(/ },
    { kind: "constant", at: /^\s*(?:(?:public|protected|private|final)\s+)*const\s+(?:\w+\s+)?(?<name>[A-Z][A-Z0-9_]*)\s*=/ },
  ],
  elixir: [
    { kind: "module", at: /^\s*defmodule\s+(?<name>[A-Z][\w.]*)/, opens: true },
    { kind: "function", at: /^\s*(?:def|defp|defmacro|defmacrop)\s+(?<name>[a-z_]\w*[?!]?)/ },
  ],
  swift: [
    { kind: "class", at: /^\s*(?:(?:public|private|fileprivate|internal|open|final|indirect)\s+)*(?:class|struct|enum|protocol|extension|actor)\s+(?<name>[A-Za-z_]\w*)/, opens: true },
    { kind: "function", at: /^\s*(?:(?:public|private|fileprivate|internal|open|final|static|class|override|mutating|nonisolated|@\w+)\s+)*func\s+(?<name>[A-Za-z_]\w*)\s*[<(]/ },
  ],
};

/**
 * What a file defines, in the order it defines it. A file in a language the map has no shapes for defines
 * nothing as far as the map can tell.
 */
export function outlineOf(path: string, text: string): CodeSymbol[] {
  const language = LANGUAGE[extension(path)];
  if (language === undefined) return [];
  const shapes = SHAPES[language];
  const hashComments = language === "python" || language === "ruby" || language === "elixir" || language === "php";
  const out: CodeSymbol[] = [];
  // What the lines being read sit inside of: how far in each opener stood, and how far in its members stand.
  const inside: { name: string; indent: number; members?: number }[] = [];
  let comment = false;
  for (const [index, line] of text.split("\n").entries()) {
    if (line.length > 400) continue;
    const trimmed = line.trim();
    if (trimmed === "") continue;
    // A block comment is skimmed past: a sentence in it can have the shape of a definition.
    if (comment) {
      if (trimmed.includes("*/")) comment = false;
      continue;
    }
    if (trimmed.startsWith("/*") && !trimmed.includes("*/")) {
      comment = true;
      continue;
    }
    if (/^(\/\/|\*|<!--)/.test(trimmed) || (hashComments && trimmed.startsWith("#") && !trimmed.startsWith("#["))) continue;
    // A brace on a line of its own opens what the line before it named, and says nothing of how far in things stand.
    if (trimmed === "{") continue;
    const indent = indentOf(line);
    while (inside.length > 0 && indent <= (inside.at(-1) as { indent: number }).indent) inside.pop();
    const holder = inside.at(-1);
    // The first line inside something says how far in its members stand. Anything further in is a body.
    if (holder !== undefined && holder.members === undefined) holder.members = indent;
    const level = holder === undefined ? 0 : (holder.members as number);
    if (indent !== level) continue;
    for (const shape of shapes) {
      if (shape.member === true && holder === undefined) continue;
      const found = shape.at.exec(line);
      const name = found?.groups?.["name"];
      if (found === null || name === undefined || (shape.member === true && NOT_A_NAME.has(name))) continue;
      const within = found.groups?.["within"] ?? holder?.name;
      // Inside something, a function is that thing's method.
      const kind = shape.kind === "function" && within !== undefined ? "method" : shape.kind;
      const named = own(name);
      const holding = within === undefined ? undefined : within === holder?.name ? holder.name : own(within);
      out.push({ name: named, kind, line: index + 1, signature: own(clip(line)), ...(holding === undefined ? {} : { within: holding }) });
      if (shape.opens === true) inside.push({ name: named, indent });
      break;
    }
  }
  return out;
}

/** Words too common in code to say what a passage is about. */
const CODE_COMMON = new Set(
  ("the and for are not you all any can has have this that with from they will there their what which when who why how its also use used using " +
    "const let var function return if else new class import export default from async await true false null undefined void type interface public private " +
    "protected static final def self none pass func package struct fn pub impl mut use mod crate string int bool number float double char byte object " +
    "str err error nil try catch throw throws end do then begin require include extends implements super get set is in of as to at by on or it be we an a i").split(" "),
);

const WORD = /[A-Za-z_][A-Za-z0-9_]*|[0-9]+/g;

/** The words in one name or number as it stands in a text: its parts, and the whole name when it has more than one. */
function termsOfWord(raw: string): string[] {
  const parts = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_]+/)
    .filter((part) => part !== "");
  const out: string[] = [];
  const whole = raw.toLowerCase().replaceAll("_", "");
  if (parts.length > 1 && whole.length >= 3) out.push(whole);
  for (const part of parts) {
    const word = part.toLowerCase();
    if (word.length < 2 || CODE_COMMON.has(word)) continue;
    out.push(stem(word));
  }
  return out;
}

/**
 * The words of code or of a question, with names taken apart: `formatPace`, `format_pace` and `FORMAT-PACE`
 * each give "format" and "pace", and the whole name as well, so that a question that uses the name finds it.
 */
export function codeTerms(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.match(WORD) ?? []) out.push(...termsOfWord(raw));
  return out;
}

/** A word as a number. Two words in a few hundred thousand share one, which moves a ranking by nothing that shows. */
function idOf(term: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < term.length; i++) {
    hash ^= term.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Code says the same names over and over, so what a name comes apart into is worked out once. */
const KNOWN = new Map<string, readonly number[]>();
function idsOf(raw: string): readonly number[] {
  let ids = KNOWN.get(raw);
  if (ids === undefined) {
    ids = termsOfWord(raw).map(idOf);
    if (KNOWN.size >= 200_000) KNOWN.clear();
    KNOWN.set(own(raw), ids);
  }
  return ids;
}

interface Scored {
  index: number;
  score: number;
}

/**
 * The words of a text, counted, as numbers: each word once, in order, with how often it stands, and how many
 * words there are in all. A file's words are kept this way for as long as the file stays as it is.
 */
export interface Counted {
  ids: Uint32Array;
  counts: Uint16Array;
  length: number;
}

/** Add the words of a text to a tally, each counted `times` over. Says how many were added. */
function tally(text: string, times: number, into: Map<number, number>): number {
  let added = 0;
  for (const raw of text.match(WORD) ?? []) {
    for (const id of idsOf(raw)) {
      into.set(id, (into.get(id) ?? 0) + times);
      added += times;
    }
  }
  return added;
}

function pack(tallied: ReadonlyMap<number, number>, length: number): Counted {
  const ids = Uint32Array.from(tallied.keys()).sort();
  const counts = new Uint16Array(ids.length);
  for (let i = 0; i < ids.length; i++) counts[i] = Math.min(65_535, tallied.get(ids[i] as number) as number);
  return { ids, counts, length };
}

/** Count the words of a text. `head` is what names the text, and counts three times. */
export function countTerms(head: string, body: string): Counted {
  const tallied = new Map<number, number>();
  const said = tally(body, 1, tallied);
  return pack(tallied, said + tally(head, 3, tallied));
}

/** Where a word stands among numbers in order, between two places, or -1. */
function placeOf(ids: Uint32Array, id: number, from: number, to: number): number {
  let low = from;
  let high = to - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const at = ids[middle] as number;
    if (at === id) return middle;
    if (at < id) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}

/** How often a word stands in a text. */
function timesIn(text: Counted, id: number): number {
  const at = placeOf(text.ids, id, 0, text.ids.length);
  return at < 0 ? 0 : (text.counts[at] as number);
}

/** The words a question asks for, each once. */
const wantedIn = (question: string): number[] => [...new Set(codeTerms(question))].slice(0, 60).map(idOf);

/** What each wanted word counts for among these texts: one that few of them hold counts for more. */
function weigh(docs: readonly Counted[], wanted: readonly number[]): Map<number, number> {
  const weight = new Map<number, number>();
  for (const id of wanted) {
    let holding = 0;
    for (const doc of docs) if (timesIn(doc, id) > 0) holding += 1;
    weight.set(id, Math.log(1 + (docs.length - holding + 0.5) / (holding + 0.5)));
  }
  return weight;
}

/** What a word that stands `tf` times in a text counts toward the text's place (BM25), for a text `long` times the usual length. */
const gain = (weight: number, tf: number, long: number): number => (weight * tf * 2.4) / (tf + 1.4 * (0.25 + 0.75 * long));

/**
 * Rank texts against a question by the words they share, the way search engines do (BM25): a word that few of
 * the texts hold counts for more, and a long text is not ahead for being long.
 */
export function rankCode(docs: readonly Counted[], question: string): Scored[] {
  const wanted = wantedIn(question);
  if (wanted.length === 0 || docs.length === 0) return [];
  const weight = weigh(docs, wanted);
  const mean = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length || 1;
  const found: Scored[] = [];
  for (const [index, doc] of docs.entries()) {
    let score = 0;
    for (const id of wanted) {
      const tf = timesIn(doc, id);
      if (tf > 0) score += gain(weight.get(id) as number, tf, doc.length / mean);
    }
    if (score > 0) found.push({ index, score });
  }
  return found.sort((a, b) => b.score - a.score || a.index - b.index);
}

/**
 * Whether a file is a test of the code, by where it stands or what it is called. A question about how
 * something works is answered from the code before its tests, which say its words more often than it does.
 */
const TEST_FILE =
  /(^|\/)(tests?|__tests__|specs?|testdata|fixtures|e2e)\/|(^|\/)(test_[^/]*\.py|conftest\.py|[^/]*_test\.(go|py|rb|rs|exs|dart|c|cc|cpp)|[^/]*_tests?\.rs|tests\.rs|[^/]*\.(test|spec)\.[cm]?[jt]sx?|[^/]*_spec\.rb|[^/]*(Test|Tests|Spec|IT)\.(java|kt|scala|groovy|cs|swift|php))$/;
const ASKS_OF_TESTS = /\b(tests?|tested|testing|specs?|fixtures?)\b/i;
/**
 * What a passage of a test counts for beside one of the code, what a passage of what configures or documents
 * the project does, and what a file's opening lines count for beside what it defines.
 */
const TEST_COUNTS = 0.6;
const PROSE_COUNTS = 0.6;
const OPENING_COUNTS = 0.5;
/** A passage shorter than this part of the usual length is weighed as if it were this long: a line or two that says a word is not the place to look. */
const SHORT = 0.5;
/** How many passages of one file are shown for one question. */
const OF_ONE_FILE = 3;

/** Cut a file into passages: each definition with what follows it up to the next, and whatever stands before the first. */
export function codePassages(path: string, text: string, symbols: readonly CodeSymbol[]): CodePassage[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length === 0) return [];
  const out: CodePassage[] = [];
  const add = (from: number, to: number, symbol?: CodeSymbol): void => {
    // A long stretch is cut into pieces, so that no passage is more than a screen or two.
    for (let start = from; start <= to; start += PASSAGE_LINES) {
      const end = Math.min(to, start + PASSAGE_LINES - 1);
      const body = lines.slice(start - 1, end).join("\n").slice(0, PASSAGE_CHARS);
      if (body.trim() === "") continue;
      const first = start === from;
      const named = symbol === undefined ? {} : { symbol: symbol.within === undefined ? symbol.name : `${symbol.within}.${symbol.name}`, ...(first ? {} : { continues: true }) };
      out.push({ path, from: start, to: end, ...named, head: first && symbol !== undefined ? symbol.signature : clip(lines[start - 1] ?? ""), text: body });
    }
  };
  // The places a passage starts: every definition, but for a constant a line or two after the one before it,
  // which is one of a run of them. The line that opens a class and its first member right under it are one
  // passage, which is the member's.
  const starts: { from: number; symbol: CodeSymbol }[] = [];
  for (const [i, symbol] of symbols.entries()) {
    const before = symbols[i - 1];
    const last = starts.at(-1);
    if (before !== undefined && last !== undefined && symbol.line - before.line <= 2) {
      if (symbol.kind === "constant") continue;
      if (last.symbol === before && symbol.within === before.name) {
        last.symbol = symbol;
        continue;
      }
    }
    starts.push({ from: symbol.line, symbol });
  }
  const earliest = starts[0];
  if (earliest === undefined) {
    add(1, lines.length);
    return out;
  }
  if (earliest.from > 1) add(1, earliest.from - 1);
  for (const [i, start] of starts.entries()) add(start.from, i + 1 < starts.length ? (starts[i + 1] as { from: number }).from - 1 : lines.length, start.symbol);
  return out;
}

interface Mapped {
  stamp: string;
  lines: number;
  symbols: CodeSymbol[];
  /** Whether the file is a test of the code, and whether it is code at all. */
  test: boolean;
  source: boolean;
  /** Every word of the file, counted, with its path and the names it defines counted as what names it. */
  words: Counted;
  /** Its passages: the line each starts on, how many words each has, and all their words together. */
  from: Uint32Array;
  length: Uint32Array;
  total: number;
  /** Each passage's words end to end, as `words` holds the file's: passage `i` has those from `start[i]` up to `start[i + 1]`. */
  start: Uint32Array;
  ids: Uint32Array;
  counts: Uint8Array;
  /** Whether the first passage is what stands before the file's first definition. */
  opening: boolean;
  /** Which passages are tests kept in a file of code, as Rust keeps them: in a module called tests. */
  tests: Uint8Array;
}

/** What the map keeps of one file, out of its text. */
function mapFile(path: string, text: string, stamp: string): Mapped {
  const symbols = outlineOf(path, text);
  const passages = codePassages(path, text, symbols);
  const whole = new Map<number, number>();
  let said = 0;
  const tables: Counted[] = [];
  for (const passage of passages) {
    const tallied = new Map<number, number>();
    const body = tally(passage.text, 1, tallied);
    for (const [id, times] of tallied) whole.set(id, (whole.get(id) ?? 0) + times);
    said += body;
    // What names a passage is what it defines and its first line. Where it stands is shared by the whole file, and counts once.
    tables.push(pack(tallied, body + tally(path, 1, tallied) + tally(`${passage.symbol ?? ""} ${passage.head}`, 3, tallied)));
  }
  const words = pack(whole, said + tally(`${path} ${symbols.map((symbol) => symbol.name).join(" ")}`, 3, whole));
  const start = new Uint32Array(tables.length + 1);
  let size = 0;
  for (const [i, table] of tables.entries()) {
    start[i] = size;
    size += table.ids.length;
  }
  start[tables.length] = size;
  const ids = new Uint32Array(size);
  const counts = new Uint8Array(size);
  for (const [i, table] of tables.entries()) {
    ids.set(table.ids, start[i]);
    for (let at = 0; at < table.ids.length; at++) counts[(start[i] as number) + at] = Math.min(255, table.counts[at] as number);
  }
  const length = Uint32Array.from(tables, (table) => table.length);
  return {
    stamp,
    lines: linesOf(text),
    symbols,
    test: TEST_FILE.test(path),
    source: isSource(path),
    words,
    from: Uint32Array.from(passages, (passage) => passage.from),
    length,
    total: length.reduce((sum, n) => sum + n, 0),
    start,
    ids,
    counts,
    opening: symbols.length > 0 && passages[0] !== undefined && passages[0].symbol === undefined && passages[0].from === 1,
    tests: Uint8Array.from(passages, (passage) => (/^tests?\./.test(passage.symbol ?? "") ? 1 : 0)),
  };
}

/**
 * One passage of a file says where to look. A second has its turn only once the others have had theirs, and
 * past a few of one file the rest are left out: its outline says more than they would.
 */
function spread<T extends { path: string }>(ranked: readonly T[]): T[] {
  const seen = new Map<string, number>();
  const first: T[] = [];
  const rest: T[] = [];
  for (const one of ranked) {
    const shown = seen.get(one.path) ?? 0;
    seen.set(one.path, shown + 1);
    if (shown === 0) first.push(one);
    else if (shown < OF_ONE_FILE) rest.push(one);
  }
  return [...first, ...rest];
}

function unit(vector: readonly number[]): Float32Array {
  let size = 0;
  for (const x of vector) size += x * x;
  size = Math.sqrt(size) || 1;
  return Float32Array.from(vector, (x) => x / size);
}

const linesOf = (text: string): number => text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

export interface CodeMapStatus {
  /** Files read, and definitions found in them. */
  files: number;
  symbols: number;
  /** True when the project is larger than the map reads, so that part of it is not on the map. */
  partial: boolean;
  /** Whether passages are put in order by meaning as well as by words. Known once it has been tried. */
  meaning: boolean;
}

export interface CodeMapOptions {
  embedder?: Embedder | undefined;
  /** How many files the map holds and how many bytes of them, where that is to be less than it can. */
  limits?: { files?: number; bytes?: number };
}

/** Where a name is defined, the lines that use it, and how much more there is that was not shown or not read. */
export interface CodeLookUp {
  defined: { path: string; symbol: CodeSymbol }[];
  used: { path: string; line: number; text: string }[];
  /** Lines that use the name and are not among `used`, in the files that were read. */
  more: number;
  /** Files that hold the name and were not read, because enough others did. */
  unread: number;
}

/**
 * The map of the code in one workspace. It reads every file once, and a file again when it has changed, so
 * what it says is what the files hold now, whoever wrote them last.
 */
export class CodeMap {
  /** What is kept of each file, the source in the order of its paths and then what documents the project. */
  private files = new Map<string, Mapped>();
  private partial = false;
  private readonly vectors = new Map<string, Float32Array>();
  private meaning: boolean | undefined;
  private looking: Promise<void> | undefined;
  /** When the files were last looked at, and how many changes the workspace had made by then. */
  private lookedAt: number | undefined;
  private seen = -1;

  constructor(
    private readonly workspace: Workspace,
    private readonly options: CodeMapOptions = {},
  ) {}

  status(): CodeMapStatus {
    let symbols = 0;
    for (const file of this.files.values()) symbols += file.symbols.length;
    return { files: this.files.size, symbols, partial: this.partial, meaning: this.meaning === true };
  }

  /**
   * Bring the map up to date with the files as they are. A look goes through every file's size and date, so it
   * is made when the workspace has written or run something since the last one, and otherwise only every few
   * seconds, for what changed the files without the workspace knowing. One look at a time: several roles work
   * at once.
   */
  async refresh(): Promise<void> {
    for (;;) {
      if (this.looking !== undefined) {
        await this.looking;
        continue;
      }
      if (this.lookedAt !== undefined && this.seen === this.workspace.changes && Date.now() - this.lookedAt < FRESH_MS) return;
      const seen = this.workspace.changes;
      // A look that failed leaves the map as it was, and the next one who asks looks again.
      this.looking = this.look()
        .then(
          () => {
            this.seen = seen;
            this.lookedAt = Date.now();
          },
          () => undefined,
        )
        .finally(() => {
          this.looking = undefined;
        });
      await this.looking;
      return;
    }
  }

  private async look(): Promise<void> {
    const most = { files: this.options.limits?.files ?? MAP_FILES, bytes: this.options.limits?.bytes ?? MAP_BYTES };
    const listed = await this.workspace.list(LISTED + 1);
    let partial = listed.length > LISTED;
    const paths = listed.slice(0, LISTED).filter((path) => isMapped(path) && !isSensitivePath(path));
    const stats: ({ size: number; mtimeMs: number } | undefined)[] = [];
    for (let at = 0; at < paths.length; at += 64) stats.push(...(await Promise.all(paths.slice(at, at + 64).map((path) => this.workspace.stat(path)))));
    // Source first. Where a project is too large for all of it, what configures and documents it is what is left out.
    const chosen = new Map<string, string>();
    let bytes = 0;
    let full = false;
    for (const source of [true, false]) {
      for (const [i, path] of paths.entries()) {
        const stat = stats[i];
        // A file past its size is not one the map reads, in a project of any size.
        if (stat === undefined || isSource(path) !== source || stat.size > (source ? SOURCE_BYTES : PROSE_BYTES)) continue;
        full ||= chosen.size >= most.files || bytes + stat.size > most.bytes;
        if (full) {
          partial = true;
          continue;
        }
        bytes += stat.size;
        chosen.set(path, `${stat.size}:${stat.mtimeMs}`);
      }
    }
    // Each file as it was kept, or read again where it has changed. The order is the same whatever came first.
    const files = new Map<string, Mapped>();
    for (const [path, stamp] of chosen) {
      const kept = this.files.get(path);
      if (kept?.stamp === stamp) {
        files.set(path, kept);
        continue;
      }
      const read = await this.workspace.readText(path, SOURCE_BYTES);
      if (!("skipped" in read)) files.set(path, mapFile(path, read.text, stamp));
    }
    this.files = files;
    this.partial = partial;
    // What a large project's names come apart into is not kept once the project has been read.
    if (KNOWN.size > 20_000) KNOWN.clear();
  }

  /** What a file defines, or undefined when the map does not hold the file. */
  async outline(path: string): Promise<{ lines: number; symbols: CodeSymbol[] } | undefined> {
    await this.refresh();
    const file = this.files.get(path);
    return file === undefined ? undefined : { lines: file.lines, symbols: file.symbols };
  }

  /** Where a name is defined, and the lines that use it, in the files `allowed` lets through. */
  async lookUp(name: string, allowed: (path: string) => boolean = () => true): Promise<CodeLookUp> {
    await this.refresh();
    const bare = name.trim().replace(/\(.*$/, "").split(/[.:#]+/).filter((part) => part !== "").at(-1) ?? "";
    const found: CodeLookUp = { defined: [], used: [], more: 0, unread: 0 };
    if (bare === "") return found;
    const word = new RegExp(`(?<![\\w$])${bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`);
    // A file that says the name holds every word the name comes apart into. The others need not be opened.
    const ids = termsOfWord(bare).map(idOf);
    let read = 0;
    for (const [path, file] of this.files) {
      if (!allowed(path)) continue;
      const here = file.symbols.filter((symbol) => symbol.name === bare);
      for (const symbol of here) found.defined.push({ path, symbol });
      if (ids.some((id) => timesIn(file.words, id) === 0)) continue;
      if (read >= LOOKUP_FILES) {
        found.unread += 1;
        continue;
      }
      const text = await this.workspace.readText(path, SOURCE_BYTES);
      if ("skipped" in text) continue;
      read += 1;
      const defining = new Set(here.map((symbol) => symbol.line));
      let inFile = 0;
      for (const [index, line] of text.text.split("\n").entries()) {
        if (defining.has(index + 1) || line.length > 2_000 || !word.test(line)) continue;
        if (found.used.length >= 40 || inFile >= 6) found.more += 1;
        else {
          found.used.push({ path, line: index + 1, text: line.trim().slice(0, 160) });
          inFile += 1;
        }
      }
    }
    return found;
  }

  /**
   * The passages of code that answer a question, best first, from the files `allowed` lets through. Every
   * passage of every one of those files is weighed. Only what is shown is read again from the disk.
   */
  async find(question: string, most = 8, allowed: (path: string) => boolean = () => true, signal?: AbortSignal): Promise<CodeHit[]> {
    await this.refresh();
    const wanted = wantedIn(question);
    if (wanted.length === 0) return [];
    const entries = [...this.files].filter(([path]) => allowed(path));
    // How many passages there are, how long, and how many hold each wanted word: what a word counts for.
    let passages = 0;
    let words = 0;
    const holding = wanted.map(() => 0);
    const holds: { file: number; passage: number; times: number[] }[] = [];
    for (const [index, [, file]] of entries.entries()) {
      passages += file.from.length;
      words += file.total;
      // A file that holds none of the words has no passage that does.
      if (wanted.every((id) => timesIn(file.words, id) === 0)) continue;
      for (let passage = 0; passage < file.from.length; passage++) {
        let times: number[] | undefined;
        for (const [w, id] of wanted.entries()) {
          const at = placeOf(file.ids, id, file.start[passage] as number, file.start[passage + 1] as number);
          if (at < 0) continue;
          times ??= wanted.map(() => 0);
          times[w] = file.counts[at] as number;
          holding[w] = (holding[w] as number) + 1;
        }
        if (times !== undefined) holds.push({ file: index, passage, times });
      }
    }
    if (holds.length === 0) return [];
    const mean = words / passages || 1;
    const weight = holding.map((n) => Math.log(1 + (passages - n + 0.5) / (n + 0.5)));
    const ofTests = ASKS_OF_TESTS.test(question);
    const ranked = holds
      .map(({ file, passage, times }) => {
        const [path, held] = entries[file] as [string, Mapped];
        let score = 0;
        const long = Math.max(SHORT, (held.length[passage] as number) / mean);
        for (const [w, tf] of times.entries()) if (tf > 0) score += gain(weight[w] as number, tf, long);
        // What stands before a file's first definition is mostly what it imports, which names everything and says nothing.
        if (passage === 0 && held.opening) score *= OPENING_COUNTS;
        if ((held.test || held.tests[passage] === 1) && !ofTests) score *= TEST_COUNTS;
        if (!held.source) score *= PROSE_COUNTS;
        return { path, from: held.from[passage] as number, file, passage, score };
      })
      .sort((a, b) => b.score - a.score || a.file - b.file || a.passage - b.passage);
    const pool = ranked.slice(0, MEANING_POOL);
    const meant = this.mayMean() && pool.length >= 6;
    // Put in order by meaning, the whole pool is read. By words alone, only what is shown.
    const read = await this.passagesAt(meant ? pool : spread(pool).slice(0, most));
    if (!meant) return read.map((passage) => ({ ...passage, by: "words" as const }));
    const byMeaning = await this.byMeaning(read, question, signal);
    const merged = byMeaning.length === 0 ? read.map((_, index) => ({ index, by: "words" as const })) : fuse(read.map((_, index) => ({ index, score: 0 })), byMeaning);
    return spread(merged.map(({ index, by }) => ({ ...(read[index] as CodePassage), by }))).slice(0, most);
  }

  /** The passages at these places, read from the files as they are now. One that is no longer there is left out. */
  private async passagesAt(places: readonly { path: string; from: number }[]): Promise<CodePassage[]> {
    const files = new Map<string, Map<number, CodePassage>>();
    for (const { path } of places) {
      if (files.has(path)) continue;
      const file = this.files.get(path);
      const read = file === undefined ? undefined : await this.workspace.readText(path, SOURCE_BYTES);
      files.set(path, new Map(file === undefined || read === undefined || "skipped" in read ? [] : codePassages(path, read.text, file.symbols).map((passage) => [passage.from, passage])));
    }
    return places.map((place) => files.get(place.path)?.get(place.from)).filter((passage): passage is CodePassage => passage !== undefined);
  }

  private mayMean(): boolean {
    const embedder = this.options.embedder;
    return embedder !== undefined && embedder.model !== "" && this.meaning !== false;
  }

  /** The pool ranked by meaning, or nothing where the model service makes no embeddings or would not just now. */
  private async byMeaning(pool: readonly CodePassage[], question: string, signal?: AbortSignal): Promise<Scored[]> {
    const embedder = this.options.embedder;
    if (embedder === undefined || !this.mayMean()) return [];
    const said = (passage: CodePassage): string => `${passage.path}\n${passage.text}`.slice(0, EMBED_CHARS);
    try {
      const missing = pool.filter((passage) => !this.vectors.has(fingerprint(said(passage))));
      for (let at = 0; at < missing.length; at += EMBED_BATCH) {
        const batch = missing.slice(at, at + EMBED_BATCH);
        const made = await embedder.embed(batch.map(said), "passage", signal);
        if (made.length !== batch.length) throw new Error("not one embedding for each passage");
        batch.forEach((passage, i) => this.vectors.set(fingerprint(said(passage)), unit(made[i] as number[])));
      }
      const [asked] = await embedder.embed([question.slice(0, EMBED_CHARS)], "question", signal);
      if (!Array.isArray(asked) || asked.length === 0) throw new Error("no embedding for the question");
      this.meaning = true;
      const about = unit(asked);
      const vectors = pool.map((passage) => this.vectors.get(fingerprint(said(passage))));
      const ranked = rankByMeaning(vectors, about);
      // A run that asks many questions keeps the embeddings of the passages it asked about last.
      while (this.vectors.size > VECTORS_KEPT) this.vectors.delete(this.vectors.keys().next().value as string);
      // Where nothing stands out by meaning, the order by closeness still says more than none.
      return ranked.length > 0 ? ranked : vectors.map((vector, index) => ({ index, score: closeness(vector as Float32Array, about) })).sort((a, b) => b.score - a.score).slice(0, Math.ceil(pool.length / 2));
    } catch (error) {
      if (signal?.aborted === true) throw error;
      // Search by words goes on. Meaning is not tried again in this run: a service that refused once will again.
      this.meaning = false;
      return [];
    }
  }

  /**
   * The part of the map nearest to a piece of work, as text for a role: the files whose words answer `about`,
   * and `first` before them, each with what it defines and on which line. Empty when nothing on the map does.
   */
  async render(about: string, options: { first?: readonly string[]; allowed?: (path: string) => boolean; chars?: number; files?: number } = {}): Promise<string> {
    await this.refresh();
    const allowed = options.allowed ?? (() => true);
    const budget = options.chars ?? 5_000;
    const entries = [...this.files].filter(([path, file]) => allowed(path) && file.symbols.length > 0);
    // The code before its tests, unless the work is about the tests.
    const ofTests = ASKS_OF_TESTS.test(about);
    const ranked = rankCode(entries.map(([, file]) => file.words), about)
      .map((one) => ((entries[one.index] as [string, Mapped])[1].test && !ofTests ? { index: one.index, score: one.score * TEST_COUNTS } : one))
      .sort((a, b) => b.score - a.score || a.index - b.index);
    const best = ranked[0]?.score ?? 0;
    const chosen = [...new Set([...(options.first ?? []).filter((path) => allowed(path) && (this.files.get(path)?.symbols.length ?? 0) > 0), ...ranked.filter((one) => one.score >= best / 4).map((one) => (entries[one.index] as [string, Mapped])[0])])].slice(0, options.files ?? 12);
    const out: string[] = [];
    let used = 0;
    for (const path of chosen) {
      const file = this.files.get(path) as Mapped;
      const width = String(file.symbols.at(-1)?.line ?? 1).length;
      const shown = file.symbols.slice(0, 30).map((symbol) => `  ${String(symbol.line).padStart(width)}  ${symbolLine(symbol)}`);
      const block = [`${path} (${file.lines} lines)`, ...shown, ...(file.symbols.length > shown.length ? [`  and ${file.symbols.length - shown.length} more: ask for its outline`] : [])].join("\n");
      if (used + block.length > budget && out.length > 0) break;
      out.push(block);
      used += block.length;
    }
    return out.join("\n");
  }

  /** The folders of a project too large to list, each with how many files it holds, two levels deep. */
  async folders(most = 40): Promise<string[]> {
    const counts = new Map<string, number>();
    for (const path of await this.workspace.list(20_000)) {
      const parts = path.split("/");
      for (const depth of [1, 2]) {
        if (parts.length <= depth) break;
        const dir = `${parts.slice(0, depth).join("/")}/`;
        counts.set(dir, (counts.get(dir) ?? 0) + 1);
      }
    }
    return [...counts]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, most)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([dir, count]) => `${dir} (${count} ${count === 1 ? "file" : "files"})`);
  }
}
