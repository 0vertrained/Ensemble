import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, SIGNED_OUT, changePassword, getSession, getState, removeKey, saveKey, saveLimit, signOut, type ServerState, type Session } from "./data.js";
import { Meter } from "./RunView.js";
import { MIN_PASSWORD } from "./SignIn.js";

const number = (n: number): string => n.toLocaleString("en-US");

const clock = (iso: string): string => (iso === "" ? "midnight" : new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }));

/** The model key, the daily limit, how runs are isolated on this machine, and the owner's password. */
export function Settings() {
  const [state, setState] = useState<ServerState | null>(null);
  const [loadError, setLoadError] = useState("");
  const [key, setKey] = useState("");
  const [keyError, setKeyError] = useState("");
  const [keyNote, setKeyNote] = useState("");
  const [limit, setLimit] = useState("");
  const [limitError, setLimitError] = useState("");
  const [limitNote, setLimitNote] = useState("");
  const [busy, setBusy] = useState<"" | "key" | "remove" | "limit" | "password" | "out">("");
  const [session, setSession] = useState<Session | null>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [passwordField, setPasswordField] = useState<"current" | "next">("current");
  const [passwordNote, setPasswordNote] = useState("");
  const id = useId();
  const keyRef = useRef<HTMLInputElement>(null);
  const limitRef = useRef<HTMLInputElement>(null);
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = "Settings · Ensemble";
    void getState().then(
      (found) => {
        setState(found);
        setLimit(found.usage.limit === 0 ? "" : String(found.usage.limit));
      },
      (problem: unknown) => setLoadError(problem instanceof ApiError ? problem.message : "The settings could not be loaded."),
    );
    void getSession().then(setSession, () => undefined);
  }, []);

  const submitPassword = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setPasswordNote("");
    const fail = (message: string, where: "current" | "next"): void => {
      setPasswordError(message);
      setPasswordField(where);
      (where === "current" ? currentRef : nextRef).current?.focus();
    };
    if (current === "") return fail("Type the password you use now.", "current");
    if (next.length < MIN_PASSWORD) return fail(`The new password needs at least ${MIN_PASSWORD} characters.`, "next");
    setBusy("password");
    setPasswordError("");
    try {
      setSession(await changePassword(current, next));
      setCurrent("");
      setNext("");
      setPasswordNote("The password is changed. Every other browser was signed out.");
    } catch (problem) {
      fail(problem instanceof ApiError ? problem.message : "The password could not be changed.", "current");
    }
    setBusy("");
  };

  const leave = async (): Promise<void> => {
    setBusy("out");
    await signOut().catch(() => undefined);
    // The app asks the server who is there, and shows the sign-in screen.
    window.dispatchEvent(new Event(SIGNED_OUT));
  };

  const submitKey = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setKeyNote("");
    if (key.trim() === "") {
      setKeyError("Paste the key first.");
      keyRef.current?.focus();
      return;
    }
    setBusy("key");
    setKeyError("");
    try {
      setState(await saveKey(key));
      // The field is emptied at once: the key is on the server now and is not kept in the page.
      setKey("");
      setKeyNote("The key was checked and saved.");
    } catch (problem) {
      setKeyError(problem instanceof ApiError ? problem.message : "The key could not be saved.");
      keyRef.current?.focus();
    }
    setBusy("");
  };

  const forget = async (): Promise<void> => {
    setBusy("remove");
    setKeyError("");
    setKeyNote("");
    try {
      setState(await removeKey());
      setKeyNote("The key was removed from this machine. Only the demo can run until another is saved.");
    } catch (problem) {
      setKeyError(problem instanceof ApiError ? problem.message : "The key could not be removed.");
    }
    setBusy("");
  };

  const submitLimit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setLimitNote("");
    const wanted = limit.trim() === "" ? 0 : Number(limit.replace(/[,_\s]/g, ""));
    if (!Number.isInteger(wanted) || wanted < 0) {
      setLimitError("Give a whole number of tokens, such as 3000000. Leave it empty for no limit.");
      limitRef.current?.focus();
      return;
    }
    setBusy("limit");
    setLimitError("");
    try {
      const next = await saveLimit(wanted);
      setState(next);
      setLimitNote(wanted === 0 ? "Saved. There is no daily limit now." : `Saved. All runs together may use ${number(wanted)} tokens a day.`);
    } catch (problem) {
      setLimitError(problem instanceof ApiError ? problem.message : "The limit could not be saved.");
      limitRef.current?.focus();
    }
    setBusy("");
  };

  const source = state?.key.source;
  const usedUp = state !== null && state.usage.limit > 0 && state.usage.tokens >= state.usage.limit;
  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to the settings
      </a>
      <header className="bar desk">
        <div className="bar-title">
          <a className="back" href="#runs">
            All runs
          </a>
          <p className="bar-name">Settings</p>
        </div>
      </header>
      <div className="frame single">
        <main className="sheet" id="main">
          <span className="crop tl" aria-hidden="true" />
          <span className="crop tr" aria-hidden="true" />
          <span className="crop bl" aria-hidden="true" />
          <span className="crop br" aria-hidden="true" />
          <h1>Settings</h1>
          <p className="lead">What the team may spend, whose key it spends with, and how its work is kept apart from this machine.</p>
          {loadError && (
            <p className="error" role="alert">
              {loadError}
            </p>
          )}

          {state && (
            <>
              <section className="setting" aria-labelledby={`${id}-key-title`}>
                <h2 id={`${id}-key-title`}>Model key</h2>
                <p className="now">
                  {source === "saved" && <>A key is saved on this machine{state.key.hint ? `, ending in ${state.key.hint}` : ""}.</>}
                  {source === "environment" && (
                    <>
                      The key was given where the app was started (OLLAMA_API_KEY){state.key.hint ? `, and ends in ${state.key.hint}` : ""}. It can only be
                      changed there.
                    </>
                  )}
                  {source === "none" && (state.canRunModels ? "No key is needed: the models are served by this machine." : "No key is saved, so only the demo can run.")}
                </p>
                {state.key.canChange && (
                  <form onSubmit={(event) => void submitKey(event)} noValidate>
                    <div className="field">
                      <label htmlFor={`${id}-key`}>{source === "saved" ? "Replace it with another Ollama key" : "Ollama key"}</label>
                      <p className="hint" id={`${id}-key-hint`}>
                        Make one at ollama.com, under Settings, then Keys. It is checked with Ollama, kept in a file on this machine that no run can
                        read, and never shown again.
                      </p>
                      <input
                        ref={keyRef}
                        id={`${id}-key`}
                        type="password"
                        value={key}
                        onChange={(event) => setKey(event.target.value)}
                        aria-describedby={`${id}-key-hint${keyError ? ` ${id}-key-error` : ""}`}
                        aria-invalid={Boolean(keyError)}
                        autoComplete="off"
                        spellCheck={false}
                        autoCapitalize="off"
                      />
                      {keyError && (
                        <p className="error" id={`${id}-key-error`} role="alert">
                          {keyError}
                        </p>
                      )}
                    </div>
                    <div className="actions">
                      <button type="submit" className="btn solid" disabled={busy !== ""}>
                        {busy === "key" ? "Checking the key" : "Save the key"}
                      </button>
                      {source === "saved" && (
                        <button type="button" className="btn plain" onClick={() => void forget()} disabled={busy !== ""}>
                          Remove the saved key
                        </button>
                      )}
                    </div>
                  </form>
                )}
                <p className="saved" role="status">
                  {keyNote}
                </p>
              </section>

              <section className="setting" aria-labelledby={`${id}-limit-title`}>
                <h2 id={`${id}-limit-title`}>Daily limit</h2>
                <p className={`now${usedUp ? " warn" : ""}`}>
                  {state.usage.limit === 0
                    ? `Runs have used ${number(state.usage.tokens)} tokens today. There is no limit.`
                    : usedUp
                      ? `Today's limit is used up. Runs can start again ${clock(state.usage.resetsAt)}.`
                      : `The count starts again ${clock(state.usage.resetsAt)}.`}
                </p>
                {state.usage.limit > 0 && <Meter label="Tokens used today" used={state.usage.tokens} limit={state.usage.limit} />}
                <form onSubmit={(event) => void submitLimit(event)} noValidate>
                  <div className="field">
                    <label htmlFor={`${id}-limit`}>Most tokens all runs may use in a day</label>
                    <p className="hint" id={`${id}-limit-hint`}>
                      A run is given only what is left of the day, and no run starts once it is used up. The demo is free and is not counted. Leave
                      this empty for no limit.
                    </p>
                    <input
                      ref={limitRef}
                      id={`${id}-limit`}
                      className="short"
                      type="text"
                      inputMode="numeric"
                      value={limit}
                      onChange={(event) => setLimit(event.target.value)}
                      aria-describedby={`${id}-limit-hint${limitError ? ` ${id}-limit-error` : ""}`}
                      aria-invalid={Boolean(limitError)}
                      autoComplete="off"
                    />
                    {limitError && (
                      <p className="error" id={`${id}-limit-error`} role="alert">
                        {limitError}
                      </p>
                    )}
                  </div>
                  <div className="actions">
                    <button type="submit" className="btn solid" disabled={busy !== ""}>
                      Save the limit
                    </button>
                  </div>
                </form>
                <p className="saved" role="status">
                  {limitNote}
                </p>
              </section>

              <section className="setting" aria-labelledby={`${id}-box-title`}>
                <h2 id={`${id}-box-title`}>Isolation</h2>
                <p className={`now${state.sandbox.isolated ? "" : " warn"}`}>{state.sandbox.detail}</p>
                <p className="hint">
                  {state.sandbox.isolated
                    ? "This covers the command that installs a project and every test run. Installing is the one step that may use the network."
                    : state.sandbox.refuses
                      ? "This machine is set to run nothing it cannot isolate, so no run can start until that is fixed."
                      : "The tests a run writes then execute as the account this app runs under, and can read what that account can. Use it only on projects and models you trust, or run the app on a Linux machine with bubblewrap installed."}
                </p>
              </section>

              {session?.required && (
                <section className="setting" aria-labelledby={`${id}-password-title`}>
                  <h2 id={`${id}-password-title`}>Password</h2>
                  <p className="now">This app runs where other devices can reach it, so it asks for a password. This browser is signed in for thirty days.</p>
                  <form onSubmit={(event) => void submitPassword(event)} noValidate>
                    <input type="text" name="username" autoComplete="username" value="owner" readOnly hidden />
                    <div className="field">
                      <label htmlFor={`${id}-current`}>The password you use now</label>
                      <input
                        ref={currentRef}
                        id={`${id}-current`}
                        type="password"
                        value={current}
                        onChange={(event) => setCurrent(event.target.value)}
                        autoComplete="current-password"
                        aria-describedby={passwordError && passwordField === "current" ? `${id}-password-error` : undefined}
                        aria-invalid={Boolean(passwordError) && passwordField === "current"}
                      />
                      {passwordError && passwordField === "current" && (
                        <p className="error" id={`${id}-password-error`} role="alert">
                          {passwordError}
                        </p>
                      )}
                    </div>
                    <div className="field">
                      <label htmlFor={`${id}-next`}>A new password</label>
                      <p className="hint" id={`${id}-next-hint`}>
                        At least {MIN_PASSWORD} characters. Changing it signs every other browser out.
                      </p>
                      <input
                        ref={nextRef}
                        id={`${id}-next`}
                        type="password"
                        value={next}
                        onChange={(event) => setNext(event.target.value)}
                        autoComplete="new-password"
                        aria-describedby={`${id}-next-hint${passwordError && passwordField === "next" ? ` ${id}-password-error` : ""}`}
                        aria-invalid={Boolean(passwordError) && passwordField === "next"}
                      />
                      {passwordError && passwordField === "next" && (
                        <p className="error" id={`${id}-password-error`} role="alert">
                          {passwordError}
                        </p>
                      )}
                    </div>
                    <div className="actions">
                      <button type="submit" className="btn solid" disabled={busy !== ""}>
                        {busy === "password" ? "Checking" : "Change the password"}
                      </button>
                      <button type="button" className="btn plain" onClick={() => void leave()} disabled={busy !== ""}>
                        Sign out of this browser
                      </button>
                    </div>
                  </form>
                  <p className="saved" role="status">
                    {passwordNote}
                  </p>
                </section>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
