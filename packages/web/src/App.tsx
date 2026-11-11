import { Monitor } from "./monitor/Monitor.js";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  SIGNED_OUT,
  getModels,
  getSession,
  getState,
  importLog,
  isStatic,
  listRuns,
  startRun,
  type RunSummary,
  type ServerState,
  type Session,
  type StartRequest,
} from "./data.js";
import { RunView } from "./RunView.js";
import { Settings } from "./Settings.js";
import { SignIn } from "./SignIn.js";
import { AppProvider } from "./store.js";

/**
 * The view named by the address: "runs", "new", "settings" or "run-<id>". Plain names, because that is all a hosted page is
 * allowed to keep in its address. A link to a section of a case file changes the address too; those names are
 * not views, so the view stays as it was.
 */
function useRoute(): string {
  const read = (previous: string): string => {
    const name = window.location.hash.replace(/^#/, "");
    if (name === "" || name === "runs") return "runs";
    return name === "new" || name === "settings" || name === "monitor" || name.startsWith("monitor?") || name.startsWith("run-") ? name : previous;
  };
  const [route, setRoute] = useState(() => read("runs"));
  useEffect(() => {
    const onChange = (): void => setRoute(read);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

const STATUS_WORDS: Record<RunSummary["status"], string> = {
  running: "Running",
  awaiting_approval: "Waiting for you",
  succeeded: "Finished",
  failed: "Stopped",
  escalated: "Asked for help",
  rejected: "Plan declined",
  interrupted: "Interrupted",
};

const when = (iso: string): string =>
  new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function Shelf() {
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [state, setState] = useState<ServerState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = "Ensemble";
    let current = true;
    const load = (): void => {
      void listRuns().then(
        (found) => current && setRuns(found),
        (problem: unknown) => current && setError(problem instanceof ApiError ? problem.message : "The runs could not be loaded."),
      );
    };
    load();
    void getState().then((found) => current && setState(found), () => {});
    // Runs change while this page is open; look again now and then.
    const timer = isStatic ? 0 : window.setInterval(load, 4000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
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

  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to the runs
      </a>
      <header className="bar desk">
        <div className="bar-title">
          <p className="bar-name wordmark">Ensemble</p>
          <p className="bar-status">A team of agents that plans, writes, reviews and tests a change, and shows its work.</p>
        </div>
        {!isStatic && (
          <div className="controls four">
            <a className="btn light" href="#new">
              Start a run
            </a>
            <button type="button" className="btn" onClick={() => void demo()} disabled={busy}>
              Watch the demo
            </button>
            <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
              Open a run log
            </button>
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
      </header>

      <main className="shelf" id="main">
        <h1 className="shelf-title">{isStatic ? "Recorded runs" : "Runs"}</h1>
        {isStatic && <p className="shelf-note">These are real runs, recorded as they happened. Open one to replay it.</p>}
        {state && !state.canRunModels && !isStatic && (
          <p className="shelf-note">
            No model key is saved, so only the demo can run. <a href="#settings">Add a key in Settings</a> to run the team for real.
          </p>
        )}
        {state && !isStatic && state.sandbox.refuses && (
          <p className="shelf-note">
            No run can start on this machine. {state.sandbox.detail} <a href="#settings">See Settings</a>.
          </p>
        )}
        {state && !isStatic && !state.sandbox.isolated && !state.sandbox.refuses && (
          <p className="shelf-note">
            Runs are not isolated on this machine: the tests a run writes execute as your own account. <a href="#settings">See Settings</a>.
          </p>
        )}
        {state && !isStatic && state.spend && !state.spend.legacy && state.spend.limitUsd > 0 && (state.spend.todayUsd ?? 0) >= state.spend.limitUsd && (
          <p className="shelf-note">
            Today's spending limit is reached, so only the demo can start. <a href="#settings">See Settings</a>.
          </p>
        )}
        {state && !isStatic && state.usage.limit > 0 && state.usage.tokens >= state.usage.limit && (
          <p className="shelf-note">
            Today's token limit is used up, so only the demo can start. <a href="#settings">Change the limit in Settings</a>.
          </p>
        )}
        {error && (
          <p className="error on-desk" role="alert">
            {error}
          </p>
        )}
        {runs === null && !error && <p className="shelf-note">Loading the runs.</p>}
        {runs?.length === 0 && (
          <div className="sheet lone">
            <h2>Nothing has run here yet</h2>
            <p className="lead">The demo needs no key. Its replies are scripted, and everything else is real: the checks, the files, the test run.</p>
            <button type="button" className="btn solid" onClick={() => void demo()} disabled={busy}>
              Watch the demo
            </button>
          </div>
        )}
        {runs && runs.length > 0 && (
          <ul className="files">
            {runs.map((run) => (
              <li key={run.id}>
                <a className="file-card" href={`#run-${run.id}`}>
                  <span className={`tab tab-${run.status}`}>{STATUS_WORDS[run.status]}</span>
                  <span className="card-title">{run.title}</span>
                  <span className="card-meta">
                    {when(run.startedAt)} · {run.source}
                  </span>
                  <span className="card-meta">
                    {run.modelCalls.toLocaleString("en-US")} model calls · {run.tokens.toLocaleString("en-US")} tokens
                  </span>
                  {run.reason && <span className="card-reason">{run.reason}</span>}
                </a>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

function NewRun() {
  const [state, setState] = useState<ServerState | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [source, setSource] = useState<StartRequest["source"]>("sample");
  const [values, setValues] = useState({ title: "", body: "", folder: "", repo: "", setup: "", testCommand: "", testDir: "", strong: "", fast: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const firstError = useRef<HTMLElement | null>(null);

  useEffect(() => {
    document.title = "Start a run · Ensemble";
    void getState().then((found) => {
      setState(found);
      if (!found.canRunModels) setSource("demo");
      else if (found.samples.length === 0) setSource("folder");
      setValues((v) => ({ ...v, strong: found.defaultModel, fast: found.defaultModel }));
    }, () => {});
    void getModels().then(setModels, () => {});
  }, []);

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
          };
    try {
      const run = await startRun(request);
      window.location.hash = `#run-${run.id}`;
    } catch (problem) {
      setFailure(problem instanceof ApiError ? problem.message : "The run could not start.");
      setBusy(false);
      firstError.current?.focus();
    }
  };

  const real = source !== "demo";
  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to the form
      </a>
      <header className="bar desk">
        <div className="bar-title">
          <a className="back" href="#runs">
            All runs
          </a>
          <p className="bar-name">Start a run</p>
        </div>
      </header>
      <div className="frame single">
        <main className="sheet" id="main">
          <span className="crop tl" aria-hidden="true" />
          <span className="crop tr" aria-hidden="true" />
          <span className="crop bl" aria-hidden="true" />
          <span className="crop br" aria-hidden="true" />
          <h1>Start a run</h1>
          <p className="lead">
            The team works on a copy. The folder you point it at is read and never changed; when the run is over you read what it did
            and decide what to do with it.
          </p>

          <form onSubmit={(event) => void submit(event)} noValidate>
            <fieldset className="field">
              <legend>What should the team work on?</legend>
              {state?.canRunModels && (state.samples.length ?? 0) > 0 && (
                <label className="choice">
                  <input type="radio" name="source" checked={source === "sample"} onChange={() => setSource("sample")} />
                  <span>
                    <strong>The sample project</strong>
                    <span className="hint">A small to-do list with its own tests. A good first run.</span>
                  </span>
                </label>
              )}
              {state?.canRunModels && (
                <label className="choice">
                  <input type="radio" name="source" checked={source === "folder"} onChange={() => setSource("folder")} />
                  <span>
                    <strong>A copy of a folder on this computer</strong>
                    <span className="hint">The folder is copied first. Nothing in it is changed.</span>
                  </span>
                </label>
              )}
              {state?.canRunModels && (
                <label className="choice">
                  <input type="radio" name="source" checked={source === "github"} onChange={() => setSource("github")} />
                  <span>
                    <strong>A copy of a public GitHub repository</strong>
                    <span className="hint">Fetched without any sign-in, so it can only be read. Nothing is pushed back.</span>
                  </span>
                </label>
              )}
              <label className="choice">
                <input type="radio" name="source" checked={source === "demo"} onChange={() => setSource("demo")} />
                <span>
                  <strong>The demo</strong>
                  <span className="hint">Scripted replies, no key and no cost. The checks, files and test run are real.</span>
                </span>
              </label>
            </fieldset>

            {source === "folder" && (
              <div className="field">
                <label htmlFor={id("folder")}>Folder</label>
                <p className="hint" id={id("folder-hint")}>
                  The full path, for example /Users/you/projects/my-app.
                </p>
                <input id={id("folder")} type="text" value={values.folder} onChange={set("folder")} aria-describedby={describedBy("folder")} aria-invalid={Boolean(errors["folder"])} autoComplete="off" spellCheck={false} />
                {errors["folder"] && (
                  <p className="error" id={id("folder-error")} role="alert">
                    {errors["folder"]}
                  </p>
                )}
              </div>
            )}

            {source === "github" && (
              <div className="field">
                <label htmlFor={id("repo")}>Repository</label>
                <p className="hint" id={id("repo-hint")}>
                  As owner/name, for example octocat/hello-world. It has to be public.
                </p>
                <input id={id("repo")} type="text" value={values.repo} onChange={set("repo")} aria-describedby={describedBy("repo")} aria-invalid={Boolean(errors["repo"])} autoComplete="off" spellCheck={false} autoCapitalize="off" />
                {errors["repo"] && (
                  <p className="error" id={id("repo-error")} role="alert">
                    {errors["repo"]}
                  </p>
                )}
              </div>
            )}

            {real && (
              <>
                <div className="field">
                  <label htmlFor={id("title")}>What should the team do?</label>
                  <p className="hint" id={id("title-hint")}>
                    One line, like the title of an issue.
                  </p>
                  <input id={id("title")} type="text" value={values.title} onChange={set("title")} aria-describedby={describedBy("title")} aria-invalid={Boolean(errors["title"])} />
                  {errors["title"] && (
                    <p className="error" id={id("title-error")} role="alert">
                      {errors["title"]}
                    </p>
                  )}
                </div>
                <div className="field">
                  <label htmlFor={id("body")}>Details</label>
                  <p className="hint" id={id("body-hint")}>
                    Say what a user should see when it works. The more exact this is, the less the team has to guess.
                  </p>
                  <textarea id={id("body")} value={values.body} onChange={set("body")} aria-describedby={describedBy("body")} />
                </div>

                <details className="fold inner">
                  <summary>
                    <h2 className="name">Tests and models</h2>
                    <span className="by">Optional. The defaults suit the sample project.</span>
                  </summary>
                  <div className="inside">
                    {(source === "folder" || source === "github") && (
                      <>
                        <div className="field">
                          <label htmlFor={id("setup")}>Command that installs the project</label>
                          <p className="hint" id={id("setup-hint")}>
                            Run once in the copy before the team starts, for example npm ci.
                          </p>
                          <input id={id("setup")} type="text" value={values.setup} onChange={set("setup")} aria-describedby={describedBy("setup")} spellCheck={false} />
                        </div>
                        <div className="field">
                          <label htmlFor={id("testCommand")}>Command that runs the tests</label>
                          <p className="hint" id={id("testCommand-hint")}>
                            npm test when left empty.
                          </p>
                          <input id={id("testCommand")} type="text" value={values.testCommand} onChange={set("testCommand")} aria-describedby={describedBy("testCommand")} spellCheck={false} />
                        </div>
                        <div className="field">
                          <label htmlFor={id("testDir")}>Folder the tests live in</label>
                          <p className="hint" id={id("testDir-hint")}>
                            test/ when left empty.
                          </p>
                          <input id={id("testDir")} type="text" value={values.testDir} onChange={set("testDir")} aria-describedby={describedBy("testDir")} spellCheck={false} />
                        </div>
                      </>
                    )}
                    <div className="field">
                      <label htmlFor={id("strong")}>Model that designs, writes and checks code</label>
                      <p className="hint" id={id("strong-hint")}>
                        Used by the architect, tech lead, developers, reviewer, QA and security.
                      </p>
                      <input id={id("strong")} type="text" list={id("models")} value={values.strong} onChange={set("strong")} aria-describedby={describedBy("strong")} spellCheck={false} />
                    </div>
                    <div className="field">
                      <label htmlFor={id("fast")}>Model for the lighter roles</label>
                      <p className="hint" id={id("fast-hint")}>
                        Used by the product owner and for the release note.
                      </p>
                      <input id={id("fast")} type="text" list={id("models")} value={values.fast} onChange={set("fast")} aria-describedby={describedBy("fast")} spellCheck={false} />
                    </div>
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
              <p className="error" role="alert" tabIndex={-1} ref={(node) => void (firstError.current = node)}>
                {failure}
              </p>
            )}
            <div className="actions">
              <button type="submit" className="btn solid" disabled={busy}>
                {source === "demo" ? "Watch the demo" : "Start the run"}
              </button>
              <a className="btn plain" href="#runs">
                Cancel
              </a>
            </div>
          </form>
        </main>
      </div>
    </div>
  );
}

/** The screens of the app, for someone the server knows. */
function Screens() {
  const route = useRoute();
  if (route.startsWith("run-")) {
    const id = route.slice(4);
    return <RunView id={id} key={id} />;
  }
  // The phone monitor needs a server to watch, so a recorded page has none.
  if ((route === "monitor" || route.startsWith("monitor?")) && !isStatic) {
    return (
      <AppProvider ownRun={false}>
        <Monitor />
      </AppProvider>
    );
  }
  if (route === "new" && !isStatic) return <NewRun />;
  if (route === "settings" && !isStatic) return <Settings />;
  return <Shelf />;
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
      <div className="app">
        <main className="shelf" id="main">
          {problem && (
            <p className="shelf-note" role="alert">
              {problem}
            </p>
          )}
        </main>
      </div>
    );
  }
  if (session.required && !session.signedIn) return <SignIn configured={session.configured} onDone={setSession} />;
  return <Screens />;
}
