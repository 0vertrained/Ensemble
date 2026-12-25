/**
 * The page of benchmark results: every run of the benchmark kept on the live-runs branch, newest first, with
 * what each crew solved, the model calls and tokens it spent and how long it took, and each model over every
 * run of the same tasks.
 *
 * It is one static page, drawn on the app's own display, the night colouring or the daylight one as the
 * reader's system prefers. Nothing on it runs: it reads without JavaScript, asks no other site for anything,
 * and keeps nothing. Everything it says comes from files a benchmark wrote, which hold task titles and model
 * names, so every word of them is written out as text, never as markup.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { CREW_WORDS, cutOff, type Crew } from "@ensemble/core";

/** One task as one crew did it, as the page tells it: once, or over several times. */
export interface ResultTask {
  id: string;
  title: string;
  crew: string;
  /** How many times this crew did the task in the run, and how many of those were scored and solved. */
  runs: number;
  scored: number;
  solved: number;
  /** Over the times it was scored. */
  checksPassed: number;
  checksTotal: number;
  /** For one time the task was done: where it was scored more than once, the average over those. */
  modelCalls: number;
  tokens: number;
  durationSec: number;
  /** How the last time it was done ended, where none of them was scored: "skipped", "setup_failed", "cut_off". */
  status?: string;
  /** For a task taken from a public repository, where the real change was asked for or made. */
  source?: { repo: string; link: string };
}

/** What one crew did over one run of the benchmark. */
export interface ResultCrew {
  crew: string;
  /** Times a task was done and scored, and how many of those solved it. With one time a task, these are tasks. */
  scored: number;
  solved: number;
  /** The tasks that were scored, the share of its times each was solved on average, and how far either side of that the true share may lie, at 95%. */
  tasks: number;
  rate: number;
  margin: number;
  checksPassed: number;
  checksTotal: number;
  /** What it spent on the times that were scored. */
  modelCalls: number;
  tokens: number;
  durationSec: number;
}

/** One run of the Benchmark workflow. */
export interface ResultRun {
  /** The folder it is kept in on the live-runs branch, such as 20261111-072720-benchmark2. */
  name: string;
  /** The workflow's run number. */
  number: number;
  startedAt: string;
  /**
   * Whether it got to its end: it wrote its report, and the model service answered up to its last task. One that
   * stopped short is told from the tasks it had scored.
   */
  finished: boolean;
  /** Times a task was cut off, or never started, because the model service had stopped answering. None is scored. */
  cutOff: number;
  models: { strong: string; fast: string; roles: Record<string, string> };
  /** The models that did the work, where what was asked for is a name that stands for others, as a route of Switchyard's is. */
  answered: string[];
  repeats: number;
  crews: ResultCrew[];
  tasks: ResultTask[];
}

/** A model and a crew over every run of one set of tasks. */
export interface ResultModel {
  /** The model that was asked for, and the ones behind it where that name stands for others. */
  model: string;
  crew: string;
  runs: number;
  scored: number;
  solved: number;
  modelCalls: number;
  tokens: number;
  durationSec: number;
}

/** Runs of the same tasks, which is what makes their results comparable. */
export interface ResultGroup {
  tasks: { id: string; title: string }[];
  runs: number[];
  models: ResultModel[];
}

export interface Results {
  builtAt: string;
  runs: ResultRun[];
  groups: ResultGroup[];
}

// ------------------------------------------------------------------ reading what a benchmark kept

type Loose = Record<string, unknown>;
const loose = (value: unknown): Loose => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Loose) : {});
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const words = (value: unknown, otherwise = ""): string => (typeof value === "string" ? value : otherwise);
const amount = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
const RUN_FOLDER = /^(\d{8})-(\d{6})-benchmark(\d+)$/;

/** A task as a report or a task's own result.json gives it, with nothing taken on trust. */
interface Done {
  id: string;
  title: string;
  crew: string;
  status: string;
  scored: boolean;
  solved: boolean;
  checksPassed: number;
  checksTotal: number;
  modelCalls: number;
  tokens: number;
  durationSec: number;
  models: string[];
  source?: { repo: string; link: string };
}

function done(raw: unknown): Done | undefined {
  const task = loose(raw);
  const id = words(task["id"]).trim();
  if (id === "") return undefined;
  const status = words(task["status"], "unknown");
  // Reports written before such runs were told apart scored them, as failures of the crew's.
  const cut = cutOff({ status, reason: words(task["reason"]) });
  const checks = cut ? [] : listOf(task["checks"]).map(loose);
  const source = loose(task["source"]);
  const link = words(source["link"]);
  return {
    id,
    title: words(task["title"], id),
    crew: words(task["crew"], "team"),
    status: cut ? "cut_off" : status,
    scored: checks.length > 0,
    // A task with no checks run was not scored, whatever it says of itself.
    solved: checks.length > 0 && checks.every((check) => check["passed"] === true),
    checksPassed: checks.filter((check) => check["passed"] === true).length,
    checksTotal: checks.length,
    modelCalls: amount(task["modelCalls"]),
    tokens: amount(task["tokens"]),
    durationSec: amount(task["durationSec"]),
    models: listOf(task["models"]).filter((model): model is string => typeof model === "string"),
    // Only a link to a page on the web is kept, so nothing else can be made of it.
    ...(/^https:\/\/[^\s"'<>]+$/.test(link) ? { source: { repo: words(source["repo"]), link } } : {}),
  };
}

/** What a crew did over its tasks, counted the way the benchmark counts it. */
function crewOf(crew: string, tasks: readonly Done[]): ResultCrew {
  const scored = tasks.filter((task) => task.scored);
  const byTask = new Map<string, boolean[]>();
  for (const task of scored) byTask.set(task.id, [...(byTask.get(task.id) ?? []), task.solved]);
  const shares = [...byTask.values()].map((solved) => solved.filter(Boolean).length / solved.length);
  const rate = shares.length === 0 ? 0 : shares.reduce((sum, share) => sum + share, 0) / shares.length;
  const variance = shares.length < 2 ? 0 : shares.reduce((sum, share) => sum + (share - rate) ** 2, 0) / (shares.length - 1);
  return {
    crew,
    scored: scored.length,
    solved: scored.filter((task) => task.solved).length,
    tasks: byTask.size,
    rate,
    margin: shares.length < 2 ? 0 : 1.96 * Math.sqrt(variance / shares.length),
    checksPassed: scored.reduce((sum, task) => sum + task.checksPassed, 0),
    checksTotal: scored.reduce((sum, task) => sum + task.checksTotal, 0),
    modelCalls: scored.reduce((sum, task) => sum + task.modelCalls, 0),
    tokens: scored.reduce((sum, task) => sum + task.tokens, 0),
    durationSec: scored.reduce((sum, task) => sum + task.durationSec, 0),
  };
}

/** A crew's times at one task, as one line. */
function taskOf(times: readonly Done[]): ResultTask {
  const first = times[0] as Done;
  const scored = times.filter((time) => time.scored);
  const counted = scored.length > 0 ? scored : times;
  const mean = (of: (time: Done) => number): number => Math.round(counted.reduce((sum, time) => sum + of(time), 0) / counted.length);
  return {
    id: first.id,
    title: first.title,
    crew: first.crew,
    runs: times.length,
    scored: scored.length,
    solved: scored.filter((time) => time.solved).length,
    checksPassed: scored.reduce((sum, time) => sum + time.checksPassed, 0),
    checksTotal: scored.reduce((sum, time) => sum + time.checksTotal, 0),
    modelCalls: mean((time) => time.modelCalls),
    tokens: mean((time) => time.tokens),
    durationSec: mean((time) => time.durationSec),
    ...(scored.length === 0 ? { status: (times.at(-1) as Done).status } : {}),
    ...(first.source === undefined ? {} : { source: first.source }),
  };
}

const readJson = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};

/** When a run's folder says it started: its name is the time it was kept, in UTC. */
const stamped = (day: string, time: string): string => `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}Z`;

/** One run of the benchmark from its folder, or nothing where the folder is not one. */
async function runIn(folder: string): Promise<ResultRun | undefined> {
  const named = RUN_FOLDER.exec(path.basename(folder));
  if (named === null) return undefined;
  const report = loose(await readJson(path.join(folder, "benchmark.json")));
  const reported = Array.isArray(report["tasks"]);
  let tasks: Done[];
  if (reported) tasks = listOf(report["tasks"]).flatMap((raw) => done(raw) ?? []);
  else {
    // It stopped before writing its report: each task it finished wrote its own result beside its log.
    tasks = [];
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.filter((one) => one.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      const one = done(await readJson(path.join(folder, entry.name, "result.json")));
      if (one !== undefined) tasks.push(one);
    }
  }
  const given = loose(report["models"]);
  const used = [...new Set(tasks.flatMap((task) => task.models))].sort();
  // A run that stopped before its report names its models only by what its tasks used, if they used any.
  const strong = words(given["strong"], used.join(", "));
  const roles = Object.fromEntries(Object.entries(loose(given["roles"])).filter((pair): pair is [string, string] => typeof pair[1] === "string"));
  const asked = new Set([strong, words(given["fast"], strong), ...Object.values(roles)]);
  const listed = listOf(report["crews"]).filter((crew): crew is string => typeof crew === "string");
  const crews = [...new Set([...listed, ...tasks.map((task) => task.crew)])];
  const startedAt = words(report["startedAt"]);
  const byTaskAndCrew = new Map<string, Done[]>();
  for (const task of tasks) byTaskAndCrew.set(`${task.id}\u0000${task.crew}`, [...(byTaskAndCrew.get(`${task.id}\u0000${task.crew}`) ?? []), task]);
  const order = [...new Set(tasks.map((task) => task.id))];
  return {
    name: path.basename(folder),
    number: Number(named[3]),
    startedAt: new Date(Number.isNaN(Date.parse(startedAt)) ? stamped(named[1] as string, named[2] as string) : startedAt).toISOString(),
    // The last run in a report is the last to be started, so where that was cut off the benchmark stopped short.
    finished: reported && tasks.at(-1)?.status !== "cut_off",
    cutOff: tasks.filter((task) => task.status === "cut_off").length,
    models: { strong, fast: words(given["fast"], strong), roles },
    answered: given["strong"] === undefined ? [] : used.filter((model) => !asked.has(model)),
    repeats: Math.max(1, Math.floor(amount(report["repeats"])) || 1),
    crews: (crews.length === 0 ? ["team"] : crews).map((crew) => crewOf(crew, tasks.filter((task) => task.crew === crew))),
    tasks: order.flatMap((id) => (crews.length === 0 ? ["team"] : crews).flatMap((crew) => {
      const times = byTaskAndCrew.get(`${id}\u0000${crew}`);
      return times === undefined ? [] : [taskOf(times)];
    })),
  };
}

/** Every run of the benchmark kept in `runsDir`, the runs folder of the live-runs branch, newest first. */
export async function collectRuns(runsDir: string): Promise<ResultRun[]> {
  const entries = await readdir(runsDir, { withFileTypes: true });
  const runs: ResultRun[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const run = await runIn(path.join(runsDir, entry.name));
    if (run !== undefined) runs.push(run);
  }
  return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.number - a.number);
}

/** A model as Switchyard names it, which is enough beside the name it was asked for by. */
const behind = (model: string): string => model.replace(/^switchyard\//, "");

/**
 * The model a run is told from others by. A route's name stays the same when the model behind it is changed, so two
 * runs of a route are the same model's only where the same models answered.
 */
const modelOf = (run: ResultRun): string => (run.answered.length === 0 ? run.models.strong : `${run.models.strong} (${run.answered.map(behind).join(", ")})`);

/** Runs put together by the tasks they gave, and each model and crew over the runs of each set of tasks. */
export function groupRuns(runs: readonly ResultRun[]): ResultGroup[] {
  const groups = new Map<string, { tasks: { id: string; title: string }[]; runs: ResultRun[] }>();
  // A run that stopped short did not give all its tasks, so it is not put beside the runs that did.
  for (const run of runs.filter((one) => one.finished)) {
    const tasks = [...new Map(run.tasks.map((task) => [task.id, { id: task.id, title: task.title }])).values()].sort((a, b) => a.id.localeCompare(b.id));
    if (tasks.length === 0) continue;
    const key = tasks.map((task) => task.id).join("\u0000");
    const group = groups.get(key) ?? { tasks, runs: [] };
    group.runs.push(run);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const models = new Map<string, ResultModel>();
    for (const run of group.runs) {
      for (const crew of run.crews) {
        if (crew.scored === 0) continue;
        const key = `${modelOf(run)}\u0000${crew.crew}`;
        const line = models.get(key) ?? { model: modelOf(run), crew: crew.crew, runs: 0, scored: 0, solved: 0, modelCalls: 0, tokens: 0, durationSec: 0 };
        line.runs += 1;
        line.scored += crew.scored;
        line.solved += crew.solved;
        line.modelCalls += crew.modelCalls;
        line.tokens += crew.tokens;
        line.durationSec += crew.durationSec;
        models.set(key, line);
      }
    }
    return {
      tasks: group.tasks,
      runs: group.runs.map((run) => run.number),
      // The most solved first; of two that solved as much, the one that spent less.
      models: [...models.values()].sort((a, b) => b.solved / b.scored - a.solved / a.scored || a.tokens / a.scored - b.tokens / b.scored || a.model.localeCompare(b.model)),
    };
  });
}

export async function buildResults(runsDir: string, now: Date = new Date()): Promise<Results> {
  const runs = await collectRuns(runsDir);
  return { builtAt: now.toISOString(), runs, groups: groupRuns(runs) };
}

// ------------------------------------------------------------------ the page

/** Written out as text wherever it stands: in an element, or in an attribute. */
export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);

const SEGMENTS = 20;
/** The most runs the graph shows: the newest ones. */
const GRAPH_RUNS = 30;

const thousands = (n: number): string => Math.round(n).toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`): string => `${thousands(n)} ${n === 1 ? one : many}`;
const day = (iso: string): string => new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
const clock = (iso: string): string => `${new Date(iso).toISOString().slice(11, 16)} UTC`;

/** A length of time as a person says it: 45 s, 14 min, 1 h 32 min. */
export function took(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const minutes = Math.round(s / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h${minutes % 60 === 0 ? "" : ` ${minutes % 60} min`}`;
}

const crewWords = (crew: string): string => (crew in CREW_WORDS ? CREW_WORDS[crew as Crew] : crew);
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const percent = (share: number): string => `${Math.round(share * 100)}%`;

/** Twenty segments, lit as far as `share`. What it shows is said in words beside it, so the segments are not read out. */
const meter = (share: number): string => {
  const lit = Math.max(0, Math.min(SEGMENTS, Math.round(share * SEGMENTS)));
  return `<span class="seg" aria-hidden="true">${Array.from({ length: SEGMENTS }, (_, index) => (index < lit ? '<i class="on"></i>' : "<i></i>")).join("")}</span>`;
};

const modelsLine = (run: ResultRun): string => {
  if (run.models.strong === "") return "No model was recorded";
  const roles = Object.entries(run.models.roles).map(([role, model]) => `${role.replace(/_/g, " ")} ${model}`);
  const behindThem = run.answered.length === 0 ? [] : [`answered by ${run.answered.map(behind).join(" and ")}`];
  return [run.models.strong, ...(run.models.fast === run.models.strong ? [] : [`fast ${run.models.fast}`]), ...roles, ...behindThem].join(", ");
};

/** What a crew did over a run, as a line and its meter. */
function crewLine(run: ResultRun, crew: ResultCrew): string {
  const share = crew.scored === 0 ? 0 : crew.solved / crew.scored;
  const steady = run.repeats > 1 && crew.tasks > 1 ? `, ${percent(crew.rate)} give or take ${Math.round(crew.margin * 100)} points` : "";
  return (
    `<div class="meter">` +
    `<p class="meter-label"><span>${escapeHtml(crewWords(crew.crew))}</span><span>${crew.scored === 0 ? "nothing scored" : `${thousands(crew.solved)} of ${plural(crew.scored, run.repeats > 1 ? "run" : "task")} solved${steady}`}</span></p>` +
    meter(share) +
    `<p class="meter-more">${thousands(crew.checksPassed)} of ${plural(crew.checksTotal, "check")} passed, ${plural(crew.modelCalls, "model call")}, ${plural(crew.tokens, "token")}, ${took(crew.durationSec)}</p>` +
    `</div>`
  );
}

const VERDICTS: Record<string, string> = { skipped: "not done", setup_failed: "not installed", cut_off: "cut off", unknown: "not scored" };

/** How one crew did at a task: its verdict, and what it passed and spent. */
function crewAtTask(run: ResultRun, task: ResultTask): string {
  // One the model service never answered was not run at all.
  const unscored = task.status === "cut_off" && task.modelCalls === 0 ? "not run" : VERDICTS[task.status ?? "unknown"] ?? "not scored";
  const verdict =
    task.scored === 0 ? unscored : task.runs > 1 ? `${task.solved} of ${task.scored}` : task.solved === 1 ? "solved" : "failed";
  const lit = task.scored > 0 && task.solved === task.scored;
  const who = run.crews.length > 1 ? `${escapeHtml(capital(crewWords(task.crew)))}. ` : "";
  const each = task.runs > 1 ? " each time, on average" : "";
  const said = task.scored === 0 ? "" : `${thousands(task.checksPassed)} of ${plural(task.checksTotal, "check")} passed. ${plural(task.modelCalls, "model call")}, ${plural(task.tokens, "token")}, ${took(task.durationSec)}${each}.`;
  return `<span class="verdict${lit ? " lit" : ""}">${escapeHtml(verdict)}</span><span class="task-more">${who}${said}</span>`;
}

/** A task, with a line for each crew that did it. */
function taskItem(run: ResultRun, lines: readonly ResultTask[]): string {
  const first = lines[0] as ResultTask;
  const source = first.source === undefined ? "" : ` <a class="task-link" href="${escapeHtml(first.source.link)}">The real change${first.source.repo === "" ? "" : ` in ${escapeHtml(first.source.repo)}`}</a>`;
  return `<li class="task"><span class="task-head"><span class="task-title">${escapeHtml(first.title)}</span>${source}</span>${lines.map((line) => crewAtTask(run, line)).join("")}</li>`;
}

const tasksOf = (run: ResultRun): ResultTask[][] => {
  const byId = new Map<string, ResultTask[]>();
  for (const task of run.tasks) byId.set(task.id, [...(byId.get(task.id) ?? []), task]);
  return [...byId.values()];
};

/** What a reader has to know before a run's numbers: that it stopped short, and what of it the model service left undone. */
function runNote(run: ResultRun): string {
  const said: string[] = [];
  if (!run.finished) said.push(run.tasks.length === 0 ? "This run stopped before it had done any task." : "This run stopped before it finished.");
  if (run.cutOff > 0) {
    const tries = run.tasks.reduce((sum, task) => sum + task.runs, 0);
    const [are, they] = run.cutOff === 1 ? ["is", "it was"] : ["are", "they were"];
    said.push(`${thousands(run.cutOff)} of its ${plural(tries, "try", "tries")} at a task ${are} not counted: the model service stopped answering before ${they} done.`);
  } else if (!run.finished && run.tasks.length > 0) {
    said.push(`What is here is what it had done of ${plural(tasksOf(run).length, "task")} by then.`);
  }
  return said.length === 0 ? "" : `<p class="note">${said.join(" ")}</p>`;
}

function runPanel(run: ResultRun, open: boolean): string {
  const repeats = run.repeats > 1 ? ` Each task ${run.repeats} times, each time on a fresh copy.` : "";
  return (
    `<li><details class="pnl"${open ? " open" : ""}>` +
    `<summary class="pnl-head"><span class="pnl-names"><span class="pnl-title">Benchmark ${run.number}</span>` +
    `<span class="pnl-by">${escapeHtml(day(run.startedAt))}, ${escapeHtml(clock(run.startedAt))}. ${escapeHtml(modelsLine(run))}</span></span><span class="fold-mark" aria-hidden="true"></span></summary>` +
    // Who did the tasks, in the order each task was given them, where that is more than the team once.
    `<div class="pnl-body">${runNote(run)}${run.crews.length > 1 || run.repeats > 1 ? `<p class="pnl-line">${escapeHtml(capital(run.crews.map((crew) => crewWords(crew.crew)).join(", then ")))}.${escapeHtml(repeats)}</p>` : ""}` +
    (run.tasks.length === 0 ? "" : run.crews.map((crew) => crewLine(run, crew)).join("") + `<h3 class="sub">Each task</h3><ul class="tasks">${tasksOf(run).map((lines) => taskItem(run, lines)).join("")}</ul>`) +
    `</div></details></li>`
  );
}

function groupSection(group: ResultGroup, index: number): string {
  const titles = group.tasks.map((task) => `<li>${escapeHtml(task.title)}</li>`).join("");
  const lines = group.models
    .map((line) => {
      const share = line.scored === 0 ? 0 : line.solved / line.scored;
      return (
        `<li class="meter"><p class="meter-label"><span>${escapeHtml(line.model)}, ${escapeHtml(crewWords(line.crew))}</span><span>${thousands(line.solved)} of ${thousands(line.scored)} solved</span></p>` +
        meter(share) +
        `<p class="meter-more">Over ${plural(line.runs, "run")}: ${percent(share)} solved, ${thousands(line.tokens / line.scored)} tokens and ${took(line.durationSec / line.scored)} a task</p></li>`
      );
    })
    .join("");
  return (
    `<section class="pnl group" aria-labelledby="group-${index}">` +
    `<div class="pnl-head"><span class="pnl-names"><h3 class="pnl-title" id="group-${index}">${plural(group.tasks.length, "task")}</h3>` +
    `<span class="pnl-by">${group.runs.length === 1 ? "Benchmark" : "Benchmarks"} ${group.runs.slice().sort((a, b) => a - b).join(", ")}</span></span></div>` +
    `<div class="pnl-body"><ul class="models">${lines}</ul>` +
    `<details class="more"><summary><span class="fold-mark" aria-hidden="true"></span>Which tasks</summary><ul class="titles">${titles}</ul></details></div></section>`
  );
}

/** The team's share solved, run by run, oldest on the left: a column of segments a run, its number under it. */
function graph(runs: readonly ResultRun[]): string {
  const shown = runs.slice(0, GRAPH_RUNS).reverse();
  if (shown.length === 0) return "";
  const lead = (run: ResultRun): ResultCrew | undefined => run.crews.find((crew) => crew.crew === "team") ?? run.crews[0];
  const said = shown.map((run) => {
    const crew = lead(run);
    return `Benchmark ${run.number}, ${crew === undefined || crew.scored === 0 ? "nothing scored" : `${crew.solved} of ${crew.scored}`}${run.finished ? "" : ", stopped short"}`;
  });
  // Every number fits under its column up to ten runs. Past that, the first, the last and every fifth.
  const numbered = (index: number): boolean => shown.length <= 10 || index === 0 || index === shown.length - 1 || (index + 1) % 5 === 0;
  const columns = shown
    .map((run, index) => {
      const crew = lead(run);
      const lit = crew === undefined || crew.scored === 0 ? 0 : Math.round((crew.solved / crew.scored) * SEGMENTS);
      const segments = Array.from({ length: SEGMENTS }, (_, at) => (at >= SEGMENTS - lit ? '<i class="on"></i>' : "<i></i>")).join("");
      return `<span class="col${run.finished ? "" : " short"}"><span class="bars">${segments}</span><span class="num">${numbered(index) ? run.number : ""}</span></span>`;
    })
    .join("");
  return (
    `<figure class="graph-wrap">` +
    `<div class="graph" role="img" aria-label="${escapeHtml(`Share of tasks solved by the team, run by run, oldest first: ${said.join("; ")}.`)}">${columns}</div>` +
    `<figcaption class="legend">Each column is one run of the benchmark, numbered as the workflow numbers it and lit as far as the share of its tasks the team solved: all twenty segments is every task.${shown.some((run) => !run.finished) ? " A half-lit column is a run that stopped before it finished." : ""}${runs.length > GRAPH_RUNS ? ` These are the newest ${GRAPH_RUNS} runs.` : ""}</figcaption>` +
    `</figure>`
  );
}

/** The newest run that scored anything, read off the display. */
function latest(run: ResultRun): string {
  const crew = run.crews.find((one) => one.crew === "team" && one.scored > 0) ?? run.crews.find((one) => one.scored > 0) ?? (run.crews[0] as ResultCrew);
  return (
    `<section class="pnl" aria-labelledby="latest">` +
    `<div class="pnl-head"><span class="pnl-names"><h2 class="pnl-title" id="latest">Latest result</h2><span class="pnl-by">Benchmark ${run.number}, ${escapeHtml(day(run.startedAt))}. ${escapeHtml(modelsLine(run))}</span></span></div>` +
    `<div class="pnl-body">${runNote(run)}` +
    `<p class="readout"><span class="big">${thousands(crew.solved)} of ${thousands(crew.scored)}</span> <span class="readout-what">${crew.scored === 1 ? (run.repeats > 1 ? "run" : "task") : run.repeats > 1 ? "runs" : "tasks"} solved by ${escapeHtml(crewWords(crew.crew))}</span></p>` +
    run.crews.map((one) => crewLine(run, one)).join("") +
    `</div></section>`
  );
}

const CSS = `
:root { color-scheme: dark; --bg: #020402; --ink: #b9f08a; --mid: #6aa655; --ghost: rgba(185, 240, 138, 0.16); --over: rgba(185, 240, 138, 0.16); }
@media (prefers-color-scheme: light) {
  :root { color-scheme: light; --bg: #a3b18a; --ink: #161c10; --mid: #2f3a22; --ghost: rgba(22, 28, 16, 0.14); --over: rgba(22, 28, 16, 0.07); }
}
*, *::before, *::after { box-sizing: border-box; }
html { background: var(--bg); }
body { margin: 0; background: var(--bg); color: var(--ink); font-family: "VT323", "Courier New", monospace; font-size: 22px; line-height: 27px; -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
::selection { background: var(--ink); color: var(--bg); }
a { color: var(--ink); text-decoration-thickness: 2px; text-underline-offset: 3px; }
a:hover { background: var(--ink); color: var(--bg); text-decoration: none; }
a:focus-visible, summary:focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; }
.glass { position: fixed; inset: 0; z-index: 40; pointer-events: none; opacity: 0.26; background-image: linear-gradient(var(--bg) 1px, transparent 1px), linear-gradient(90deg, var(--bg) 1px, transparent 1px); background-size: 3px 3px; }
.skip { position: absolute; left: 15px; top: -120px; z-index: 60; padding: 9px 15px; background: var(--ink); color: var(--bg); font-size: 26px; text-transform: uppercase; text-decoration: none; }
.skip:focus { top: 12px; }
.page { max-width: 960px; margin: 0 auto; padding: max(12px, env(safe-area-inset-top, 0px)) max(15px, env(safe-area-inset-right, 0px)) max(30px, env(safe-area-inset-bottom, 0px)) max(15px, env(safe-area-inset-left, 0px)); }
.top { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 9px 21px; padding: 9px 0 15px; border-bottom: 3px solid var(--ink); }
.wordmark { margin: 0; font-size: 48px; line-height: 48px; text-transform: uppercase; }
.ways { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0; padding: 0; list-style: none; font-size: 22px; text-transform: uppercase; }
h1 { margin: 24px 0 0; font-size: 36px; line-height: 36px; font-weight: 400; text-transform: uppercase; }
.lead { max-width: 66ch; margin: 12px 0 0; }
h2.part { margin: 36px 0 0; font-size: 30px; line-height: 30px; font-weight: 400; text-transform: uppercase; }
.part-says { max-width: 66ch; margin: 6px 0 0; font-size: 20px; line-height: 24px; color: var(--mid); }
.pnl { min-width: 0; margin: 15px 0 0; border: 3px solid var(--ink); }
.pnl-head { display: flex; align-items: flex-end; gap: 12px; min-height: 60px; padding: 9px 15px 9px 12px; border-bottom: 3px solid var(--ink); list-style: none; }
.pnl-head::-webkit-details-marker { display: none; }
details.pnl:not([open]) > .pnl-head { border-bottom: 0; }
summary.pnl-head { cursor: pointer; }
summary.pnl-head:hover { background: var(--over); }
.pnl-names { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.pnl-title { margin: 0; font-size: 30px; line-height: 30px; font-weight: 400; text-transform: uppercase; overflow-wrap: anywhere; }
.pnl-by { margin: 3px 0 0; font-size: 20px; line-height: 24px; color: var(--mid); overflow-wrap: anywhere; }
.pnl-body { padding: 15px 18px 18px; }
.pnl-line { margin: 0 0 9px; }
.fold-mark { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 27px; height: 27px; border: 3px solid var(--ink); font-size: 24px; line-height: 18px; }
.fold-mark::before { content: "+"; }
details[open] > summary .fold-mark::before { content: "-"; }
.readout { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 15px; margin: 0 0 12px; }
.big { font-size: 66px; line-height: 60px; text-transform: uppercase; }
.readout-what { font-size: 24px; text-transform: uppercase; }
.meter { min-width: 0; margin: 12px 0 0; }
.meter-label { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 12px; margin: 0; font-size: 20px; line-height: 24px; }
.meter-label > span:first-child { color: var(--mid); text-transform: uppercase; }
.seg { display: flex; gap: 3px; height: 15px; margin-top: 3px; }
.seg > i { flex: 1 1 0; background: var(--ghost); }
.seg > i.on { background: var(--ink); }
.meter-more { margin: 3px 0 0; font-size: 20px; line-height: 24px; color: var(--mid); }
.graph-wrap { margin: 18px 0 0; }
.graph { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 39px); gap: 3px; justify-content: start; }
.col { display: flex; flex-direction: column; min-width: 0; }
.bars { display: grid; grid-template-rows: repeat(${SEGMENTS}, 6px); gap: 3px; }
.bars > i { background: var(--ghost); }
.bars > i.on { background: var(--ink); }
.col.short .bars > i.on { background: var(--mid); }
.num { height: 24px; margin-top: 3px; font-size: 18px; line-height: 24px; text-align: center; color: var(--mid); overflow: visible; white-space: nowrap; }
.legend { max-width: 66ch; margin: 9px 0 0; font-size: 20px; line-height: 24px; color: var(--mid); }
.models, .runs, .tasks, .titles { margin: 0; padding: 0; list-style: none; }
.runs > li { margin: 0; }
.sub { margin: 18px 0 6px; font-size: 24px; line-height: 27px; font-weight: 400; text-transform: uppercase; }
.tasks { display: grid; grid-template-columns: max-content minmax(0, 1fr); column-gap: 15px; }
.task { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; row-gap: 6px; padding: 9px 0; }
.task-head { grid-column: 1 / -1; min-width: 0; overflow-wrap: anywhere; }
.task-link { margin-left: 9px; font-size: 20px; white-space: nowrap; }
.task + .task { border-top: 3px dotted var(--ghost); }
.verdict { justify-self: start; align-self: start; padding: 0 6px; border: 3px solid var(--ghost); font-size: 20px; line-height: 24px; text-transform: uppercase; white-space: nowrap; color: var(--mid); }
.verdict.lit { border-color: var(--ink); background: var(--ink); color: var(--bg); }
.task-title { font-size: 22px; }
.task-more { min-width: 0; font-size: 20px; line-height: 24px; color: var(--mid); overflow-wrap: anywhere; }
.note { margin: 0 0 12px; padding: 6px 12px; border: 3px solid var(--ink); }
.more { margin: 15px 0 0; }
.more > summary { display: inline-flex; align-items: center; gap: 12px; min-height: 45px; cursor: pointer; list-style: none; font-size: 22px; text-transform: uppercase; }
.more > summary::-webkit-details-marker { display: none; }
.titles { margin: 6px 0 0; font-size: 20px; line-height: 24px; color: var(--mid); }
.titles > li::before { content: "> "; }
.empty { margin: 15px 0 0; padding: 15px 18px; border: 3px solid var(--ghost); }
.foot { margin: 36px 0 0; padding-top: 12px; border-top: 3px solid var(--ink); font-size: 20px; line-height: 24px; color: var(--mid); }
.foot p { max-width: 66ch; margin: 6px 0 0; }
@media (max-width: 560px) {
  .wordmark { font-size: 42px; line-height: 42px; }
  .big { font-size: 54px; line-height: 51px; }
  .tasks { grid-template-columns: minmax(0, 1fr); }
  .task-link { display: inline-block; margin-left: 0; white-space: normal; }
  .pnl-body { padding: 12px 12px 15px; }
}
@media print { .glass { display: none; } }
`;

export interface PageOptions {
  /** VT323, the display's typeface, as a woff2 file: written into the page, so that it asks nothing of another site. */
  font?: Uint8Array;
}

/** The page, as one HTML document with everything it needs in it. */
export function resultsPage(results: Results, options: PageOptions = {}): string {
  const { runs, groups } = results;
  const font =
    options.font === undefined
      ? ""
      : `/* VT323 by Peter Hull, under the SIL Open Font License 1.1: OFL.txt beside this page. */\n@font-face { font-family: "VT323"; src: url(data:font/woff2;base64,${Buffer.from(options.font).toString("base64")}) format("woff2"); font-weight: 400; font-style: normal; font-display: block; }\n`;
  const scored = (run: ResultRun): boolean => run.crews.some((crew) => crew.scored > 0);
  const newest = runs.find((run) => run.finished && scored(run)) ?? runs.find(scored);
  const body =
    runs.length === 0
      ? `<p class="empty">No run of the benchmark has been kept yet. Each one is listed here once it has.</p>`
      : (newest === undefined ? "" : latest(newest)) +
        `<h2 class="part">Solved, run by run</h2><p class="part-says">How the team did each time the benchmark ran. Runs differ in their models and sometimes in their tasks, which each run below says.</p>` +
        graph(runs) +
        `<h2 class="part">Each model on the same tasks</h2><p class="part-says">A share solved means something beside another only where both runs gave the same tasks, so models are put side by side here for each set of tasks, the most solved first. A run that stopped short is left out.</p>` +
        groups.map((group, index) => groupSection(group, index + 1)).join("") +
        `<h2 class="part" id="runs">Every run</h2><p class="part-says">Newest first. Open one to see each task: how many of its hidden checks passed, and what it cost.</p>` +
        `<ul class="runs">${runs.map((run, index) => runPanel(run, index === 0)).join("")}</ul>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#020402" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#a3b18a" media="(prefers-color-scheme: light)">
<meta name="description" content="Every run of Ensemble's benchmark: the tasks a team of AI agents solved by checks it never saw, and the model calls, tokens and time it took, run by run and model by model.">
<title>Ensemble: benchmark results</title>
<style>
${font}${CSS}</style>
</head>
<body>
<a class="skip" href="#main">Skip to the results</a>
<div class="glass" aria-hidden="true"></div>
<div class="page">
<header class="top">
<p class="wordmark">Ensemble</p>
<nav aria-label="Ensemble on this site"><ul class="ways"><li><a href="/work/ensemble/">The case study</a></li><li><a href="/ensemble/">Recorded runs</a></li></ul></nav>
</header>
<main id="main">
<h1>Benchmark results</h1>
<p class="lead">Ensemble is a team of AI agents in a startup's roles that plans, builds, tests and reviews a change to a codebase. Its benchmark gives the team tasks it is scored on by checks it never sees: features and bug fixes in sample projects, and real changes from public repositories, checked by the tests that came with each change. A task counts as solved only when every one of its hidden checks passes. Here is every run of the benchmark, newest first.</p>
${body}
</main>
<footer class="foot">
<p>Built ${escapeHtml(day(results.builtAt))} at ${escapeHtml(clock(results.builtAt))} from the reports the Benchmark workflow keeps, ${plural(runs.length, "run")} in all. The same numbers are in <a href="results.json">results.json</a>.</p>
<p>This page runs no scripts, asks no other site for anything and keeps nothing.${options.font === undefined ? "" : ` Set in VT323, under the <a href="OFL.txt">SIL Open Font License</a>.`}</p>
</footer>
</div>
</body>
</html>
`;
}
