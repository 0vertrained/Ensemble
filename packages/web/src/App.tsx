import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  ApiError,
  SIGNED_OUT,
  getModels,
  getProposal,
  getSession,
  getState,
  importLog,
  isStatic,
  startRun,
  type ProposalView,
  type RunSummary,
  type ServerState,
  type Session,
  type StartRequest,
} from "./data.js";
import { Key, Notice, Panel, Robot, Tag, number, plural } from "./lcd/ui.js";
import { Monitor } from "./monitor/Monitor.js";
import { Chat, SkillsView, WikiEdit, WikiHome, WikiPageView } from "./Knowledge.js";
import { stoppedLine } from "./model/stopped.js";
import { OrderEdit, OrdersHome } from "./Orders.js";
import { RunView } from "./RunView.js";
import { Settings } from "./Settings.js";
import { Door, Shell } from "./Shell.js";
import { SignIn } from "./SignIn.js";
import { AppProvider, useApp } from "./store.js";

/**
 * The view named by the address, such as "runs", "new", "settings", "chat", "wiki", "orders" or "run-<id>". Plain names, because that is all a
 * hosted page is allowed to keep in its address. A link to a part of a run changes the address too; those names are
 * not views, so the view stays as it was.
 */
function useRoute(): string {
  const read = (previous: string): string => {
    const name = window.location.hash.replace(/^#/, "");
    if (name === "" || name === "runs") return "runs";
    const views = ["new", "settings", "monitor", "chat", "wiki", "skills", "write", "orders"];
    const families = ["monitor?", "new?", "run-", "chat-", "wiki-", "write-", "write?", "order-"];
    return views.includes(name) || families.some((family) => name.startsWith(family)) ? name : previous;
  };
  const [route, setRoute] = useState(() => read("runs"));
  useEffect(() => {
    const onChange = (): void => setRoute(read);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

const when = (iso: string): string =>
  new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** How a run stands, as the label at the start of its row. Only one that is waiting on a person blinks. */
function RunTag({ status, asks = 0, cannotDo = 0 }: { status: RunSummary["status"]; asks?: number | undefined; cannotDo?: number | undefined }): ReactNode {
  // An agent waiting for a yes or a no about a tool needs a person as much as a plan does.
  if (status === "running" && asks > 0) return <Tag alarm>Needs you</Tag>;
  switch (status) {
    case "awaiting_approval":
      return <Tag alarm>Needs you</Tag>;
    case "running":
      return (
        <Tag>
          Running
          <span className="dots" aria-hidden="true" />
        </Tag>
      );
    case "succeeded":
      // Every check passed, and the team had said it could not do part of what was asked. Not dimmed: it is worth a look.
      return cannotDo > 0 ? <Tag>Done in part</Tag> : <Tag dim>Done</Tag>;
    case "failed":
      return <Tag>! Stopped</Tag>;
    case "escalated":
      return <Tag>! Asked for help</Tag>;
    case "rejected":
      return <Tag dim>Sent back</Tag>;
    case "interrupted":
      return <Tag dim>Interrupted</Tag>;
  }
}

function Home() {
  const { runs, runsError, state } = useApp();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = "Ensemble";
  }, []);

  const demo = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const run = await startRun({ source: "demo" });
      window.location.hash = `#run-${run.id}`;
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "The demo could not start.");
      setBusy(false);
    }
  };

  const open = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setError("");
    try {
      const run = await importLog(await file.text(), file.name);
      window.location.hash = `#run-${run.id}`;
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That file could not be opened.");
    }
  };

  const problem = error || (runs === null ? runsError : "");
  const going = runs?.filter((run) => run.live && (run.status === "running" || run.status === "awaiting_approval")).length ?? 0;
  return (
    <Shell skip="Skip to the runs" home deviceOnPhone="brief">
      {!isStatic && (
        <div className="keys">
          <a className="btn on" href="#new">
            Start a run
          </a>
          <Key type="button" className="btn" onClick={() => void demo()} busy={busy}>
            Watch the demo
          </Key>
          <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
            Open a run log
          </button>
          <a className="btn" href="#chat">
            Talk to the aide
          </a>
          <a className="btn" href="#orders">
            Standing orders
          </a>
          <a className="btn" href="#wiki">
            Wiki
          </a>
          <a className="btn" href="#monitor">
            Phone monitor
          </a>
          <a className="btn" href="#settings">
            Settings
          </a>
          <input
            ref={fileRef}
            className="sr"
            type="file"
            accept=".jsonl,.json,.txt"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              void open(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </div>
      )}

      {state && !state.canRunModels && !isStatic && (
        <Notice>
          <span>
            No model key is saved, so only the demo can run. <a href="#settings">Add a key in Settings</a> to run the team for real.
          </span>
        </Notice>
      )}
      {state && !isStatic && state.sandbox.refuses && (
        <Notice>
          <span>
            No run can start on this machine. {state.sandbox.detail} <a href="#settings">See Settings</a>.
          </span>
        </Notice>
      )}
      {state && !isStatic && !state.sandbox.isolated && !state.sandbox.refuses && (
        <Notice>
          <span>
            Runs are not isolated on this machine: the tests a run writes execute as your own account. <a href="#settings">See Settings</a>.
          </span>
        </Notice>
      )}
      {state && !isStatic && state.spend && !state.spend.legacy && state.spend.limitUsd > 0 && (state.spend.todayUsd ?? 0) >= state.spend.limitUsd && (
        <Notice>
          <span>
            Today's spending limit is reached, so only the demo can start. <a href="#settings">See Settings</a>.
          </span>
        </Notice>
      )}
      {state && !isStatic && state.usage.limit > 0 && state.usage.tokens >= state.usage.limit && (
        <Notice>
          <span>
            Today's token limit is used up, so only the demo can start. <a href="#settings">Change the limit in Settings</a>.
          </span>
        </Notice>
      )}
      {problem && (
        <p className="err" role="alert">
          {problem}
        </p>
      )}

      <Panel
        level={1}
        title={isStatic ? "Recorded runs" : "Runs"}
        by={isStatic ? "Real runs, recorded as they happened. Open one to replay it." : runs === null ? undefined : runs.length === 0 ? "None yet" : `${plural(runs.length, "run")}, ${going} going now`}
        flush
      >
        {runs === null ? (
          problem ? undefined : (
            <p className="prose" style={{ padding: "15px 18px" }}>
              Loading the runs.
            </p>
          )
        ) : runs.length === 0 ? (
          <div className="empty">
            <Robot seat="product-owner" stance="wait" />
            <div>
              <p className="prose">Nothing has run here yet. The demo needs no key: its replies are scripted, and everything else is real: the checks, the files, the test run.</p>
              <Key type="button" className="btn on" onClick={() => void demo()} busy={busy}>
                Watch the demo
              </Key>
            </div>
          </div>
        ) : (
          <ul className="runs">
            {runs.map((run) => (
              <li key={run.id}>
                <a className="run-row" href={`#run-${run.id}`}>
                  <span>
                    <RunTag status={run.status} asks={run.live ? run.asks : 0} cannotDo={run.cannotDo} />
                  </span>
                  <span className="run-title">{run.title}</span>
                  <span className="run-when">{when(run.startedAt)}</span>
                  <span className="run-meta">
                    {run.source} / {run.by === undefined ? "" : `started by the order "${run.by}" / `}
                    {plural(run.modelCalls, "model call")} / {number(run.tokens)} tokens
                  </span>
                  {run.reason && <span className="run-reason">{run.reason}</span>}
                  {/* Which of the stopped runs can still go on is worth knowing before opening one. */}
                  {stoppedLine(run) !== undefined && <span className="run-can">{stoppedLine(run)}</span>}
                </a>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </Shell>
  );
}

function NewRun() {
  const [state, setState] = useState<ServerState | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [source, setSource] = useState<StartRequest["source"]>("sample");
  // Who works on the job. Until something is chosen, it is what the server does with a run that does not say.
  const [chosenTeam, setTeam] = useState<StartRequest["team"]>(undefined);
  const team = chosenTeam ?? state?.team ?? "sized";
  const [values, setValues] = useState({ title: "", body: "", folder: "", repo: "", setup: "", testCommand: "", testDir: "", strong: "", fast: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const firstError = useRef<HTMLElement | null>(null);
  // The form may be opened on a run the aide put up, to change it before it starts.
  const [from] = useState(() => {
    const asked = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
    const chat = asked.get("chat") ?? "";
    const proposal = asked.get("proposal") ?? "";
    return /^[a-z0-9-]+$/.test(chat) && /^p\d+$/.test(proposal) ? { chat, proposal } : undefined;
  });
  const [offered, setOffered] = useState<ProposalView | "gone" | undefined>(undefined);

  useEffect(() => {
    document.title = "Start a run · Ensemble";
    void getState().then((found) => {
      setState(found);
      // What the aide put up says what to work on. Without that, the form starts where a first run would.
      if (from === undefined) {
        if (!found.canRunModels) setSource("demo");
        else if (found.samples.length === 0) setSource("folder");
      }
      // The models chosen in Settings, where there are any, and the app's own model where there are none.
      const chosen = found.models.chosen;
      setValues((v) => ({ ...v, strong: chosen.strong || chosen.fast || found.defaultModel, fast: chosen.fast || chosen.strong || found.defaultModel }));
    }, () => {});
    void getModels().then(setModels, () => {});
    if (from !== undefined) {
      void getProposal(from.chat, from.proposal).then(
        (proposal) => {
          setOffered(proposal);
          setSource(proposal.source);
          setValues((v) => ({
            ...v,
            title: proposal.title,
            body: proposal.request,
            folder: proposal.folder ?? "",
            repo: proposal.repo ?? "",
            setup: proposal.setup ?? "",
            testCommand: proposal.testCommand ?? "",
            testDir: proposal.testDir ?? "",
          }));
        },
        () => setOffered("gone"),
      );
    }
  }, [from]);

  const set = (name: keyof typeof values) => (event: { target: { value: string } }) => setValues((v) => ({ ...v, [name]: event.target.value }));
  const id = (name: string): string => `${formId}-${name}`;
  const describedBy = (name: string, hint = true): string => [hint ? id(`${name}-hint`) : "", errors[name] ? id(`${name}-error`) : ""].filter(Boolean).join(" ");

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (source !== "demo" && values.title.trim() === "") found["title"] = "Say what the team should do.";
    if (source === "folder" && values.folder.trim() === "") found["folder"] = "Give the folder the team should work on a copy of.";
    if (source === "github" && values.repo.trim() === "") found["repo"] = "Give the repository as owner/name.";
    setErrors(found);
    setFailure("");
    if (Object.keys(found).length > 0) {
      window.setTimeout(() => document.getElementById(id(Object.keys(found)[0] ?? "title"))?.focus());
      return;
    }
    setBusy(true);
    const request: StartRequest =
      source === "demo"
        ? { source }
        : {
            source,
            ...(source === "sample" ? { sample: state?.samples[0] ?? "" } : source === "github" ? { repo: values.repo.trim() } : { folder: values.folder.trim() }),
            title: values.title.trim(),
            body: values.body.trim(),
            ...(values.setup.trim() ? { setup: values.setup.trim() } : {}),
            ...(values.testCommand.trim() ? { testCommand: values.testCommand.trim() } : source === "sample" ? { testCommand: "node --test" } : {}),
            ...(values.testDir.trim() ? { testDir: values.testDir.trim() } : {}),
            models: { strong: values.strong.trim(), fast: values.fast.trim() },
            team,
          };
    try {
      // A run that began as one the aide put up is told to its conversation, so that it reads as started there.
      const run = await startRun(from !== undefined && offered !== undefined && offered !== "gone" && offered.state === "open" ? { ...request, from } : request);
      window.location.hash = `#run-${run.id}`;
    } catch (problem) {
      setFailure(problem instanceof ApiError ? problem.message : "The run could not start.");
      setBusy(false);
      firstError.current?.focus();
    }
  };

  const real = source !== "demo";
  const field = (name: keyof typeof values, label: string, hint: string, more: { area?: boolean; list?: boolean; plain?: boolean } = {}): ReactNode => (
    <div className="fld">
      <label htmlFor={id(name)}>{label}</label>
      <p className="hint" id={id(`${name}-hint`)}>
        {hint}
      </p>
      {more.area ? (
        <textarea id={id(name)} value={values[name]} onChange={set(name)} aria-describedby={describedBy(name)} />
      ) : (
        <input
          id={id(name)}
          type="text"
          value={values[name]}
          onChange={set(name)}
          aria-describedby={describedBy(name)}
          aria-invalid={errors[name] === undefined ? undefined : true}
          {...(more.list ? { list: id("models") } : {})}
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
  const choice = (value: StartRequest["source"], name: string, hint: string): ReactNode => (
    <label className="choice">
      <input type="radio" name="source" checked={source === value} onChange={() => setSource(value)} />
      <span>
        <strong>{name}</strong>
        <span className="hint">{hint}</span>
      </span>
    </label>
  );

  const oneFirst = real && team === "sized";
  const teamChoice = (value: NonNullable<StartRequest["team"]>, name: string, hint: string): ReactNode => (
    <label className="choice">
      <input type="radio" name="team" checked={team === value} onChange={() => setTeam(value)} />
      <span>
        <strong>{name}</strong>
        <span className="hint">{hint}</span>
      </span>
    </label>
  );

  return (
    <Shell skip="Skip to the form" form>
      <Panel
        level={1}
        title="Start a run"
        seat={oneFirst ? "developer-1" : "product-owner"}
        stance="wait"
        by={oneFirst ? "One agent has it first. What is too much for one goes to the team." : "The product owner reads your request first."}
      >
        <p className="prose">
          A run works on a copy, and the folder you point it at stays as it is while it does. When the run is over you read what it did and decide
          what to do with it: a press puts it on a branch of its own in that folder.
        </p>

        {offered !== undefined && (
          <p className="notice">
            {offered === "gone"
              ? "The run the aide put up could not be found, so this form is empty."
              : offered.state === "open"
                ? "This is the run the aide put up. Change what you like, then start it."
                : `This is a run the aide put up earlier. It was ${offered.state === "started" ? "already started" : "replaced by a later one"}; starting it here starts a new run.`}{" "}
            {from !== undefined && <a href={`#chat-${from.chat}`}>Back to the conversation</a>}
          </p>
        )}

        <form onSubmit={(event) => void submit(event)} noValidate>
          <fieldset className="fld">
            <legend>What should the team work on?</legend>
            {state?.canRunModels && state.samples.length > 0 && choice("sample", "The sample project", "A small to-do list with its own tests. A good first run.")}
            {state?.canRunModels && choice("folder", "A copy of a folder on this computer", "The folder is copied first. Your files in it are never changed.")}
            {state?.canRunModels && choice("github", "A copy of a public GitHub repository", "Fetched without any sign-in, so it can only be read. Nothing is pushed back unless you press for it.")}
            {choice("demo", "The demo", "Scripted replies, no key and no cost. The checks, files and test run are real.")}
          </fieldset>

          {source === "folder" && field("folder", "Folder", "The full path, for example /Users/you/projects/my-app.", { plain: true })}
          {source === "github" && field("repo", "Repository", "As owner/name, for example octocat/hello-world. It has to be public.", { plain: true })}

          {real && (
            <>
              {field("title", "What should the team do?", "One line, like the title of an issue.")}
              {field("body", "Details", "Say what a user should see when it works. The more exact this is, the less the team has to guess.", { area: true })}

              <details className="more">
                <summary>
                  <span className="fold-mark" aria-hidden="true" />
                  Team, tests and models
                  <span className="lbl">{source === "sample" ? "Optional. The defaults suit the sample project." : "Optional. The app reads the project and finds its commands."}</span>
                </summary>
                <div className="more-in">
                  <fieldset className="fld">
                    <legend>Who works on it?</legend>
                    {teamChoice("sized", "One agent first", "A small job is done by one agent, which writes the change and its tests, and a reviewer who reads both. It comes back finished, with no plan to approve. What is too much for one goes to the team, which makes a plan for you to read before any code is written.")}
                    {teamChoice("planned", "A plan first", "The team writes requirements and a plan, and no code until you approve them. The harness counts the design: a small job then goes to one developer and a reviewer, and any other to the whole team.")}
                    {teamChoice("whole", "The whole team", "Whatever the size, after a plan. The tech lead splits the work, and QA writes the tests without seeing the code.")}
                    {teamChoice("short", "The short path", "One developer and a reviewer, whatever the size, after a plan. Nobody who has not seen the code writes tests for it.")}
                  </fieldset>
                  {(source === "folder" || source === "github") && (
                    <>
                      {field("setup", "Command that installs the project", "Run once in the copy before the team starts. Left empty, the usual one for what the project is built with: npm ci for Node, an environment and pip for Python, and so on.", { plain: true })}
                      {field("testCommand", "Command that runs the tests", "Left empty, the one the project's own AGENTS.md names, or the usual one for what it is built with.", { plain: true })}
                      {field("testDir", "Folder the tests live in", "Left empty, where this kind of project keeps them. The run's page says what was found.", { plain: true })}
                    </>
                  )}
                  {field("strong", "Model that designs, writes and checks code", "Used by the architect, tech lead, developers, reviewer, QA and security.", { list: true, plain: true })}
                  {field("fast", "Model for the lighter roles", "Used by the product owner and for the release note.", { list: true, plain: true })}
                  <datalist id={id("models")}>
                    {models.map((model) => (
                      <option key={model} value={model} />
                    ))}
                  </datalist>
                </div>
              </details>
            </>
          )}

          {failure && (
            <p className="err" role="alert" tabIndex={-1} ref={(node) => void (firstError.current = node)}>
              {failure}
            </p>
          )}
          <div className="keys end">
            <Key type="submit" className="btn on" busy={busy}>
              {source === "demo" ? "Watch the demo" : "Start the run"}
            </Key>
            <a className="btn" href={from === undefined ? "#runs" : `#chat-${from.chat}`}>
              Cancel
            </a>
          </div>
        </form>
      </Panel>
    </Shell>
  );
}

/** The screens of the app, for someone the server knows. */
function Screens() {
  const route = useRoute();
  const ownRun = route.startsWith("run-");
  let screen: ReactNode;
  if (ownRun) {
    const id = route.slice(4);
    screen = <RunView id={id} key={id} />;
  }
  // The phone monitor needs a server to watch, so a recorded page has none.
  else if ((route === "monitor" || route.startsWith("monitor?")) && !isStatic) screen = <Monitor />;
  else if ((route === "new" || route.startsWith("new?")) && !isStatic) screen = <NewRun key={route} />;
  else if (route === "settings" && !isStatic) screen = <Settings />;
  // What starts by itself needs a server to start it.
  else if (route === "orders" && !isStatic) screen = <OrdersHome />;
  else if (route === "order-new" && !isStatic) screen = <OrderEdit key={route} />;
  else if (route.startsWith("order-") && !isStatic) screen = <OrderEdit id={route.slice(6)} key={route} />;
  // The aide, the wiki and the skills need a server too.
  else if ((route === "chat" || route.startsWith("chat-")) && !isStatic) screen = <Chat id={route === "chat" ? undefined : route.slice(5)} />;
  else if (route === "wiki" && !isStatic) screen = <WikiHome />;
  else if (route === "skills" && !isStatic) screen = <SkillsView />;
  else if ((route === "write" || route.startsWith("write?")) && !isStatic) screen = <WikiEdit title={new URLSearchParams(route.slice(6)).get("title") ?? ""} key={route} />;
  else if (route.startsWith("write-") && !isStatic) screen = <WikiEdit slug={route.slice(6)} key={route} />;
  else if (route.startsWith("wiki-") && !isStatic) screen = <WikiPageView slug={route.slice(5)} />;
  else screen = <Home />;
  return <AppProvider ownRun={ownRun}>{screen}</AppProvider>;
}

export function App() {
  // A recorded page has no server and nobody to sign in to.
  const [session, setSession] = useState<Session | null>(isStatic ? { required: false, configured: false, signedIn: true } : null);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (isStatic) return;
    const ask = (): void =>
      void getSession().then(
        (found) => {
          setSession(found);
          setProblem("");
        },
        (error: unknown) => setProblem(error instanceof ApiError ? error.message : "The app is not answering."),
      );
    ask();
    // Any answer of "not signed in", from any screen, brings the sign-in screen back.
    window.addEventListener(SIGNED_OUT, ask);
    return () => window.removeEventListener(SIGNED_OUT, ask);
  }, []);

  if (session === null) {
    return (
      <Door skip="Skip to the message">
        {problem && (
          <p className="err" role="alert">
            {problem}
          </p>
        )}
      </Door>
    );
  }
  if (session.required && !session.signedIn) return <SignIn configured={session.configured} onDone={setSession} />;
  return <Screens />;
}
