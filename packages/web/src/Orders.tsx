/**
 * Standing orders: requests that start by themselves, at set times or when an issue is labelled.
 *
 * One screen lists them, with what each did lately and the keys that act on it. Another is the form that adds
 * or changes one. An order starts a run the way a press on Start does, so this screen says nothing a run's own
 * page does not: it says when the next one starts, and why one did not.
 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, getOrders, getState, orderNow, removeOrder, saveOrder, turnOrder, type OrderNote, type OrderView, type OrdersView, type ServerState, type StartRequest } from "./data.js";
import { Key, Notice, Panel, Robot, Tag, plural } from "./lcd/ui.js";
import { Shell } from "./Shell.js";
import { useApp } from "./store.js";

const when = (iso: string): string => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** A moment as the clock of a time zone shows it. */
const onClock = (iso: string, zone: string | undefined): string =>
  new Intl.DateTimeFormat([], { ...(zone === undefined ? {} : { timeZone: zone }), weekday: "long", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

const clipped = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

/** How the last run an order started stands, in a few words. */
function standing(run: NonNullable<OrderView["lastRun"]>): ReactNode {
  if (run.live && (run.status === "awaiting_approval" || run.asks > 0)) return <Tag alarm>Needs you</Tag>;
  switch (run.status) {
    case "running":
    case "awaiting_approval":
      return "It is still going.";
    case "succeeded":
      return "It finished.";
    case "rejected":
      return "You sent its plan back.";
    case "escalated":
      return "It asked for help.";
    case "interrupted":
      return "It was interrupted.";
    default:
      return "It stopped short.";
  }
}

function NoteLine({ note }: { note: OrderNote }): ReactNode {
  const again = note.times !== undefined && note.times > 1 ? ` This has happened ${note.times} times in a row.` : "";
  const issue = note.issue === undefined ? "" : ` for issue #${note.issue}`;
  return (
    <li>
      <span className="lbl">{when(note.at)}</span>{" "}
      {note.what === "started" ? (
        <>
          {note.run === undefined ? "Started a run" : <a href={`#run-${note.run}`}>Started a run</a>}
          {issue}
          {note.by === "you" ? ", at your press." : "."}
        </>
      ) : note.what === "skipped" ? (
        <>
          Skipped. {note.why}
          {again}
        </>
      ) : (
        <>
          Could not start{issue}. {note.why}
          {again}
        </>
      )}
    </li>
  );
}

/** One order: when it starts next, what it did lately, and the keys that act on it. */
function OrderCard({ order, looksEvery, onView, onRemoved }: { order: OrderView; looksEvery: number; onView: (next: OrdersView) => void; onRemoved: (name: string) => void }): ReactNode {
  const { refresh } = useApp();
  const [busy, setBusy] = useState<"" | "now" | "turn" | "remove">("");
  const [error, setError] = useState("");
  const [note, setNote] = useState<ReactNode>("");
  /** What a press came to when it started nothing: said plainly, and not as something done. */
  const [said, setSaid] = useState("");
  const [removing, setRemoving] = useState(false);
  const trigger = order.trigger;
  const request = order.request;
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const act = async (what: "now" | "turn" | "remove", work: () => Promise<void>): Promise<void> => {
    setError("");
    setNote("");
    setSaid("");
    setBusy(what);
    try {
      await work();
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setBusy("");
  };
  const now = (): Promise<void> =>
    act("now", async () => {
      const next = await orderNow(order.id);
      onView(next);
      refresh();
      const run = next.went.run;
      // A run started by this press is the owner's own: they are taken to it, as from the start form.
      if (run !== undefined && trigger.kind === "times") {
        window.location.hash = `#run-${run.id}`;
        return;
      }
      if (run === undefined) setSaid(next.went.said);
      else setNote(<>{next.went.said} <a href={`#run-${run.id}`}>See the run</a>.</>);
    });
  const turn = (): Promise<void> =>
    act("turn", async () => {
      const next = await turnOrder(order.id, !order.on);
      onView(next);
      setNote(order.on ? "Turned off. It starts nothing until you turn it on again." : "Turned on. It counts from now: what it missed while it was off is not made up.");
    });
  const remove = (): Promise<void> =>
    act("remove", async () => {
      onView(await removeOrder(order.id));
      onRemoved(order.name);
    });

  return (
    <Panel level={2} title={order.name} by={`${order.when}. ${order.project}.`} side={order.on ? <Tag>On</Tag> : <Tag dim>Off</Tag>}>
      <ul className="lines">
        {!order.on && <li>It is off, and starts nothing until you turn it on.</li>}
        {order.on && trigger.kind === "times" && order.dueAt !== undefined && (
          <li>
            Next start: {onClock(order.dueAt, trigger.zone)}
            {here !== trigger.zone && onClock(order.dueAt, undefined) !== onClock(order.dueAt, trigger.zone) ? `, which is ${onClock(order.dueAt, undefined)} where you are.` : "."}
          </li>
        )}
        {order.on && trigger.kind === "issues" && (
          <li>
            It looks at the issues of {trigger.repo} every {looksEvery} minutes{order.lookedAt === undefined ? ", and has not looked yet" : `, and last looked ${when(order.lookedAt)}`}. It has taken {plural(order.taken, "issue")}, and
            starts {trigger.mostPerDay === 1 ? "one run" : `${trigger.mostPerDay} runs`} a day at most.
          </li>
        )}
        {trigger.kind === "times" && request.source !== "demo" && <li>It asks the team: "{clipped(request.title ?? "", 200)}"</li>}
        {trigger.kind === "times" && request.source === "demo" && <li>It runs the demo: scripted replies, at no cost.</li>}
        {trigger.kind === "issues" && (request.body ?? "") !== "" && <li>With every issue it tells the team: "{clipped(request.body ?? "", 200)}"</li>}
        {order.lastRun !== undefined && (
          <li>
            Its last run: <a href={`#run-${order.lastRun.id}`}>{order.lastRun.title}</a>, started {when(order.lastRun.startedAt)}. {standing(order.lastRun)}
          </li>
        )}
      </ul>
      {order.on && order.trouble !== undefined && <Notice>{order.trouble}</Notice>}
      {order.on && order.waiting !== undefined && (
        <Notice>
          <span>
            {order.waiting} {order.lastRun?.live === true && <a href={`#run-${order.lastRun.id}`}>Go to that run</a>}
          </span>
        </Notice>
      )}

      {order.notes.length > 0 && (
        <>
          <h3 className="sub">What it did lately</h3>
          <ul className="lines">
            {order.notes.map((one, index) => (
              <NoteLine key={`${one.at}-${index}`} note={one} />
            ))}
          </ul>
        </>
      )}

      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
      <div className="keys end">
        <Key type="button" className="btn on" onClick={() => void now()} busy={busy !== ""}>
          {trigger.kind === "times" ? (busy === "now" ? "Starting" : "Start it now") : busy === "now" ? "Looking" : "Look now"}
        </Key>
        <Key type="button" className="btn" onClick={() => void turn()} busy={busy !== ""}>
          {order.on ? "Turn it off" : "Turn it on"}
        </Key>
        <a className="btn" href={`#order-${order.id}`}>
          Change
        </a>
        {removing ? (
          <>
            <Key type="button" className="btn" onClick={() => void remove()} busy={busy !== ""}>
              {busy === "remove" ? "Removing" : `Yes, remove ${order.name}`}
            </Key>
            <Key type="button" className="btn" onClick={() => setRemoving(false)} busy={busy !== ""}>
              Keep it
            </Key>
          </>
        ) : (
          <Key type="button" className="btn" onClick={() => setRemoving(true)} busy={busy !== ""}>
            Remove
          </Key>
        )}
      </div>
      {removing && <p className="hint">Removing it stops it from starting anything more. The runs it started stay as they are.</p>}
      {trigger.kind === "times" && !removing && <p className="hint">Start it now starts the run at your press, like a run from the start form. The next start stays when it was.</p>}
      <p className="saved" role="status">
        {note}
      </p>
      <p className="said" role="status">
        {said}
      </p>
    </Panel>
  );
}

/** Every standing order, and the way to add one. */
export function OrdersHome(): ReactNode {
  const { state } = useApp();
  const [view, setView] = useState<OrdersView | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = "Standing orders · Ensemble";
    let gone = false;
    const look = (): void =>
      void getOrders().then(
        (found) => {
          if (gone) return;
          // Most looks find nothing new. Keeping what is held saves a redraw under someone's hands.
          setView((held) => (held !== null && JSON.stringify(held) === JSON.stringify(found) ? held : found));
          setError("");
        },
        (problem: unknown) => !gone && setError(problem instanceof ApiError ? problem.message : "The orders could not be loaded."),
      );
    look();
    // An order acts while this screen is open: a time comes round, an issue is taken.
    const timer = window.setInterval(look, 15_000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, []);

  const orders = view?.orders ?? [];
  const full = view !== null && orders.length >= view.most;
  return (
    <Shell skip="Skip to the orders" form>
      <h1 className="page-title" ref={heading} tabIndex={-1}>
        Standing orders
      </h1>
      <p className="lead">
        Requests that start by themselves: at set times, or when an issue is given a label. Each one starts a run the way your own press does. The team works on a
        copy, today's limits hold, and its plan waits for you before any code is written.
      </p>
      <div className="keys end">
        {full ? (
          <span className="lbl">There are {view.most} orders, which is as many as there can be.</span>
        ) : (
          <a className="btn on" href="#order-new">
            Add an order
          </a>
        )}
      </div>
      <p className="saved" role="status">
        {note}
      </p>
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
      {state?.notify !== null && state?.notify !== undefined && !state.notify.on && orders.some((order) => order.on) && (
        <Notice>
          <span>
            Nothing tells you when one of these runs has a plan for you to approve, so it waits until you look. <a href="#settings">Turn on messages to your phone in Settings</a>.
          </span>
        </Notice>
      )}

      {view === null ? (
        !error && <p className="prose" style={{ marginTop: 18 }}>Loading the orders.</p>
      ) : orders.length === 0 ? (
        <Panel level={2} title="None yet" unlit>
          <div className="empty" style={{ padding: 0 }}>
            <Robot seat="product-owner" stance="wait" />
            <div>
              <p className="prose">
                Nothing starts by itself. An order is a request you write once: the team takes it up every weekday morning, say, or whenever you label an issue on a
                repository. Try one with the demo first: it costs nothing.
              </p>
            </div>
          </div>
        </Panel>
      ) : (
        orders.map((order) => (
          <OrderCard
            key={order.id}
            order={order}
            looksEvery={view.looksEvery}
            onView={setView}
            onRemoved={(name) => {
              setNote(`Removed ${name}.`);
              // The card is gone, and the focus with it: it goes to the head of the screen.
              heading.current?.focus();
            }}
          />
        ))
      )}
    </Shell>
  );
}

/** Monday first, as a working week is read. The number is the day as the server counts it, from Sunday. */
const DAYS: { day: number; short: string; name: string }[] = [
  { day: 1, short: "Mo", name: "Monday" },
  { day: 2, short: "Tu", name: "Tuesday" },
  { day: 3, short: "We", name: "Wednesday" },
  { day: 4, short: "Th", name: "Thursday" },
  { day: 5, short: "Fr", name: "Friday" },
  { day: 6, short: "Sa", name: "Saturday" },
  { day: 0, short: "Su", name: "Sunday" },
];

/** Whether what was typed names a repository: owner/name, or its address on GitHub. The server checks the same. */
const isRepo = (typed: string): boolean => /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(typed.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, ""));

/** Whether what was typed names a time zone this browser knows. The server checks against its own list. */
const isZone = (typed: string): boolean => {
  if (typed.trim() === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: typed.trim() });
    return true;
  } catch {
    return false;
  }
};

type Kind = "times" | "issues";
type Source = StartRequest["source"];

const EMPTY = { name: "", at: "07:00", zone: "", repo: "", label: "ensemble", authors: "", most: "3", title: "", body: "", folder: "", workRepo: "", setup: "", testCommand: "", testDir: "" };

/** The form that adds an order, or changes one. */
export function OrderEdit({ id: orderId }: { id?: string }): ReactNode {
  const [state, setState] = useState<ServerState | null>(null);
  const [kind, setKind] = useState<Kind>("times");
  const [source, setSource] = useState<Source>("sample");
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [values, setValues] = useState({ ...EMPTY, zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<"loading" | "here" | "gone">(orderId === undefined ? "here" : "loading");
  const [limits, setLimits] = useState({ watching: 0, mostWatching: 6, looksEvery: 10 });
  const formId = useId();
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    document.title = `${orderId === undefined ? "Add a standing order" : "Change a standing order"} · Ensemble`;
    void getState().then((got) => {
      setState(got);
      // A new order starts where a first run would: on the sample, or on the demo where no model can be asked.
      if (orderId === undefined) setSource(!got.canRunModels ? "demo" : got.samples.length === 0 ? "folder" : "sample");
    }, () => {});
    void getOrders().then(
      (view) => {
        setLimits({ watching: view.orders.filter((order) => order.trigger.kind === "issues" && order.id !== orderId).length, mostWatching: view.mostWatching, looksEvery: view.looksEvery });
        if (orderId === undefined) return;
        const order = view.orders.find((one) => one.id === orderId);
        if (order === undefined) return setFound("gone");
        const { trigger, request } = order;
        setKind(trigger.kind);
        setSource(request.source);
        if (trigger.kind === "times") setDays(trigger.days);
        setValues((v) => ({
          ...v,
          name: order.name,
          ...(trigger.kind === "times" ? { at: trigger.at, zone: trigger.zone } : { repo: trigger.repo, label: trigger.label, authors: trigger.authors.join(", "), most: String(trigger.mostPerDay) }),
          title: request.title ?? "",
          body: request.body ?? "",
          folder: request.folder ?? "",
          workRepo: trigger.kind === "times" ? (request.repo ?? "") : "",
          setup: request.setup ?? "",
          testCommand: request.source === "sample" ? "" : (request.testCommand ?? ""),
          testDir: request.testDir ?? "",
        }));
        setFound("here");
      },
      () => orderId !== undefined && setFound("gone"),
    );
  }, [orderId]);

  const set = (name: keyof typeof values) => (event: { target: { value: string } }) => {
    setValues((v) => ({ ...v, [name]: event.target.value }));
    // What the server said about the form as it was is no longer about the form as it is.
    setFailure("");
  };
  const id = (name: string): string => `${formId}-${name}`;
  const describedBy = (name: string): string => [id(`${name}-hint`), errors[name] ? id(`${name}-error`) : ""].filter(Boolean).join(" ");
  const field = (name: keyof typeof values, label: string, hint: ReactNode, more: { area?: boolean; plain?: boolean; short?: boolean; numeric?: boolean } = {}): ReactNode => (
    <div className="fld">
      <label htmlFor={id(name)}>{label}</label>
      <p className="hint" id={id(`${name}-hint`)}>
        {hint}
      </p>
      {more.area ? (
        <textarea id={id(name)} className="low" value={values[name]} onChange={set(name)} aria-describedby={describedBy(name)} />
      ) : (
        <input
          id={id(name)}
          type="text"
          className={more.short ? "short" : undefined}
          value={values[name]}
          onChange={set(name)}
          aria-describedby={describedBy(name)}
          aria-invalid={errors[name] === undefined ? undefined : true}
          {...(more.numeric ? { inputMode: "numeric" as const } : {})}
          {...(more.plain ? { autoComplete: "off", autoCapitalize: "off", spellCheck: false } : {})}
        />
      )}
      {errors[name] && (
        <p className="err" id={id(`${name}-error`)} role="alert">
          {errors[name]}
        </p>
      )}
    </div>
  );
  const choice = <T extends string>(group: string, value: T, chosen: T, choose: (next: T) => void, name: string, hint: string): ReactNode => (
    <label className="choice">
      <input type="radio" name={`${formId}-${group}`} checked={chosen === value} onChange={() => choose(value)} />
      <span>
        <strong>{name}</strong>
        <span className="hint">{hint}</span>
      </span>
    </label>
  );

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const wrong: Record<string, string> = {};
    if (values.name.trim() === "") wrong["name"] = "Give the order a name, to tell it from the others.";
    if (kind === "times") {
      if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(values.at.trim())) wrong["at"] = "Give the time on a 24-hour clock, such as 07:30.";
      if (!isZone(values.zone)) wrong["zone"] = "Give the time zone by its name, such as America/Denver.";
      if (source === "folder" && values.folder.trim() === "") wrong["folder"] = "Give the folder the team should work on a copy of.";
      if (source === "github" && !isRepo(values.workRepo)) wrong["workRepo"] = "Give the repository as owner/name, for example octocat/hello-world.";
      if (source !== "demo" && values.title.trim() === "") wrong["title"] = "Say what the team should do, each time this starts.";
    } else {
      if (!isRepo(values.repo)) wrong["repo"] = "Give the repository as owner/name, for example octocat/hello-world.";
      if (values.label.trim() === "") wrong["label"] = "Give the label an issue has to carry.";
      if (!/^([1-9]|10)$/.test(values.most.trim())) wrong["most"] = "Give a whole number from 1 to 10.";
    }
    setErrors(wrong);
    setFailure("");
    const first = Object.keys(wrong)[0];
    if (first !== undefined) {
      window.setTimeout(() => document.getElementById(id(first))?.focus());
      return;
    }
    setBusy(true);
    const commands = { ...(values.setup.trim() ? { setup: values.setup.trim() } : {}), ...(values.testCommand.trim() ? { testCommand: values.testCommand.trim() } : {}), ...(values.testDir.trim() ? { testDir: values.testDir.trim() } : {}) };
    try {
      await saveOrder({
        ...(orderId === undefined ? {} : { id: orderId }),
        name: values.name.trim(),
        ...(kind === "times"
          ? {
              trigger: { kind, days, at: values.at.trim(), zone: values.zone.trim() },
              request:
                source === "demo"
                  ? { source }
                  : {
                      source,
                      ...(source === "sample" ? { sample: state?.samples[0] ?? "" } : source === "github" ? { repo: values.workRepo.trim(), ...commands } : { folder: values.folder.trim(), ...commands }),
                      title: values.title.trim(),
                      body: values.body.trim(),
                    },
            }
          : {
              trigger: { kind, repo: values.repo.trim(), label: values.label.trim(), authors: values.authors.split(/[\s,]+/).filter((author) => author !== ""), mostPerDay: Number(values.most.trim()) },
              request: { body: values.body.trim(), ...commands },
            }),
      });
      window.location.hash = "#orders";
    } catch (problem) {
      // The key that was pressed keeps the focus, and what went wrong is said aloud from where it is written.
      setFailure(problem instanceof ApiError ? problem.message : "The order could not be saved.");
      setBusy(false);
    }
  };

  const real = state?.canRunModels === true;
  const title = orderId === undefined ? "Add a standing order" : "Change a standing order";
  const tooMany = kind === "issues" && limits.watching >= limits.mostWatching;
  if (found === "gone") {
    return (
      <Shell skip="Skip to the message" form>
        <Panel level={1} title="That order is gone">
          <p className="prose">There is no standing order at this address. It may have been removed.</p>
          <div className="keys end">
            <a className="btn on" href="#orders">
              Back to the orders
            </a>
          </div>
        </Panel>
      </Shell>
    );
  }
  return (
    <Shell skip="Skip to the form" form>
      <Panel level={1} title={title} seat="product-owner" stance="wait" by="A request the team takes up without your press.">
        {found === "loading" ? (
          <p className="prose">Loading the order.</p>
        ) : (
          <form onSubmit={(event) => void submit(event)} noValidate>
            {field("name", "Name", "What you will call it, such as Morning check.")}

            <fieldset className="fld">
              <legend>When does it start?</legend>
              {choice("kind", "times", kind, setKind, "At set times", "On the days and at the time you choose.")}
              {choice("kind", "issues", kind, setKind, "When an issue is labelled", "On a public GitHub repository. The issue becomes the request.")}
            </fieldset>

            {kind === "times" && (
              <>
                <fieldset className="fld">
                  <legend>Days</legend>
                  <p className="hint" id={id("days-hint")}>
                    {days.length === 0 || days.length === 7 ? "Every day." : `${days.length === 1 ? "One day" : `${days.length} days`} a week.`} With none chosen it starts every day.
                  </p>
                  <div className="pick days">
                    {DAYS.map((one) => (
                      <label key={one.day}>
                        <input
                          type="checkbox"
                          checked={days.includes(one.day)}
                          onChange={(event) => setDays(DAYS.map((known) => known.day).filter((known) => (known === one.day ? event.target.checked : days.includes(known))))}
                          aria-describedby={id("days-hint")}
                        />
                        <span aria-hidden="true">{one.short}</span>
                        <span className="sr">{one.name}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                {field("at", "Time", "On a 24-hour clock, such as 07:00 or 18:30.", { plain: true, short: true, numeric: false })}
                {field("zone", "Time zone", `The clock those times are on, by its name. Where you are now it is ${here}.`, { plain: true })}

                <fieldset className="fld">
                  <legend>What should the team work on?</legend>
                  {real && (state?.samples.length ?? 0) > 0 && choice("source", "sample", source, setSource, "The sample project", "A small to-do list with its own tests.")}
                  {real && choice("source", "folder", source, setSource, "A copy of a folder on this computer", "Copied afresh each time. Nothing in the folder is changed.")}
                  {real && choice("source", "github", source, setSource, "A copy of a public GitHub repository", "Fetched afresh each time, without any sign-in. Nothing is pushed back.")}
                  {choice("source", "demo", source, setSource, "The demo", "Scripted replies, no key and no cost. A way to try an order out.")}
                </fieldset>
                {!real && state !== null && <Notice>No model key is saved, so an order can only run the demo for now.</Notice>}
                {source === "folder" && field("folder", "Folder", "The full path, for example /Users/you/projects/my-app.", { plain: true })}
                {source === "github" && field("workRepo", "Repository", "As owner/name, for example octocat/hello-world. It has to be public.", { plain: true })}
                {source !== "demo" && (
                  <>
                    {field("title", "What should the team do?", "One line, like the title of an issue. The team is asked this every time the order starts.")}
                    {field("body", "Details", "Say what a user should see when it works. The more exact this is, the less the team has to guess.", { area: true })}
                  </>
                )}
              </>
            )}

            {kind === "issues" && (
              <>
                {tooMany && (
                  <Notice>
                    {limits.mostWatching} orders watch issues already, and GitHub answers only so many looks an hour from one address. Remove one of those before adding another.
                  </Notice>
                )}
                {field(
                  "repo",
                  "Repository",
                  "As owner/name. It has to be public: its issues are read without signing in to GitHub, and nothing is ever written back. The team works on a copy of the same repository.",
                  { plain: true },
                )}
                {field("label", "Label", `An open issue that carries this label is taken, oldest first, one at a time. Ones that carry it already are taken too. The app looks every ${limits.looksEvery} minutes.`, { plain: true, short: true })}
                {field(
                  "authors",
                  "Whose issues",
                  "GitHub account names, with commas between them. Left empty, only the repository owner's. An issue's words become the team's request, links and all, so name only accounts you trust as you trust yourself.",
                  { plain: true },
                )}
                {field("most", "Most runs in a day", "From 1 to 10. Past that, an issue waits for the next day.", { plain: true, short: true, numeric: true })}
                {field("body", "What to tell the team with every issue", "Optional. Put before the issue's own words, such as: keep the change small, and do not touch the public API.", { area: true })}
                {!real && state !== null && <Notice>No model key is saved, so a run this order starts would stop at once. Add a key in Settings first.</Notice>}
              </>
            )}

            {(kind === "issues" || source === "folder" || source === "github") && (
              <details className="more" open={values.setup !== "" || values.testCommand !== "" || values.testDir !== "" || undefined}>
                <summary>
                  <span className="fold-mark" aria-hidden="true" />
                  Tests
                  <span className="lbl">Optional</span>
                </summary>
                <div className="more-in">
                  {field("setup", "Command that installs the project", "Run once in the copy before the team starts, for example npm ci.", { plain: true })}
                  {field("testCommand", "Command that runs the tests", "npm test when left empty.", { plain: true })}
                  {field("testDir", "Folder the tests live in", "test/ when left empty.", { plain: true })}
                </div>
              </details>
            )}

            {failure && (
              <p className="err" role="alert">
                {failure}
              </p>
            )}
            <div className="keys end">
              <Key type="submit" className="btn on" busy={busy}>
                {busy ? "Saving" : orderId === undefined ? "Save the order" : "Save the changes"}
              </Key>
              <a className="btn" href="#orders">
                Cancel
              </a>
            </div>
            <p className="hint">
              {orderId === undefined ? "It is on as soon as it is saved." : "Saving keeps what it did so far."}{" "}
              {kind === "times" ? "A time that passes while the app is not running is skipped, not made up later." : "An issue is taken once. To have the team try one again, start its run again from the run's page."}
            </p>
          </form>
        )}
      </Panel>
    </Shell>
  );
}
