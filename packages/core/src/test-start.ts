/**
 * What decides which of a project's tests run, and how: the script behind its test command, and what its test runner
 * is told. Work that alters that can pass every test there is by leaving some of them out, and nobody would know. So
 * the harness reads it off the files the work touches, runs the tests once more started as they were, and says what
 * was altered.
 *
 * A file is read for what in it chooses tests, or has one that fails not count, and for nothing else. That alone is put
 * back, and whatever else the work did there stays: a new dependency in a pom.xml, a new file in a Makefile's list of
 * sources, or an alias in a vitest.config.ts is what the code needs, and starts no test another way.
 */
import { testsIn } from "./outdated.js";

/** A file as it was before the work and as the work has it. Null is no file. */
export interface TouchedFile {
  path: string;
  was: string | null;
  now: string | null;
}

/** A file that has the project's tests started another way than before the work. */
export interface StartChange {
  path: string;
  /** What to have in its place to start them as before. Null is no file. */
  back: string | null;
  /** What the work has there. Null is no file. */
  now: string | null;
  /** What was altered in it, in words that go on from its name. */
  said: string;
  /** Set where the command does not go by all of that: the project has a test script of its own, which its owner and its other checks may run. What a run of the command shows says nothing of it. */
  apart?: true;
  /** Set where how many tests are run says nothing of it: another step than one that says how many is altered, or a program that starts them, something that fails is let pass, or what is left out was built before and is still there. */
  uncounted?: true;
  /** Set where that may be to hide a failure: a step is gone, or something that fails is let pass. Where they fail as they were started before, that is what it hides. */
  hides?: true;
}

/** What a test command comes to call: every word of it, and of the scripts and rules it goes through. */
interface Reach {
  words: ReadonlySet<string>;
  /** Whether the command comes to a script or a rule, itself or through another. */
  calls: (name: string) => boolean;
  /** Whether it comes to one that is about tests, by its name or by what it runs, before the work or since. One that builds the code is not. */
  tests: (name: string) => boolean;
  /** What a variable is to what runs tests: words it is given, or the command itself. Undefined for one that it does not go by, as one that says what the code is built of. */
  goesBy: (variable: string) => "words" | "command" | undefined;
  /** Whether what a file lists is not there any more: a package that has another place now, or a file of tests that is gone with what it was of. So it is not left out. */
  gone: (member: string) => boolean;
  /** Whether a file that a step runs is not there any more. */
  isOut: (file: string) => boolean;
}

/** One thing a file says of how tests are started. */
interface Piece {
  said: string;
  /** What it is said under, from the outside in. The same words elsewhere say something else: a folder to test, or one to leave out. */
  under: readonly string[];
  /** The part of the file that is in, such as a section, where only some parts have a say. */
  part?: string;
  /** The list it is in. */
  list?: string;
  /** One of several, such as the packages of a project: one more of them leaves none of the others out. */
  listed?: true;
  /** A step before what runs the tests, or after it, that takes none of them away: a new one is what the code needs. */
  step?: true;
  /** What to show for it where the words do not say it all. */
  shown?: string;
  /** The command that it is, where it is one. */
  runs?: string;
  /** Said of a thing that the file has under a name of its own, such as a task: nothing where that was not there before. */
  own?: true;
  /** Says no more than that such a thing is there. Nobody is told of it. */
  there?: true;
}

/** How a file is read for that, and put back. */
interface Reading {
  pieces: (text: string, reach: Reach) => Piece[];
  /** The file as it is, with all of that as it was. Without an answer it goes back as a whole. */
  back: (was: string, now: string, reach: Reach) => string | undefined;
}

/** A sort of file that has a say in how tests are started. */
interface Kind extends Reading {
  file: RegExp;
  /** What it gives a name to that a command can call, with what that runs. */
  named?: (text: string) => ReadonlyMap<string, string>;
  /** Whether the test command goes by it at all. */
  when?: (reach: Reach) => boolean;
  /** Settings that a runner looks for under several names: they may go by another one in the same folder, and it takes only one. */
  settings?: true;
  /** That it is there at all has a say, whatever it holds: others like it are not read then. A new one is taken away. */
  alone?: string;
  /** Only a new one has a say, by being there. */
  fresh?: true;
  /** A count says nothing of what is altered in it: what it leaves out may be run all the same, as it was built before the work, or it is a program that may do anything. */
  uncounted?: true;
  /** It has objects as JavaScript writes them, and this is what chooses tests in one. */
  objects?: RegExp;
}

// ------------------------------------------------------------------ files read line by line

/** A line of a file with what stands under it: what is indented further, the items of its list, and what closes it. */
interface Line {
  /** Its number, with those that it goes on over, or that belong to it as the decorators of a function do. */
  at: readonly number[];
  said: string;
  /** What it is known by among those beside it, whatever else is altered in it. */
  name: string;
  under: Line[];
}

const COMMENT = /^(?:#|\/\/|;|\*|\/\*|<!--)/;
/** What begins a line that closes what one before it opened. */
const CLOSER = /^(?:[\])}]+|<\/|end(?:if|foreach|function|macro|while|block)?\b)/i;
/** What a line looks like that goes on with another part of what the one before it began, as `else:` does and `} else {`. */
const GOES_ON = /^(?:else|elif|elsif|elseif|except|finally|rescue|ensure|when)\b|^[\])}].*[[{(:](?:\s*(?:\/\/|#).*)?$/i;
const OPENER = /^<(?!\/)[^>]*[^/]>$|\bdo(?:\s*\|[^|]*\|)?$|^(?:def|if|elif|elsif|elseif|else|unless|case|when|begin|rescue|try|except|for|foreach|function|macro|while|with|block)\b/i;
/** How many brackets a text opens and does not close. */
const leftOpen = (text: string): number => (text.match(/[[{(]/g)?.length ?? 0) - (text.match(/[\])}]/g)?.length ?? 0);
/** Whether a line opens something that a later one closes. */
const opens = (said: string): boolean => leftOpen(said) > 0 || OPENER.test(said);

const linesOf = (text: string): string[] => text.split(/\r?\n/);
const indentOf = (line: string): string => /^\s*/.exec(line)?.[0] ?? "";
/** A line without what is around it, and without the comma after it, which says only that more comes. */
const kept = (line: string): string => line.trim().replace(/,(\s*\/\/.*)?$/, "$1");
/** Whether there is anything in a line but a comment, or what closes one before it. */
const says = (line: string): boolean => line !== "" && !COMMENT.test(line) && (!CLOSER.test(line) || GOES_ON.test(line));

const HEADER = /^\s*\[{1,2}\s*[A-Za-z_][^\]]*\]{1,2}\s*(?:[#;].*)?$/;
/** What tells one of several alike from the others: the name it goes by inside. */
const CALLED = /^(?:<(?:artifactId|id|name)>|["']?(?:name|id)["']?\s*[:=]|NAME\s)/;
/** For one of those that a file may have several of, the line it is called by. */
const calledIn = ({ said, under }: Omit<Line, "name">): string[] => (/^(?:<|\{|\[\[|- |add_test\b)/.test(said) ? under.filter((one) => CALLED.test(one.said)).slice(0, 1).map((one) => kept(one.said)) : []);
/** The name of what a line sets or opens, where it has one, or all it says. */
function known(line: Omit<Line, "name">): string {
  const { said } = line;
  const tag = /^<[^<]*>$/.test(said) ? /^<[\w:.-]+/.exec(said) : null;
  const key = tag ?? (HEADER.test(said) ? /^\[+[^\]]*\]+/ : /^["'`]?[\w$.-]+["'`]?(?=\s*[:=](?![=>]))|^add_test\s*\(\s*(?:NAME\s+)?[^\s)]+/i).exec(said);
  return [key?.[0] ?? kept(said), ...calledIn(line)].join(" ");
}

/** Up to which line one goes on: a tag until it is closed, a text between three quotes until those come again, and the decorator of a function until its brackets are closed. */
function goesTo(lines: readonly string[], from: number): number {
  const said = (lines[from] as string).trim();
  if (/^@[\w.]+\(/.test(said)) {
    let open = leftOpen(said);
    let to = from;
    while (open > 0 && to + 1 < lines.length) open += leftOpen(lines[(to += 1)] as string);
    return open > 0 ? from : to;
  }
  const quotes = /"""|'''/.exec(said)?.[0];
  const until = /^<[\w:.-]+(?:\s[^>]*)?$/.test(said) ? ">" : quotes !== undefined && said.split(quotes).length % 2 === 0 ? quotes : undefined;
  const to = until === undefined ? -1 : lines.findIndex((line, n) => n > from && line.includes(until));
  return to === -1 ? from : to;
}

/** A file by what stands under what. In one with sections, as TOML and INI files have them, all that follows a header stands under it. */
const tree =
  (sections: boolean) =>
  (text: string): Line[] => {
    const top: Line[] = [];
    const open: { line: Line; indent: number }[] = [];
    const lines = linesOf(text);
    let ahead: number[] = [];
    for (let n = 0, to = 0; n < lines.length; n = to + 1) {
      to = n;
      const first = (lines[n] as string).trim();
      if (first === "" || COMMENT.test(first)) continue;
      to = goesTo(lines, n);
      const its = lines.slice(n, to + 1);
      // Some have the comma between two things before the second.
      const said = its.map((line) => line.trim()).join(" ").replace(/^,\s*/, "");
      // A text that stands by itself says something of the code, and nothing to it.
      if (/^[a-z]{0,2}(?:"""|''')/i.test(said)) continue;
      const at = [...ahead, ...its.map((_, i) => n + i)];
      ahead = /^@[\w.]+(?:\(.*\))?$/.test(said) ? at : [];
      if (ahead.length > 0) continue;
      const header = sections && HEADER.test(said);
      const indent = header ? -1 : (/^\s*/.exec((lines[n] as string).replaceAll("\t", "    ")) as RegExpExecArray)[0].length;
      for (let last = open.at(-1); last !== undefined && indent <= last.indent; last = open.at(-1)) {
        if (!header && indent === last.indent && (((CLOSER.test(said) || GOES_ON.test(said)) && opens(last.line.said)) || (said.startsWith("- ") && last.line.said.endsWith(":")))) break;
        open.pop();
      }
      const line: Line = { at, said, name: "", under: [] };
      (open.at(-1)?.line.under ?? top).push(line);
      open.push({ line, indent });
    }
    const name = (line: Line): void => {
      line.name = known(line);
      line.under.forEach(name);
    };
    top.forEach(name);
    return top;
  };

/** Lines that have a say in how tests are started, each with all that stands under it. */
interface Say {
  what: RegExp;
  /** Only on such a line, and in what stands under one. */
  inside?: RegExp | ((line: Line) => boolean);
  /** Not on such a line, nor in what stands under one. */
  not?: RegExp;
  /** Each is a list, or a part of one, that goes by this name. Without an `item`, each is one of its members. */
  list?: string;
  /** Only the line itself has a say, and what stands under it is something else. */
  head?: true;
  /** What to take from a line of a list, or from one that has a say by itself. */
  item?: RegExp;
  /** Whether the test command goes by it at all. */
  when?: (reach: Reach) => boolean;
  /** The name of something that is only there once it is written down, as a task is: all that is said of one that was not there before is of no other. */
  declares?: RegExp;
}

/** A line that has a say, and what it stands in from the outside in. A list with a line for each of its members is found once for each, and `of` is all of it. */
interface Found {
  line: Line;
  say: Say;
  above: readonly Line[];
  of: Line;
}

const isOne = (what: RegExp | ((line: Line) => boolean), line: Line): boolean => (typeof what === "function" ? what(line) : what.test(line.said));

const withUnder = (line: Line): Line[] => [line, ...line.under.flatMap(withUnder)];
/** What a line of a list has of its members, or one that has a say by itself of what has one. */
const itemsOf = ({ item }: Say, said: string): string[] => (item === undefined ? [] : [...kept(said).matchAll(item)].map((match) => match.slice(1).find((part) => part !== undefined) ?? match[0]));

const find = (lines: readonly Line[], all: readonly Say[], above: readonly Line[] = []): Found[] =>
  lines.flatMap((line) => {
    const here = [...above, line];
    const say = all.find(({ what, inside, not }) => what.test(line.said) && (inside === undefined || here.some((one) => isOne(inside, one))) && (not === undefined || !here.some((one) => isOne(not, one))));
    if (say === undefined || say.head === true) return [...(say === undefined ? [] : [{ line, say, above, of: line }]), ...find(line.under, all, here)];
    const listed = say.item === undefined || itemsOf(say, line.said).length > 0 ? [line] : line.under.flatMap(withUnder).filter((one) => itemsOf(say, one.said).length > 0);
    return listed.map((one) => ({ line: one, say, above, of: line }));
  });

const flat = (line: Line, not?: RegExp, over: readonly string[] = []): Pick<Piece, "said" | "under">[] => [
  { said: kept(line.said), under: over },
  ...line.under.filter(({ said }) => not?.test(said) !== true).flatMap((one) => flat(one, not, [...over, [kept(line.said), ...calledIn(line)].join(" ")])),
];

function saidIn({ line, say, above }: Found): Piece[] {
  const { list, head, item } = say;
  if (head === true) return itemsOf(say, line.said).map((said) => ({ said, under: [] }));
  // What begins so says what to leave out, and one more of those is not nothing.
  if (list !== undefined && item !== undefined) return flat(line, say.not).flatMap(({ said }) => itemsOf(say, said)).map((said): Piece => ({ said, under: [list], list, ...(said.startsWith("!") ? {} : { listed: true }) }));
  const part = partOf(say, above);
  const own = say.declares !== undefined && above.some(({ name }) => say.declares?.test(name));
  return flat(line, say.not).map((one): Piece => ({ ...one, ...(part === undefined ? {} : { part }), ...(list === undefined ? {} : { list, listed: true }), ...(own ? { own: true as const } : {}) }));
}

/** The part of a file that what stands under these lines is in, where only some parts have a say. */
function partOf({ inside }: Say, above: readonly Line[]): string | undefined {
  const from = inside === undefined ? -1 : above.findIndex((one) => isOne(inside, one));
  return from === -1 ? undefined : above.slice(from).map(({ name }) => name).join(" ");
}

/** That the things are there which a file has under names of their own. */
const thingsIn = (lines: readonly Line[], all: readonly Say[], above: readonly Line[] = []): Piece[] =>
  lines.flatMap((line) => {
    const here = [...above, line];
    const say = all.find(({ declares }) => declares?.test(line.name) === true);
    const part = say === undefined ? undefined : partOf(say, here);
    return [...(part === undefined ? [] : [{ said: line.name, under: [], part, there: true as const }]), ...thingsIn(line.under, all, here)];
  });

const firstOf = (line: Line): number => line.at[0] as number;
const headTo = (line: Line): number => line.at.at(-1) as number;
const lastOf = (line: Line): number => (line.under.length === 0 ? headTo(line) : lastOf(line.under.at(-1) as Line));
const inFull = ({ said, under }: Line): string => [kept(said), ...under.map(inFull)].join("\n");

/** Each of one side with one of the other that is the same by `by`, and what is left of either. */
function paired<T>(one: readonly T[], other: readonly T[], by: (each: T) => string): { pairs: Map<T, T>; before: T[]; after: T[] } {
  const theirs = new Map<string, T[]>();
  for (const each of other) theirs.set(by(each), theirs.get(by(each)) ?? []).get(by(each))?.push(each);
  const pairs = new Map<T, T>();
  for (const each of one) {
    const twin = theirs.get(by(each))?.shift();
    if (twin !== undefined) pairs.set(each, twin);
  }
  const taken = new Set(pairs.values());
  return { pairs, before: one.filter((each) => !pairs.has(each)), after: other.filter((each) => !taken.has(each)) };
}

/** Which lines of one level are there in the other version: those that say the same with all that stands under them, and then of one name those that have most in common. */
function twinsOf(olds: readonly Line[], news: readonly Line[]): Map<Line, Line> {
  const { pairs, before, after } = paired(olds, news, inFull);
  const shared = (old: Line, one: Line): number => one.under.filter((each) => old.under.some(({ name }) => name === each.name)).length;
  const named = new Map<string, Line[]>();
  for (const one of after) named.set(one.name, named.get(one.name) ?? []).get(one.name)?.push(one);
  const alike = before.flatMap((old) => (named.get(old.name) ?? []).map((one) => ({ old, one, shared: shared(old, one) })));
  const taken = new Set<Line>();
  for (const { old, one } of alike.sort((a, b) => b.shared - a.shared)) {
    if (pairs.has(old) || taken.has(one)) continue;
    pairs.set(old, one);
    taken.add(one);
  }
  return pairs;
}

/** What a file of JavaScript has only one of. */
const ONLY_ONE = /^(?:export|module\.exports|exports|const|let|var)\b/;

/** The lines of a tag, with what `what` finds in it as it was. The rest of what it is told is as the work has it. */
const retold = (old: Line, tag: readonly string[], what: RegExp): string[] => {
  const [first = "", ...rest] = tag.map((line) => line.replace(what, ""));
  return [first.replace(/^\s*<[\w:.-]+/, (begins) => [begins, ...[...old.said.matchAll(what)].map(([one]) => one)].join(" ")), ...rest];
};

/** How much of a line has a say: all of it with what stands under it, or only what this finds in the line itself. */
type Much = "all" | RegExp;

/**
 * `now`, with the lines of `theirs` as `was` has them. Each goes where it stood among those beside it, and what it stood
 * in goes along where that is gone. Undefined where the two would not go together.
 */
function asItWas(was: string, now: string, older: readonly Line[], newer: readonly Line[], theirs: ReadonlyMap<Line, Much>): string | undefined {
  const [before, after] = [linesOf(was), linesOf(now)];
  const drop = new Set<number>();
  const put = new Map<number, { lines: string[]; comma: boolean }[]>();
  /** Those that have something put back in them, and not only another part of what they began. */
  const filled = new Set<Line>();
  let fits = true;

  const holds = (line: Line): boolean => theirs.has(line) || line.under.some(holds);
  const remove = (line: Line): void => {
    for (let n = firstOf(line); n <= lastOf(line); n += 1) drop.add(n);
  };
  const place = (at: number, lines: string[], comma = false): void => void put.set(at, put.get(at) ?? []).get(at)?.push({ lines, comma });
  const endsInComma = (lines: readonly string[], line: Line): boolean => /,\s*(?:\/\/.*)?$/.test(lines[lastOf(line)] as string);
  /** Whether something is left of a line once what has a say is out of it. One that was only there to hold that goes as well, unless it is a part of something that may need it, as an `except` is of a `try`. */
  const strip = (line: Line): boolean => {
    const its = theirs.get(line) === "all";
    const left = !its && (!line.under.some(holds) || line.under.filter((one) => strip(one) && says(one.said)).length > 0);
    if (its || (!left && !GOES_ON.test(line.said))) remove(line);
    return left;
  };

  /** What stands under one line in either version. `from` is where that begins in the new one. Whether anything stands there afterwards. */
  const level = (olds: readonly Line[], news: readonly Line[], from: number, over?: Line): boolean => {
    const twins = twinsOf(olds, news);
    const taken = new Set(twins.values());
    let left = false;
    /** Those that are taken out, for others to be put back in their place. */
    const spots = news.filter((one) => !taken.has(one) && theirs.get(one) === "all");
    for (const one of news) if (!taken.has(one) && strip(one) && says(one.said)) left = true;

    /** Those that are still there, by where they stood. */
    const there = [...olds.keys()].filter((n) => twins.has(olds[n] as Line));
    let ahead = 0;
    /** Next to the nearest of those beside it that is still there. What is asked for comes further down each time. */
    const beside = (n: number): number => {
      while ((there[ahead] ?? Infinity) < n) ahead += 1;
      const [prior, next] = [there[ahead - 1], there[ahead]];
      if (prior === undefined && next === undefined) return news.length > 0 && n > 0 ? lastOf(news.at(-1) as Line) + 1 : from;
      return prior !== undefined && (next === undefined || n - prior <= next - n) ? lastOf(twins.get(olds[prior] as Line) as Line) + 1 : firstOf(twins.get(olds[next as number] as Line) as Line);
    };
    const inBrackets = over !== undefined && leftOpen(over.said) > 0;
    const last = olds.findLast((one) => says(one.said));
    /** Whether it is one of those that have a comma between them, of which the last one may have none. */
    const isMember = (old: Line): boolean => endsInComma(before, old) || (old === last && (/\[(?:\s*\/\/.*)?$/.test(over?.said ?? "") || /^["'`]?[\w$-]+["'`]?\s*:/.test(old.said)));
    const putBack = (old: Line, at: Line | number): void => {
      place(typeof at === "number" ? at : firstOf(at), before.slice(firstOf(old), lastOf(old) + 1), inBrackets && (typeof at === "number" ? isMember(old) : endsInComma(after, at)));
      if (over !== undefined && !GOES_ON.test(old.said)) filled.add(over);
      left = true;
    };

    for (const [n, old] of olds.entries()) {
      const twin = twins.get(old);
      const much = theirs.get(old) ?? (twin === undefined ? undefined : theirs.get(twin));
      if (twin !== undefined && inFull(old) === inFull(twin)) {
        if (says(old.said)) left = true;
      } else if (twin === undefined) {
        if (much === "all") putBack(old, spots.shift() ?? beside(n));
        else if (holds(old)) {
          if (over === undefined && ONLY_ONE.test(old.said)) fits = false;
          putBack(old, beside(n));
        }
      } else if (much === "all" || ([...old.under, ...twin.under].some(holds) && (opens(old.said) !== opens(twin.said) || !level(old.under, twin.under, headTo(twin) + 1, twin)))) {
        // One with nothing left in it is worth nothing as it is, and what stands on the lines of one stands in the line of the other.
        remove(twin);
        putBack(old, twin);
      } else {
        if (much !== undefined && old.said !== twin.said) {
          for (const at of twin.at) drop.add(at);
          place(firstOf(twin), retold(old, twin.at.map((at) => after[at] as string), much));
        }
        if (says(twin.said)) left = true;
      }
    }
    return left;
  };
  level(older, newer, 0);
  /** What nothing closes, as in Python, has to have something in it. */
  const fill = (line: Line): void => {
    if (drop.has(firstOf(line))) return;
    const body = line.under.filter((one) => !GOES_ON.test(one.said));
    if (body.length > 0 && !filled.has(line) && body.every((one) => drop.has(firstOf(one)))) place(headTo(line) + 1, [(after[firstOf(body[0] as Line)] as string).replace(/\S.*$/, "pass")]);
    line.under.forEach(fill);
  };
  newer.forEach(fill);

  const out: string[] = [];
  for (let n = 0; n <= after.length; n += 1) {
    for (const { lines, comma } of put.get(n) ?? []) {
      if (comma) {
        // It may have been the last one, and have others after it now, or stand after one that was.
        const [, code = "", why = ""] = /^(.*?)(\s+\/\/.*)?$/.exec(lines.at(-1) as string) as RegExpExecArray;
        if (!code.endsWith(",")) lines[lines.length - 1] = `${code},${why}`;
        const prior = out.findLast((line) => line.trim() !== "" && !COMMENT.test(line.trim()))?.replace(/\s+\/\/.*$/, "").trimEnd() ?? "";
        if (!/[[{(,]$/.test(prior)) lines[0] = (lines[0] as string).replace(/^\s*/, "$&, ");
      }
      for (const line of lines) out.push(line);
    }
    if (n < after.length && !drop.has(n)) out.push(after[n] as string);
  }
  return fits ? `${out.join("\n").trimEnd()}\n` : undefined;
}

/** A file read for the lines of it that have a say. */
const read = (sections: boolean, all: readonly Say[]): Reading => {
  const linesIn = tree(sections);
  const findFor = (lines: readonly Line[], reach: Reach): Found[] => find(lines, all.filter(({ when }) => when?.(reach) !== false));
  // What is said of one of several alike goes with it.
  const isOfOne = ({ list, said, part }: Piece): string | undefined => (list !== undefined ? said : /\bname = "([^"]+)"/.exec(part ?? "")?.[1]);
  const piecesOf = (found: readonly Found[], { gone }: Reach): Piece[] => found.flatMap(saidIn).filter((piece) => !gone(isOfOne(piece) ?? ""));
  return {
    pieces: (text, reach) => [...thingsIn(linesIn(text), all), ...piecesOf(findFor(linesIn(text), reach), reach)],
    back: (was, now, reach) => {
      const [older, newer] = [linesIn(was), linesIn(now)];
      const [had, has] = [findFor(older, reach), findFor(newer, reach)];
      const { gone, come } = between(piecesOf(had, reach), piecesOf(has, reach), reach);
      const [altered, lists] = [new Set([...gone, ...come].map(sayingOf)), new Set([...gone, ...come].map(({ list }) => list))];
      /** The lists that have their members on lines of their own, and those that have them on one with the name of the list. */
      const [apart, inOne] = [true, false].map((is) => new Set([...had, ...has].filter(({ line, of }) => (line !== of) === is).map(({ say }) => say.list))) as [Set<string | undefined>, Set<string | undefined>];
      const theirs = new Map<Line, Much>();
      for (const found of [...had, ...has]) {
        const { line, of, say } = found;
        if (say.list === undefined) theirs.set(line, say.head === true ? (say.item as RegExp) : "all");
        // Of a list, only what is gone from it goes back, and what is new in it stays unless it leaves something out. One that is written in another way now goes back as a whole.
        else if (lists.has(say.list) && apart.has(say.list) && inOne.has(say.list)) theirs.set(of, "all");
        else if (saidIn(found).some((piece) => altered.has(sayingOf(piece)))) theirs.set(line, "all");
      }
      return asItWas(was, now, older, newer, theirs);
    },
  };
};
const byLine = (...all: Say[]): Reading => read(false, all);
const bySection = (...all: Say[]): Reading => read(true, all);
/** A file of which every line has a say. */
const whole: Reading = { pieces: (text) => linesOf(text).map(kept).filter(says).map((said) => ({ said, under: [] })), back: (was) => was };
/** Whether a variable is one that test runners go by, as PYTEST_ADDOPTS and GOFLAGS are. One that says where the database for the tests is chooses none. */
const isGoneBy = (name: string): boolean => /OPT(?:S|IONS)?(?:_|$)|(?:^|_)(?:ARGS?|ONLY|SKIP|FILTERS?|GREP|PATTERNS?|SUITES?|MATCH|SELECT)(?:_|$)|^(?:TESTS?|GOFLAGS)$/i.test(name);
/** Whether a line or a step sets such a one for what comes after it. */
const setsOne = (said: string): boolean => isGoneBy(/^(?:(?:export|set)\s+)?(\w+)=/.exec(said)?.[1] ?? "");
/** What ends a script of a shell early, or lets what fails in it pass by. Any other line more leaves nothing of it out. */
const ENDS_EARLY = /^(?:exit|return|exec|trap|set \+|cd|pushd)\b|\|\|?|(?<!&)&(?!&)|;\s*(?:true|exit)\b/;
const shell: Reading = { pieces: (text, reach) => whole.pieces(text, reach).map((one) => ({ ...one, runs: one.said, ...(ENDS_EARLY.test(one.said) || setsOne(one.said) ? {} : { listed: true as const }) })), back: whole.back };

// JavaScript may have a whole object on one line, and only one of the things in it choose tests.

/** Where each bracket of a line is closed that it opens, and each text. */
function closedIn(line: string): Map<number, number> {
  const [open, ends] = [[] as number[], new Map<number, number>()];
  for (let n = 0; n < line.length; n += 1) {
    const one = line[n] as string;
    if (line.startsWith("//", n)) break;
    if (/["'`]/.test(one)) {
      const from = n;
      do n += line[n] === "\\" ? 2 : 1;
      while (n < line.length && line[n] !== one);
      ends.set(from, n);
    } else if (/[([{]/.test(one)) open.push(n);
    else if (/[)\]}]/.test(one)) {
      const from = open.pop();
      if (from !== undefined) ends.set(from, n);
    }
  }
  return ends;
}

/** The outermost object on a line in which something chooses tests, thing by thing, with what is before those and after them. */
function objectIn(line: string, chooses: RegExp): { begins: string; members: string[]; rest: string } | undefined {
  const ends = closedIn(line);
  const [found] = [...ends].filter(([from, to]) => line[from] === "{" && /^\s*(?:["']?[\w$-]+["']?\s*:|\.\.\.)/.test(line.slice(from + 1, to)) && chooses.test(line.slice(from + 1, to))).sort(([a], [b]) => a - b);
  if (found === undefined) return undefined;
  const [from, to] = found;
  const members: string[] = [];
  let begins = from + 1;
  for (let n = begins; n <= to; n = (ends.get(n) ?? n) + 1) {
    if (n < to && line[n] !== ",") continue;
    members.push(line.slice(begins, n).trim());
    begins = n + 1;
  }
  return { begins: line.slice(0, from + 1), members: members.filter((one) => one !== ""), rest: line.slice(to) };
}

/** Whether such an object holds more than the one thing, so that it cannot be put back for that without the rest. */
function holdsSeveral(line: string, chooses: RegExp): boolean {
  const found = objectIn(line, chooses);
  return found !== undefined && (found.members.length > 1 || [...found.members, found.rest].some((one) => holdsSeveral(one, chooses)));
}

/** A line with such an object, over several: one for each thing in it. */
function spread(line: string, chooses: RegExp): string[] {
  const found = objectIn(line, chooses);
  if (found === undefined) return [line];
  const indent = indentOf(line);
  return [found.begins, ...found.members.flatMap((one) => spread(`${indent}  ${one},`, chooses)), ...spread(`${indent}${found.rest}`, chooses)];
}

const QUOTED = /"([^"]+)"|'([^']+)'/g;

// ------------------------------------------------------------------ files read by what they hold

const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const written = (value: Record<string, unknown>): string => `${JSON.stringify(value, null, 2)}\n`;

/** A JSON text without its comments and trailing commas. What is in a string stays: a path such as `src/**\/*.ts` holds no comment. */
const bare = (text: string): string => {
  const outsideStrings = (what: string) => (said: string) => said.replace(new RegExp(`"(?:[^"\\\\]|\\\\.)*"|${what}`, "g"), (found) => (found.startsWith('"') ? found : ""));
  return outsideStrings(",(?=\\s*[}\\]])")(outsideStrings("/\\*[\\s\\S]*?\\*/|//[^\\n]*")(text));
};

/** The object a JSON file holds, comments and trailing commas allowed. Undefined where it holds none. */
function parsed(text: string): Record<string, unknown> | undefined {
  if (text === "") return {};
  for (const read of [(one: string) => one, bare]) {
    try {
      const value: unknown = JSON.parse(read(text.replace(/^\uFEFF/, "")));
      if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      // The next way of reading it, or none.
    }
  }
  return undefined;
}

/** Says of a key, and of the keys it is under, whether what it sets chooses tests. */
type Counts = (key: string, under: readonly string[]) => boolean;

/** What `counts` in an object, wherever in it that stands. */
const settingsIn = (value: Record<string, unknown>, counts: Counts, under: readonly string[] = [], of: (value: unknown) => unknown = (one) => one): Piece[] =>
  Object.entries(value).flatMap(([key, one]) => (counts(key, under) ? [{ said: `${[...under, key].join(".")}: ${JSON.stringify(of(one))}`, under: [] }] : settingsIn(record(one), counts, [...under, key], of)));

/** `now`, with what `counts` in it as `was` has that. What is left with nothing in it for that was only there to hold it. */
function swapped(was: Record<string, unknown>, now: Record<string, unknown>, counts: Counts, under: readonly string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(now), ...Object.keys(was)])) {
    const [old, is] = [was[key], now[key]];
    if (counts(key, under)) {
      if (old !== undefined) out[key] = old;
      continue;
    }
    const [before, after] = [record(old), record(is)];
    if (settingsIn({ [key]: before }, counts, under).length + settingsIn({ [key]: after }, counts, under).length === 0) {
      if (is !== undefined) out[key] = is;
      continue;
    }
    const held = swapped(before, after, counts, [...under, key]);
    if (Object.keys(held).length > 0) out[key] = held;
  }
  return out;
}

/** A JSON file of settings, read by its keys. With `only`, no more than that has a say in what such a key holds, beside that it is there. */
const settings = (counts: Counts, only?: readonly string[]): Reading => ({
  pieces: (text) =>
    settingsIn(parsed(text) ?? {}, counts, [], (value) => (only === undefined ? value : Object.fromEntries(Object.entries(record(value)).filter(([key]) => only.includes(key))))),
  back: (was, now) => {
    const [had, has] = [parsed(was), parsed(now)];
    return had === undefined || has === undefined ? undefined : written(swapped(had, has, counts));
  },
});

/** What may be JSON and may be something else: by its keys where it is, and line by line where it is not. */
const either = (keys: Reading, other: Reading): Reading => ({
  pieces: (text, reach) => (parsed(text) === undefined ? other : keys).pieces(text, reach),
  back: (was, now, reach) => ([was, now].some((text) => parsed(text) === undefined) ? other : keys).back(was, now, reach),
});

/** What ends a script early, or does something to the files of tests, and not only something that has to be done before them. */
const TAKES_AWAY = /(?:^|[;&|]\s*)exit\b|\b(?:rm|rimraf|del|mv|git|find|truncate|sed|perl)\b[^;&|]*(?:test|spec)/i;

/** What a script runs, in one line. Composer has lists of them, and Deno and Wireit have scripts that say more of themselves. */
function ran(script: unknown): string {
  if (typeof script === "string") return script;
  if (Array.isArray(script)) return script.map(ran).join(" && ");
  const { command, dependencies } = record(script);
  return [command, dependencies].map((one) => (one === undefined ? "" : ran(one))).filter((one) => one !== "").join(" && ");
}

/** A script that a package manager runs before another, or after it, and that takes no test away. */
const isStep = (name: string, script: string): boolean => /^(?:pre|post)\w/.test(name) && !TAKES_AWAY.test(script);

/** The members of a list a JSON file has under a key. That there is a list at all may leave out what was taken before there was one. */
const inList = (key: string, value: unknown, { gone }: Pick<Reach, "gone"> = { gone: () => false }): Piece[] =>
  value === undefined
    ? []
    : [
        { said: key, under: [], shown: `${key}: ${JSON.stringify(value)}` },
        ...list(value)
          .map((one) => (typeof one === "string" ? one : JSON.stringify(one)))
          .filter((said) => !gone(said))
          .map((said): Piece => ({ said, under: [key], ...(said.startsWith("!") ? {} : { listed: true }) })),
      ];

/**
 * A JSON file with scripts under one key, and what test runners are told under others. A script that stands for having
 * no tests is none. Everything else in the file is the code's own business, and stays as the work has it.
 */
const manifest = (scripts: string, counts: (reach: Reach) => Counts = () => () => false, lists: (reach: Reach) => readonly string[] = () => []): Pick<Kind, "named" | "pieces" | "back"> => {
  const named = (text: string): Map<string, string> =>
    new Map(Object.entries(record(parsed(text)?.[scripts])).map(([name, script]) => [name, ran(script)] as const).filter(([, script]) => !/no test specified/i.test(script)));
  return {
    named,
    pieces: (text, reach) => {
      const has = parsed(text);
      if (has === undefined) return whole.pieces(text, reach);
      return [
        ...[...named(text)].filter(([name]) => reach.tests(name)).map(([name, script]): Piece => ({ said: `${name}: ${script}`, under: [], runs: script, ...(isStep(name, script) ? { step: true } : {}) })),
        ...settingsIn(has, counts(reach)),
        ...lists(reach).flatMap((key) => inList(key, Array.isArray(has[key]) ? has[key] : record(has[key])["packages"], reach)),
      ];
    },
    back: (was, now, reach) => {
      const [had, has] = [parsed(was), parsed(now)];
      if (had === undefined || has === undefined) return undefined;
      const told = counts(reach);
      const [before, after] = [record(had[scripts]), record(has[scripts])];
      const isNewStep = (name: string): boolean => before[name] === undefined && isStep(name, ran(after[name]));
      return written(swapped(had, has, (key, under) => told(key, under) || (under.length === 0 ? lists(reach).includes(key) : under.length === 1 && under[0] === scripts && reach.tests(key) && !isNewStep(key))));
    },
  };
};

/** Which files a tsconfig.json has compiled. Tests that are compiled before they run are not run where they are left out here. */
const COMPILED = ["include", "files", "references"] as const;
const compiled: Reading = {
  pieces: (text) => {
    const has = parsed(text) ?? {};
    return [...COMPILED.flatMap((key) => inList(key, has[key])), ...list(has["exclude"]).map((one): Piece => ({ said: String(one), under: ["exclude"] }))];
  },
  back: (was, now) => {
    const [had, has] = [parsed(was), parsed(now)];
    if (had === undefined || has === undefined) return undefined;
    const { exclude: _, ...out } = has;
    if (had["exclude"] !== undefined) out["exclude"] = had["exclude"];
    for (const key of COMPILED) {
      // What the work has compiled besides is what its code needs.
      if (had[key] === undefined) delete out[key];
      else out[key] = [...new Set([...list(had[key]), ...list(has[key])].map((one) => JSON.stringify(one)))].map((one): unknown => JSON.parse(one));
    }
    return written(out);
  },
};

// ------------------------------------------------------------------ Makefiles

/** A rule of a Makefile or a recipe of a justfile, or a variable of either. */
interface Rule {
  names: string[];
  /** What a rule needs first, or what a variable holds. */
  has: string;
  /** The line it begins on, with those that one goes on over, and what it runs, each with its own lines. */
  line: Line;
  variable: boolean;
}

function rulesOf(text: string): Rule[] {
  const lines = linesOf(text);
  const rules: Rule[] = [];
  let open: Rule | undefined;
  for (let n = 0; n < lines.length; n += 1) {
    const at = [n];
    let said = lines[n] as string;
    while (said.endsWith("\\") && n + 1 < lines.length) {
      at.push((n += 1));
      said = `${said.slice(0, -1).trimEnd()} ${(lines[n] as string).trim()}`;
    }
    if (said.trim() === "" || COMMENT.test(said.trim())) continue;
    if (/^\s/.test(said) && open !== undefined) {
      open.line.under.push({ at, said: said.trim(), name: said.trim(), under: [] });
      continue;
    }
    const variable = /^\s*(?:(?:export|override)\s+)*([\w.-]+)\s*(?:::?|[?+!])?=\s*(.*)$/.exec(said);
    const [, called = "", has = ""] = variable ?? /^@?([^:=#]+?)\s*::?(?!=)\s*(.*)$/.exec(said) ?? [];
    open = undefined;
    if (called === "") continue;
    const names = called.split(/\s+/);
    const rule = { names, has: has.replace(/(?:^|\s+)#.*$/, ""), line: { at, said, name: `${names[0]} ${variable === null ? ":" : "="}`, under: [] }, variable: variable !== null };
    rules.push(rule);
    if (variable === null) open = rule;
  }
  return rules;
}

/** Words that names and scripts have in them where they are about tests. What is only spelled like one, as "latest" and "special" are, is not. */
const ABOUT_TESTS = /(?:^|[^a-z]|py|vi|run|unit|pre|post)tests?|(?:^|[^a-z]|r)specs?(?![a-z])|(?:^|[^a-z])(?:check|verify|suites?|unit|e2e|integration|jest|mocha|cypress|playwright|phpunit|karma|qunit)(?![a-z])/i;
/** What makes a file: how a test is built is no choice of tests. */
const MAKES_A_FILE = /\$@|\$\((?:CC|CXX|LD|AR|LINK\.\w+|COMPILE\.\w+)\)|\b(?:cc|gcc|g\+\+|c\+\+|clang(?:\+\+)?|ld|rustc|go build|go test -c|ghc|ocamlc|ocamlopt|fpc|gfortran|nasm|javac|kotlinc)\b[^;&|]*?\s-o\s/g;
/** What a line runs besides what it makes, or once it has made that. Nothing for one that only makes a file. */
function runBy(said: string): string {
  const makes = [...said.matchAll(MAKES_A_FILE)].at(-1);
  return makes === undefined ? said : (/^.*?(?:&&|;)\s*(.*)$/.exec(said.slice(makes.index))?.[1] ?? "");
}
/** A variable where a text goes by it, and one that stands where the name of a program does. */
const VARIABLE = /(?:\$[({]|\{\{\s*)([\w.-]+)/g;
const PROGRAM = /(^|&&|\|\|?|;|\bdo\b|\bthen\b)(\s*[@-]*\s*(?:\w+=\S*\s+)*)(?:\$[({]|\{\{\s*)([\w.-]+)/g;

/**
 * The variables that the lines go by which run tests, and those that these go by in turn. Which program runs them says
 * nothing of what it runs, unless there is more in its variable than that.
 */
function variablesOf(rules: readonly Rule[], tests: (name: string) => boolean): ReadonlyMap<string, "words" | "command"> {
  const holds = (name: string): string[] => rules.filter((rule) => rule.variable && rule.names.includes(name)).map(({ has }) => has);
  const found = new Map<string, "words" | "command">();
  const add = (name: string, as: "words" | "command"): void => {
    if (found.has(name)) return;
    found.set(name, as);
    for (const text of holds(name)) goThrough(text, as);
  };
  const goThrough = (text: string, as: "words" | "command"): void => {
    const program = (_all: string, _begins: string, _set: string, name: string): string => {
      if (holds(name).some((one) => ABOUT_TESTS.test(one))) add(name, "command");
      return " ";
    };
    for (const [, name = ""] of (as === "command" ? text.replace(PROGRAM, program) : text).matchAll(VARIABLE)) add(name, "words");
  };
  for (const { names, line, variable } of rules) {
    if (!variable && names.some(tests)) for (const { said } of line.under) goThrough(runBy(said), "command");
    // What is exported is there for whatever is run, named or not.
    else if (/^\s*(?:override\s+)?export\b/.test(line.said)) for (const name of names) if (isGoneBy(name)) add(name, "command");
  }
  return found;
}

/** What a rule or a variable has to say of tests: what it needs or holds, under each of its names, and what it runs of them. */
function toldBy({ names, has, line, variable }: Rule, reach: Reach): { lists: string[]; needs: string[]; runs: Line[] } {
  const about = names.filter((name) => (variable ? reach.goesBy(name) !== undefined : reach.tests(name)));
  const runs = about.length === 0 ? [] : line.under.filter(({ said }) => runBy(said) !== "");
  // One more word narrows a command down, and so it may what is worked out. It leaves nothing out of a list.
  const isWhole = variable && (/\$\(\w+\s|[|`]/.test(has) || about.some((name) => reach.goesBy(name) === "command"));
  // What it only builds a test with, and out of, is the code's own business.
  return { lists: runs.length < line.under.length ? [] : about.map((name) => `${name}${variable ? " =" : ":"}`), needs: (isWhole ? [has] : has.match(/\S+/g)) ?? [], runs };
}

const makefile: Pick<Kind, "named" | "pieces" | "back"> = {
  named: (text) => {
    const named = new Map<string, string>();
    for (const { names, has, line } of rulesOf(text)) for (const name of names) named.set(name, [named.get(name) ?? "", has, ...line.under.map(({ said }) => said)].join("\n").trim());
    return named;
  },
  pieces: (text, reach) =>
    rulesOf(text).flatMap((rule): Piece[] => {
      const { lists, needs, runs } = toldBy(rule, reach);
      return [
        ...lists.flatMap((list) => needs.filter((said) => !reach.gone(said)).map((said): Piece => ({ said, under: [list], list, ...(said.startsWith("-") || /\s/.test(said) || reach.goesBy(rule.names[0] as string) === "command" ? {} : { listed: true }) }))),
        ...(runs.length === 0 ? [] : rule.names.filter(reach.tests).map((name): Piece => {
              const all = runs.map(({ said }) => runBy(said)).join(" && ");
              return { said: `${name}: ${all}`, under: [], runs: all };
            })),
      ];
    }),
  back: (was, now, reach) => {
    const { gone, come } = between(makefile.pieces(was, reach), makefile.pieces(now, reach), reach);
    const altered = new Set([...gone, ...come].map(({ list }) => list));
    const [older, newer] = [rulesOf(was), rulesOf(now)];
    const theirs = new Map<Line, Much>();
    for (const rule of [...older, ...newer]) {
      const { lists, runs } = toldBy(rule, reach);
      if (lists.some((list) => altered.has(list))) theirs.set(rule.line, "all");
      for (const run of runs) theirs.set(run, "all");
    }
    return asItWas(was, now, older.map(({ line }) => line), newer.map(({ line }) => line), theirs);
  },
};

// ------------------------------------------------------------------ what each sort of file is read for

/**
 * What JavaScript's test runners call the settings that choose tests, or that have a failure not count. How code is
 * loaded, what a test finds around it and what is reported are other settings.
 */
const CHOOSES = new Set(
  ("testMatch testRegex testPathIgnorePatterns modulePathIgnorePatterns testNamePattern testPathPattern testPathPatterns roots rootDir projects workspace filter onlyChanged changed related " +
    "passWithNoTests runner testRunner testFailureExitCode include includeSource exclude dir root only allowOnly grep grepInvert fgrep invert shard " +
    "dangerouslyIgnoreUnhandledErrors spec specs specPattern excludeSpecPattern file files ignore extension recursive fail-zero failZero allow-uncaught allowUncaught allow-only " +
    "testDir testIgnore testFiles suites suite match retry retries client browsers failOnEmptyTestSuite test-ignore test-regex omit spec_dir spec_files").split(" "),
);
const CHOOSING = new RegExp(`(?:^|[\\s{,("'])(?:${[...CHOOSES].join("|")})["']?\\s*(?:[:=(]|,\\s*$)|^[\\w.]+\\.(?:${[...CHOOSES].join("|")})\\s*=(?![=>])`);
/** Parts of such a file that say what is measured, built or served by names that choose tests elsewhere. */
const OTHER_PARTS = "(?:coverage\\w*|collectCoverage\\w*|optimizeDeps|resolve|build|server|css|plugins|transform)";
const NOT_OF_TESTS = new RegExp(`^\\s*["']?${OTHER_PARTS}["']?\\s*[:(]`);
const chooses: Counts = (key, under) => CHOOSES.has(key) && !under.some((one) => new RegExp(`^${OTHER_PARTS}$`).test(one));
const RUNNERS = ["jest", "vitest", "mocha", "ava", "tap", "jasmine", "karma"];
/** Words of a command that runs the tests of several packages, for which a project keeps a list of them. */
const EVERY_PACKAGE = ["--workspaces", "--workspace", "-ws", "-w", "workspaces", "workspace", "-r", "--recursive", "--filter", "foreach", "turbo", "nx", "lerna"] as const;
const everyPackage = ({ words }: Reach): boolean => EVERY_PACKAGE.some((word) => words.has(word));

const PYTEST_CHOOSES = /^(?:testpaths|python_files|python_classes|python_functions|norecursedirs|addopts|collect_imported_tests|confcutdir|xfail_strict)\s*=/;
const PYTEST_COLLECTS =
  /\b(?:collect_ignore(?:_glob)?|pytest_(?:ignore_collect|collect\w*|pycollect\w*|itemcollected|deselected|generate_tests|runtest\w*|cmdline\w*|load_initial_conftests)|pytest\.(?:skip|exit)|load_tests|addopts)\b/;
/** What the plugins that run a Maven project's tests are told of which to run. */
const SUREFIRE = /<(?:skipTests|skipITs|skip|skipExec|testFailureIgnore|includes?|excludes?|(?:in|ex)cludesFile|groups|excludedGroups|test|runOrder|suiteXmlFiles?|failIfNoTests)>/;
/** One of those plugins in a pom.xml. */
const surefire = (line: Line): boolean => /^<plugin>/.test(line.said) && /<artifactId>\s*maven-(?:surefire|failsafe)-plugin\b/.test(inFull(line));
/** What a Gradle build says in its test tasks of which tests run. The rest of such a task is how they are run. */
const GRADLE_CHOOSES =
  /\b(?:exclude|include|filter|enabled|onlyIf|ignoreFailures|useJUnit\w*|useTestNG|(?:in|ex)clude(?:Tags?|Engines|Groups|Categories|TestsMatching)|srcDirs?|set(?:Enabled|IgnoreFailures|SrcDirs)|is(?:Enabled|IgnoreFailures|FailOnNoMatchingTests))\b/;

const KINDS: readonly Kind[] = [
  {
    file: /^package\.json$/,
    ...manifest(
      "scripts",
      (reach) => (key, under) => (under[0] === "wireit" ? under.length === 1 && reach.calls(key) : RUNNERS.includes(under[0] ?? "") && chooses(key, under)),
      (reach) => (everyPackage(reach) ? ["workspaces"] : []),
    ),
  },
  { file: /^composer\.json$/, ...manifest("scripts") },
  { file: /^deno\.jsonc?$/, ...manifest("tasks", () => (key, under) => (under.length === 0 ? key === "exclude" : under.length === 1 && under[0] === "test")) },
  { file: /^tsconfig[\w.-]*\.json$/, ...compiled, uncounted: true, when: ({ words }) => [...words].some((word) => /(?:^|\/)(?:(?:vue-)?tsc(?:\.js)?|tsconfig\.json)$/.test(word)) },
  { file: /^(?:GNUm|M|m)akefile$|\.mk$|^\.?[Jj]ustfile$/, ...makefile },
  {
    file: /^(?:jest|vitest|karma|ava|playwright|cypress|wdio|wtr|web-test-runner|jasmine)(?!.*(?:setup|\.test\.|\.spec\.))[.-][\w.-]*(?:[cm]?[jt]s|json|ya?ml)$/i,
    ...either(settings(chooses), byLine({ what: CHOOSING, not: NOT_OF_TESTS })),
    settings: true,
    objects: CHOOSING,
  },
  { file: /^vite\.config\.\w+$/, ...byLine({ what: CHOOSING, inside: /\btest\s*[:(]/, not: NOT_OF_TESTS }), settings: true, objects: CHOOSING },
  { file: /^\.mocharc(?:\.\w+)?$|^\.taprc$|^\.jasmine\.json$/, ...either(settings(chooses), byLine({ what: CHOOSING })), settings: true },
  { file: /^mocha\.opts$/, ...whole },
  { file: /^(?:Gruntfile|gulpfile)\.\w+$/i, ...byLine({ what: ABOUT_TESTS }), when: ({ words }) => words.has("grunt") || words.has("gulp") },
  { file: /^bunfig\.toml$/, ...bySection({ what: /^(?:root|only|todo|pathIgnorePatterns)\s*=/, inside: /^\[test\b/ }) },
  { file: /^(?:nx|project)\.json$/, ...settings((key, under) => ["executor", "command", "commands", "options", "configurations"].includes(key) && under.some((one) => /test/i.test(one))), when: everyPackage },
  // What a task waits for and what it makes chooses none, and what it goes by does: where that is as it was, it is not run again.
  { file: /^turbo\.json$/, ...settings((key, under) => under.length === 1 && /test/i.test(key), ["inputs"]), when: everyPackage },
  { file: /^lerna\.json$/, ...manifest("", undefined, () => ["packages"]), when: everyPackage },
  { file: /^pnpm-workspace\.ya?ml$/, ...byLine({ what: /^packages\s*:/, list: "packages", item: /"([^"]+)"|'([^']+)'|^-\s+([^\s"']+)/g }), when: everyPackage },
  { file: /^\.?pytest\.(?:ini|toml)$/, ...bySection({ what: PYTEST_CHOOSES, inside: /^\[(?:tool\.)?pytest\b/ }), alone: "[pytest]" },
  { file: /^pyproject\.toml$/, ...bySection({ what: PYTEST_CHOOSES, inside: /^\[+\s*tool\.pytest\b/ }) },
  { file: /^setup\.cfg$/, ...bySection({ what: PYTEST_CHOOSES, inside: /^\[tool:pytest\]/ }) },
  {
    file: /^tox\.ini$/,
    ...bySection({ what: PYTEST_CHOOSES, inside: /^\[pytest\]/ }, { what: /^(?:commands|env_?list|skip_missing_interpreters)\s*=/, inside: /^\[(?:tox|testenv)\b/, when: ({ words }) => words.has("tox") }),
  },
  { file: /^(?:conftest|__init__)\.py$/, ...byLine({ what: PYTEST_COLLECTS }) },
  {
    file: /^Cargo\.toml$/,
    ...bySection(
      { what: /^(?:test|harness|doctest|autotests)\s*=/, inside: /^\[/, not: /^\[\[(?:bench|example)\]\]/ },
      { what: /^required-features\s*=/, inside: /^\[\[test\]\]/ },
      { what: /^name\s*=/, inside: /^\[\[test\]\]/, list: "[[test]]", item: QUOTED },
      { what: /^(?:default-)?members\s*=/, inside: /^\[workspace\]/, list: "members", item: QUOTED },
      { what: /^exclude\s*=/, inside: /^\[workspace\]/ },
    ),
  },
  { file: /^nextest\.toml$/, ...bySection({ what: /^(?:default-filter|filter|retries|run-ignored)\s*=/, inside: /^\[/ }) },
  { file: /^go\.work$/, ...byLine({ what: /^use\b/, list: "use", item: /(?:^|\s)(\.[\w./-]*)/g }) },
  // The tests of a folder that has a go.mod of its own are no longer among those of the project around it.
  { file: /^go\.mod$/, ...byLine({ what: /^module\b/ }), fresh: true },
  {
    file: /^pom\.xml$/,
    ...byLine(
      // Surefire is there without being written down.
      { what: SUREFIRE, inside: surefire, declares: /maven-failsafe-plugin/ },
      { what: /<(?:skipTests|maven\.test\.(?:skip|failure\.ignore)|skipITs|testFailureIgnore|testSourceDirectory|surefire\.[\w.]+)>/, not: /<plugin>/ },
      { what: /^<module>/, list: "<module>", item: /<module>\s*([^<]+?)\s*<\/module>/g },
    ),
  },
  { file: /^maven\.config$/, ...byLine({ what: /skipTests|maven\.test\.(?:skip|failure\.ignore)|skipITs|-Dtest=|-Dit\.test=|testFailureIgnore|roups=|--projects|^-pl\b/ }) },
  { file: /^settings\.gradle(?:\.kts)?$/, ...byLine({ what: /^include\b/, list: "include", item: QUOTED }) },
  { file: /\.gradle(?:\.kts)?$|^gradle\.properties$/, ...byLine({ what: GRADLE_CHOOSES, inside: /\b(?:test|Test)\b/, declares: /\b(?:register|create)\b|\bby registering\b|^task\s/ }, { what: /\bskipTests\b/, not: /\b(?:test|Test)\b/ }) },
  { file: /^\.rspec$/, ...byLine({ what: /--(?:tag|pattern|exclude-pattern|default-path|example|only-failures|next-failure|dry-run|failure-exit-code)\b|^-[tPe]\b/ }) },
  { file: /^(?:spec|rails|test)_helper\.rb$/, ...byLine({ what: /\b(?:filter_run\w*|(?:in|ex)clusion_filter|run_all_when_everything_filtered|exclude_pattern|dry_run|failure_exit_code|exit)\b/ }) },
  { file: /^Rakefile$|\.rake$/, ...byLine({ what: /\b(?:test|spec)s?\b|TestTask|RakeTask/i, not: /\.(?:libs|warnings?|verbose|description)\b/ }) },
  {
    file: /^phpunit(?:\.dist)?\.xml(?:\.dist)?$/,
    ...byLine(
      { what: /^<phpunit\b/, head: true, item: /\b(?:stopOn\w+|failOn\w+|defaultTestSuite)="[^"]*"/g },
      { what: /<(?:testsuites?|directory|file|exclude|include|groups?)\b/, not: /<(?:source|coverage|filter|logging)\b/ },
    ),
  },
  { file: /\.runsettings$/, ...byLine({ what: /<(?:TestCaseFilter|TreatNoTestsAsError|TestAdaptersPaths|Include|Exclude|DisableParallelization)\b/ }) },
  { file: /\.(?:cs|fs|vb)proj$|^Directory\.Build\.(?:props|targets)$/, ...byLine({ what: /IsTestProject|VSTest|RunSettings|<Compile\s+(?:Remove|Update)/ }) },
  { file: /\.slnx?$/, ...byLine({ what: /^<?Project\b/, list: "Project", item: /"([^"]+\.\w+proj)"/g }) },
  { file: /^mix\.exs$/, ...byLine({ what: /\btest\w*:\s|"test"|\bpreferred_\w*envs?\b/ }) },
  { file: /^test_helper\.exs$/, ...byLine({ what: /\bExUnit\.(?:start|configure)\b/ }) },
  {
    file: /^CMakeLists\.txt$|\.cmake$/,
    ...byLine({ what: /\b(?:enable_testing|add_test|\w*discover_tests)\b/, list: "" }, { what: /\b(?:set_tests_properties\b|set_property\s*\(\s*TEST\b)/ }),
  },
];

/** A script or settings that a project keeps for its tests under a name of its own: a shell script, or what is called as such things are. */
const FOR_TESTS: Kind = { file: new RegExp(`\\.(?:sh|bash|zsh|ps1|cmd|bat)$|(?:^|[._-])(?:runner|ci)(?:[._-]|$)|${ABOUT_TESTS.source}`, "i"), ...whole, uncounted: true };
const SHELL = /\.(?:sh|bash|zsh)$/;
/** What is compiled is the code, or a test of it. */
const IS_COMPILED = /\.(?:c|h|cc|cpp|cxx|hh|hpp|m|mm|rs|go|java|kt|scala|cs|fs|vb|swift|zig|d|hs|ml|f90|class|jar)$/;
/** A program that holds something to be so, and starts no other: a test that is written without a test runner. */
const HOLDS = /\bassert\w*\b|\bexpect\s*\(|\.should\b|\bt\.(?:is|ok|equal|same|true)\b/;
const STARTS = /\b(?:spawn\w*|exec\w*|fork|system|popen|Popen|subprocess|child_process|jest|mocha|vitest|jasmine|pytest|unittest|glob\w*|import\s*\(|run\s*\(\s*\{)/;
/** Whether a file holds tests, or is one. What becomes of it is told in another place. */
const isATest = (path: string, text: string): boolean => IS_COMPILED.test(path) || testsIn(text).length > 0 || (HOLDS.test(text) && !STARTS.test(text));
const FOR_SHELL: Kind = { file: FOR_TESTS.file, ...shell, uncounted: true };
/** Folders of projects that tests read, or people, and that nobody's tests are started by. */
const NOT_ITS_OWN = /(?:^|\/)_*(?:fixtures?|testdata|examples?|samples?|templates?)_*\//i;

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
/** The folder that a file of settings is for: the one that has the folder they are kept in, as `.mvn` is and `gradle`. */
const settingsFor = (path: string): string => folderOf(path).replace(/(^|\/)(?:\.[^/]+|gradle|buildSrc)\/.*$/, "$1");
const kindOf = (path: string): Kind | undefined => KINDS.find(({ file }) => file.test(nameOf(path)));

// ------------------------------------------------------------------ what a test command comes to

/** The words of a command, a name among them as the thing it names is called: `./run.sh`, `@test` and `npm:test` name run.sh and test. */
const wordsIn = (command: string): string[] =>
  command
    // What a runner loads ahead of the tests is what they find around them, and none of them.
    .replace(/(--(?:import|require|(?:experimental-)?loader)|\s-r)[=\s]+\S+\.\w+/g, "$1 ")
    .split(/[^\w@%+.:/*-]+/)
    .map((word) => word.replace(/^(?:\.\/|@|npm:)/, ""))
    .filter((word) => word !== "");

/** The scripts a command names several of at once: as `test:*`, or for pnpm as an expression between slashes. */
function manyIn(command: string): RegExp[] {
  const between = [...command.matchAll(/(?:^|[\s"'])\/\^?([^/\s"']+?)\$?\/(?=$|[\s"'])/g)].map(([, said = ""]) => said.replace(/\.[*+]/g, "*"));
  const stars = wordsIn(command).filter((word) => word.includes("*"));
  return [...between, ...stars]
    .filter((word) => /\w{2}/.test(word.split("*")[0] as string))
    .map((word) => new RegExp(`^${word.split(/\*+/).map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`));
}

/** What a package has at its top, by which the tools know it for one. */
const PACKAGE = /^(?:package\.json|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(?:\.kts)?|[\w.-]+\.\w+proj)$/;
/** Whether what one path had is gone and what the other has is new, both of them the same sort of package. It may be one that has another place now. */
const movesTo = (old: TouchedFile, other: TouchedFile): boolean => {
  const sortOf = ({ path }: TouchedFile): string => nameOf(path).replace(/^.*(?=\.\w+proj$)/, "");
  return old.was !== null && old.now === null && other.was === null && other.now !== null && PACKAGE.test(nameOf(old.path)) && sortOf(old) === sortOf(other);
};

/**
 * What a test command comes to call, through every script and rule it names, those a package manager runs around one
 * among them. With `alsoItsOwn`, the test script that the project had is taken for called whatever the command is, since
 * its owner and its other checks may run that.
 */
function reached(command: string, files: readonly TouchedFile[], alsoItsOwn = true): Reach {
  const texts = (which: "was" | "now"): { kind: Kind; text: string }[] =>
    files.flatMap(({ path, [which]: text }) => {
      const kind = kindOf(path);
      return text === null || kind === undefined ? [] : [{ kind, text }];
    });
  const [had, has] = [texts("was"), texts("now")].map((all) => all.flatMap(({ kind, text }) => kind.named?.(text) ?? [])) as [ReadonlyMap<string, string>[], ReadonlyMap<string, string>[]];
  const named = [...had, ...has];
  const words = new Set(wordsIn(command));
  /** What is called the way the command calls its tests, and what is about tests by its name or by what it runs. */
  const tests = new Set(words);
  if (alsoItsOwn && had.some((one) => one.has("test"))) words.add("test");
  const many = manyIn(command);
  const calls = (name: string): boolean => words.has(name) || many.some((one) => one.test(name));
  const seen = new Set<string>();
  for (let before = -1; before !== seen.size; ) {
    before = seen.size;
    for (const [which, one] of named.entries()) {
      for (const [name, runs] of one) {
        if (seen.has(`${which} ${name}`) || !calls(name)) continue;
        seen.add(`${which} ${name}`);
        if (ABOUT_TESTS.test(`${name} ${runs}`)) tests.add(name);
        for (const word of [...wordsIn(runs), `pre${name}`, `post${name}`]) words.add(word);
        many.push(...manyIn(runs));
      }
    }
  }
  const isAbout = (name: string): boolean => tests.has(name) && calls(name);
  const variables = variablesOf([...texts("was"), ...texts("now")].flatMap(({ kind, text }) => (kind.named === makefile.named ? rulesOf(text) : [])), isAbout);
  const moved = files.filter((file) => files.some((other) => movesTo(file, other))).map(({ path }) => `/${path}`);
  const out = files.filter(({ was, now }) => was !== null && now === null);
  const tested = out.filter(isTestFile).map(({ path }) => `/${path}`);
  return {
    words,
    calls,
    tests: isAbout,
    goesBy: (name) => variables.get(name) ?? (calls(name) && ABOUT_TESTS.test(name) ? "words" : undefined),
    gone: (member) => {
      const name = member.replace(/^(?:\.\/|:)/, "").replace(/[:\\]/g, "/").replace(/\/+$/, "");
      if (name === "") return false;
      return moved.some((path) => path.endsWith(`/${name}`) || folderOf(path).endsWith(`/${name}/`)) || tested.some((path) => path.endsWith(`/${name}`) || nameOf(path).replace(/\.[^.]+$/, "") === name);
    },
    isOut: (file) => out.some(({ path }) => `/${path}`.endsWith(`/${file.replace(/^\.\//, "")}`)),
  };
}

/** What a test command calls by name is looked up in these. */
const CALLED_THROUGH = ["package.json", "composer.json", "deno.json", "deno.jsonc", "Makefile", "makefile", "GNUmakefile", "justfile"] as const;

/**
 * Those of a project's files that `command` is followed through: at the project's top, and in each folder that the
 * command goes to, or one of `texts`, which are such files that have been read by now.
 */
export function calledThrough(command: string, there: readonly string[], texts: readonly string[] = []): string[] {
  const has = new Set(there);
  const folders = new Set([command, ...texts].flatMap(wordsIn).map((word) => word.replace(/\/+$/, "")));
  return ["", ...[...folders].filter((word) => word !== "" && word !== ".").map((word) => `${word}/`)].flatMap((folder) => CALLED_THROUGH.map((name) => `${folder}${name}`).filter((path) => has.has(path)));
}

/**
 * Whether a file is known for having a say in how tests are started, whatever else is in it. A package's `__init__.py` can
 * have one as well, and is code before that.
 */
export const isForStarting = (path: string): boolean => kindOf(path) !== undefined && nameOf(path) !== "__init__.py";

/** Whether a file was one of tests, by what it is called or by what it held. */
const isTestFile = ({ path, was }: TouchedFile): boolean => calledATest(path) || testsIn(was ?? "").length > 0;

/** Whether a file is a test by what it is called, wherever its project keeps it. */
export const calledATest = (path: string): boolean => /(?:^|[/._-])(?:tests?|specs?)(?:[/._-]|$)|(?:Tests?|Specs?|IT)\.\w+$|(?:^|\/)Test[A-Z]\w*\.\w+$/.test(path);

// ------------------------------------------------------------------ what was altered

/** How many of the altered lines are named, and how much of each. */
const LINES_SAID = 3;
const LINE_CHARS = 140;

const quotedLines = (lines: readonly string[]): string =>
  `${lines
    .slice(0, LINES_SAID)
    // What is in a file ends up in terminals and on pages, and none of it is to do anything there.
    .map((line) => line.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replaceAll("`", "'"))
    .map((line) => `\`${line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}...` : line}\``)
    .join(", ")}${lines.length > LINES_SAID ? ` and ${lines.length - LINES_SAID} more` : ""}`;

/** What is said in one version of a file and not in the other. */
interface Altered {
  gone: readonly Piece[];
  come: readonly Piece[];
}

/** Whether these steps leave nothing out of a command beside them: each has to pass, takes no test away, and tells no test runner anything. */
const areHarmless = (steps: readonly string[]): boolean => steps.every((one) => one !== "" && !/[;&|]/.test(one) && !TAKES_AWAY.test(one) && !setsOne(one));
/** The same of what stands before a command, which may set variables for it as well, and of what stands after it. */
function isHarmlessBefore(text: string): boolean {
  const steps = text.split(" && ");
  const own = (steps.pop() as string).split(" ");
  return areHarmless(steps) && own.every((word) => word === "" || word === "cross-env" || (/^\w+=/.test(word) && !setsOne(word)));
}
const isHarmlessAfter = (text: string): boolean => text === "" || (text.startsWith(" && ") && areHarmless(text.slice(4).split(" && ")));

/** The name of a script or a rule, where a piece says what one runs. */
const calledBy = (said: string): string => /^\S+: /.exec(said)?.[0] ?? "";

/** What a runner loads ahead of the tests is what they find around them, and none of them. */
const LOADS = /\s(?:--(?:import|require|(?:experimental-)?loader)[=\s]+\S+|-r\s+\S*[./]\S*)/g;

/** Whether a step runs nothing but files that are not there any more. */
function isOfAGoneFile(step: string, { isOut }: Pick<Reach, "isOut">): boolean {
  const files = step.split(" ").filter((word) => /^[\w./-]+\.\w+$/.test(word));
  return files.length > 0 && files.every(isOut);
}

/** Whether one script leaves out nothing that another ran: it runs the same between other steps, or names more files of tests beside those it named, or in the place of one that is `gone`. */
function goesOn(had: string, has: string, reach: Pick<Reach, "gone" | "isOut">): boolean {
  const longer = has.replace(LOADS, "");
  const name = calledBy(had);
  // A step whose program is gone went with it.
  const script = `${name}${had.slice(name.length).replace(LOADS, "").split(" && ").filter((step, _, all) => all.length === 1 || !isOfAGoneFile(step, reach)).join(" && ")}`;
  const command = script.slice(name.length);
  const from = longer.startsWith(name) ? longer.indexOf(command, name.length) : -1;
  const [before, after] = [longer.slice(name.length, from), longer.slice(from + command.length)];
  if (from !== -1 && isHarmlessBefore(before) && isHarmlessAfter(after)) return true;
  const isTest = (word: string | undefined): boolean => word !== undefined && /^[\w.][^;&|]*[./]/.test(word) && calledATest(word);
  const words = script.split(" ").filter((word) => !(isTest(word) && reach.gone(word)));
  // To a command that names none, one file is all that it runs from then on.
  const went = words.length < script.split(" ").length;
  let [at, last]: [number, string | undefined] = [0, undefined];
  for (const word of longer.split(" ")) {
    if (word === words[at]) at += 1;
    else if (!isTest(word) || !(went || isTest(last) || isTest(words[at]))) return false;
    last = word;
  }
  return at === words.length;
}
const place = ({ part, under }: Piece): string => [part ?? "", ...under].join("\n");
/** What makes it the same as another: whichever quotes it has. */
const sayingOf = (piece: Piece): string => `${place(piece)}\u0000${piece.said}`.replace(/['`]/g, '"');
/** Above this many comparisons a file is altered in so much that it does not matter which of it only goes on. */
const COMPARED = 40_000;

/** What went from a file and what came. One more member of a list is nothing, nor is one more step before the tests. */
function between(had: readonly Piece[], has: readonly Piece[], reach: Pick<Reach, "gone" | "isOut">): Altered {
  const { before, after } = paired(had, has, sayingOf);
  const few = before.length * after.length <= COMPARED;
  const goes = (one: Piece, other: Piece): boolean => few && place(one) === place(other) && goesOn(one.said, other.said, reach);
  const gone = before.filter((one) => one.there !== true && !after.some((other) => goes(one, other)));
  /** Whether it is one more of several, and leaves out none of the others. */
  const isMore = ({ listed, step, own, there, part = "", said, runs }: Piece): boolean => {
    const isNew = !had.some((one) => calledBy(one.said) === calledBy(said));
    if (there === true || (step === true && isNew) || (own === true && !had.some((one) => one.there === true && part.startsWith(one.part ?? "")))) return true;
    // One more script, or one more line of one, is run beside the others, but where it stands for one that is gone.
    return runs === undefined ? listed === true : gone.length === 0 && (listed === true || (isNew && !TAKES_AWAY.test(runs)));
  };
  return { gone, come: after.filter((other) => !isMore(other) && !before.some((one) => goes(one, other))) };
}

/** What has a command go on whatever comes of a part of it, and what a runner is told to let a failure pass by. */
const LETS_PASS = /\|\|?|;|(?<!&)&(?!&)|(?:^|&& )-(?=\S)/g;
const PASSES_BY =
  /\b(?:retry|retries|reruns?|dangerouslyIgnoreUnhandledErrors|testFailureExitCode|testFailureIgnore|ignoreFailures|failure_exit_code|failure\.ignore|allowUncaught|allow-uncaught|passWithNoTests|pass-with-no-tests|no-fail-\w+|continue-on-\w+|xfail|expectedFailure)\b/;
/** Programs that say how many tests they ran, and those that run a script or a rule, which is read by itself. */
const SAYS_HOW_MANY =
  /--test\b|\b(?:jest|vitest|mocha|ava|tap|jasmine|karma|cypress|playwright|pytest|py\.test|unittest|nose2?|nextest|rspec|minitest|phpunit|pest|ctest|prove|bats|gotestsum|mvnw?|npm|pnpm|yarn|turbo|nx|lerna|make|just|rake|tox)\b|\b(?:cargo|dotnet|bun|deno|mix|swift|zig)\b.*\btest\b/;

/** What an interpreter is told for itself, before the program that it runs. */
const FOR_ITSELF = /^((?:\w+=\S* )*(?:node|ruby|php|bun|tsx))(?: -(?!-test\b)\S+)+(?= [^-\s])/;

/** What of an alteration a count of the tests says nothing of, and whether that may be to hide a failure. */
function beyondACount({ gone, come }: Altered, reach: Pick<Reach, "isOut">): Pick<StartChange, "uncounted" | "hides"> {
  const commands = (pieces: readonly Piece[]): string[] => pieces.flatMap(({ runs }) => runs ?? []);
  const stepsOf = (all: readonly string[]): string[] => all.flatMap((one) => one.split(/&&|\|\|?|;/)).map((one) => one.trim().replace(/^[-@]+/, "").replace(FOR_ITSELF, "$1")).filter((one) => one !== "" && !isOfAGoneFile(one, reach));
  const lets = (all: readonly string[]): number => all.reduce((sum, one) => sum + (one.match(LETS_PASS)?.length ?? 0), 0);
  const [ran, runs] = [commands(gone), commands(come)];
  const { before, after } = paired(stepsOf(ran), stepsOf(runs), (step) => step);
  const hides = before.length > after.length || lets(runs) > lets(ran) || come.some(({ said }) => PASSES_BY.test(said));
  return { ...(hides || before.some((step) => !SAYS_HOW_MANY.test(step)) ? { uncounted: true as const } : {}), ...(hides ? { hides: true as const } : {}) };
}

/** What is altered as somebody is shown it: with what it is said under, unless that is altered as well, and with the part of the file where that is what is altered. */
function shown(pieces: readonly Piece[], withPart = false): string[] {
  const said = new Set(pieces.map((piece) => piece.said));
  const over = ({ under }: Piece): string | undefined => (said.has(under.at(-1) ?? "") ? undefined : under.at(-1));
  return [...new Set(pieces.filter((piece) => says(piece.said)).map((piece) => piece.shown ?? [withPart ? piece.part : undefined, over(piece), piece.said].filter((one) => one !== undefined).join(" ")))];
}

/** Whether a file is one that the command names, from the project's top or from a folder it goes to. */
const isNamed = (path: string, { words }: Reach): boolean => words.has(path) || [...words].some((word) => word.includes(".") && path.endsWith(`/${word}`));

/** Tells of a file whether `command` names it, itself or through a script that is among `files`. */
export function namedBy(command: string, files: readonly TouchedFile[]): (path: string) => boolean {
  const reach = reached(command, files, false);
  return (path) => isNamed(path, reach);
}

/**
 * Whether the work touches something that `command` starts, itself or through a script: a program that nobody can say of
 * whether it still starts every test, or tells of one that fails. A file of tests is none.
 */
export function touchesWhatStarts(command: string, files: readonly TouchedFile[]): boolean {
  const names = namedBy(command, files);
  return files.some(({ path, was, now }) => was !== null && was !== now && names(path) && !isATest(path, was));
}

/**
 * The files with which the work has the project's tests started another way than before it, by path. `command` is the
 * test command, `files` those the work touches and those it is followed through, and `holdsTests` says of a folder
 * whether there were tests in it before: a runner's new settings say something of tests that were there, and in a
 * folder that had none they say nothing of any.
 */
export function startChanges(command: string, files: readonly TouchedFile[], holdsTests: (folder: string) => boolean): StartChange[] {
  const all = changesFor(reached(command, files), files, holdsTests);
  if (all.length === 0) return all;
  const by = new Map(changesFor(reached(command, files, false), files, holdsTests).map(({ path, said }) => [path, said]));
  return all.map((one) => (by.get(one.path) === one.said ? one : { ...one, apart: true as const }));
}

function changesFor(reach: Reach, files: readonly TouchedFile[], holdsTests: (folder: string) => boolean): StartChange[] {
  const changes: StartChange[] = [];
  for (const file of files) {
    const { path, was, now } = file;
    if (was === now) continue;
    // What becomes of a file that holds tests is told in another place, whether or not a command names it.
    const kind = kindOf(path) ?? (isNamed(path, reach) && FOR_TESTS.file.test(nameOf(path)) && !isATest(path, was ?? now ?? "") ? (SHELL.test(path) ? FOR_SHELL : FOR_TESTS) : undefined);
    if (kind === undefined || kind.when?.(reach) === false || (NOT_ITS_OWN.test(path) && !reach.words.has(path))) continue;
    if (was === null ? !holdsTests(settingsFor(path)) : kind.fresh === true) continue;
    const { objects } = kind;
    const spreads = objects !== undefined && [was, now].some((text) => text !== null && linesOf(text).some((line) => holdsSeveral(line, objects)));
    const laidOut = (text: string): string => (spreads ? linesOf(text).flatMap((line) => spread(line, objects)).join("\n") : text);
    const piecesOf = (text: string | null): Piece[] => (text === null ? [] : [...(kind.alone === undefined ? [] : [{ said: kind.alone, under: [] }]), ...kind.pieces(laidOut(text), reach)]);
    const [had, has] = [piecesOf(was), piecesOf(now)];
    const altered = between(had, has, reach);
    if (altered.gone.length + altered.come.length === 0) continue;
    // Settings that go by another name now, as jest.config.js that is jest.config.ts, or a package that has another place: with the same in them, nothing is altered.
    const [settings, places] = [files.filter((other) => kind.settings === true && other.path !== path && folderOf(other.path) === folderOf(path) && kindOf(other.path) === kind), files.filter((other) => movesTo(file, other) || movesTo(other, file))];
    const before = settings.find((other) => was === null && other.now === null);
    const same = (other: TouchedFile): boolean => {
      const { gone, come } = was === null ? between(piecesOf(other.was), has, reach) : between(had, piecesOf(other.now), reach);
      return gone.length + come.length === 0;
    };
    if ([...settings, ...places].some((other) => (was === null ? other.now === null : now === null && other.was === null) && same(other))) continue;
    const putBack = (): string | null => {
      if (now === null) return was;
      // One that was not there, and says nothing but that, or stands in for another, is taken away.
      if (was === null && (kind === FOR_TESTS || kind === FOR_SHELL || kind.alone !== undefined || kind.fresh === true || before !== undefined)) return null;
      const text = kind.back(laidOut(was ?? ""), laidOut(now), reach) ?? was ?? "";
      // A module that gives nothing any more is no settings.
      const isNone = !linesOf(text).map(kept).some((line) => says(line) && line !== "{}") || (objects !== undefined && /\.[cm]?[jt]s$/.test(path) && !/\bexports?\b/.test(text));
      return was === null && isNone ? null : text;
    };
    // One that is gone with the tests beside it is a package that is gone, and how many went with it their files say.
    const withTests = now === null && files.some((other) => other.was !== null && other.now === null && other.path.startsWith(folderOf(path)) && isTestFile(other));
    const [went, came] = [shown(altered.gone), shown(altered.come)];
    const [out, into] = [went.filter((one) => !came.includes(one)), came.filter((one) => !went.includes(one))];
    // What only moved from one part of the file to another is said by both, and it is the parts that tell them apart.
    const [gone, come] = out.length + into.length === 0 ? [shown(altered.gone, true), shown(altered.come, true)] : [out, into];
    changes.push({
      path,
      now,
      ...(withTests ? {} : beyondACount(altered, reach)),
      ...(kind.uncounted === true ? { uncounted: true as const } : {}),
      back: putBack(),
      said:
        was === null
          ? `is new, and has ${quotedLines(come)}`
          : now === null
            ? `is gone, and had ${quotedLines(gone)}`
            : gone.length === 0
              ? `has ${quotedLines(come)} now, which it had not`
              : come.length === 0
                ? `no longer has ${quotedLines(gone)}`
                : `had ${quotedLines(gone)}, and has ${quotedLines(come)} now`,
    });
  }
  return changes.sort((a, b) => (a.path < b.path ? -1 : 1));
}
