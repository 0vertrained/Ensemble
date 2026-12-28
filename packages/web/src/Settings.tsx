import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, SIGNED_OUT, changePassword, getModels, getSession, getState, removeKey, saveBoostModel, saveEmbedModel, saveKey, saveLimits, signOut, type ServerState, type Session } from "./data.js";
import { searchWords } from "./Knowledge.js";
import { setDay, useDisplay } from "./lcd/display.js";
import { Key, Meter, Panel } from "./lcd/ui.js";
import { ModelChoosing, ModelServices } from "./ModelSettings.js";
import { DiscordBotPanel } from "./DiscordSettings.js";
import { PullRequests } from "./GithubSettings.js";
import { RoleInstructions } from "./RoleSettings.js";
import { Notifications } from "./NotifySettings.js";
import { ToolServers, WebAccess } from "./OutsideSettings.js";
import { TerminalAccess } from "./TerminalSettings.js";
import { Shell } from "./Shell.js";
import { MIN_PASSWORD } from "./SignIn.js";
import { useApp } from "./store.js";

const number = (n: number): string => n.toLocaleString("en-US");

const dollars = (n: number): string => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const dateOf = (iso: string): string => (iso === "" ? "" : new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" }));

const since = (iso: string): string => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const clock = (iso: string): string => (iso === "" ? "midnight" : new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }));

/** How the app is lit, the model key, the daily limits, how runs are isolated on this machine, and the owner's password. */
export function Settings() {
  const { setState: share } = useApp();
  const { day } = useDisplay();
  const [state, keep] = useState<ServerState | null>(null);
  // What is saved here changes what other screens say, so they are handed it too.
  const setState = (next: ServerState): void => {
    keep(next);
    share(next);
  };
  const [loadError, setLoadError] = useState("");
  const [key, setKey] = useState("");
  const [keyError, setKeyError] = useState("");
  const [keyNote, setKeyNote] = useState("");
  const [limit, setLimit] = useState("");
  const [usd, setUsd] = useState("");
  const [limitField, setLimitField] = useState<"usd" | "tokens">("tokens");
  const [limitError, setLimitError] = useState("");
  const [limitNote, setLimitNote] = useState("");
  const [busy, setBusy] = useState<"" | "key" | "remove" | "limit" | "boost" | "embed" | "password" | "out">("");
  const [embed, setEmbed] = useState("");
  const [embedError, setEmbedError] = useState("");
  const [embedNote, setEmbedNote] = useState("");
  const embedRef = useRef<HTMLInputElement>(null);
  const [boost, setBoost] = useState("");
  const [boostError, setBoostError] = useState("");
  const [boostNote, setBoostNote] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const boostRef = useRef<HTMLInputElement>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [passwordField, setPasswordField] = useState<"current" | "next">("current");
  const [passwordNote, setPasswordNote] = useState("");
  const id = useId();
  const keyRef = useRef<HTMLInputElement>(null);
  const limitRef = useRef<HTMLInputElement>(null);
  const usdRef = useRef<HTMLInputElement>(null);
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = "Settings · Ensemble";
    void getState().then(
      (found) => {
        setState(found);
        setLimit(found.usage.limit === 0 ? "" : String(found.usage.limit));
        setUsd(found.spend === null || found.spend.limitUsd === 0 ? "" : String(found.spend.limitUsd));
        setBoost(found.boostModel ?? "");
        setEmbed(found.search?.chosen ?? "");
      },
      (problem: unknown) => setLoadError(problem instanceof ApiError ? problem.message : "The settings could not be loaded."),
    );
    void getSession().then(setSession, () => undefined);
    // Offered as suggestions for the boost model. Without a key there is no list, and the field takes any name.
    void getModels().then(setModels, () => undefined);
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

  const submitEmbed = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setEmbedNote("");
    setEmbedError("");
    setBusy("embed");
    try {
      // Saving asks the model service for one embedding with this model, so what comes back says whether it would.
      const next = await saveEmbedModel(embed.trim());
      setState(next);
      setEmbed(next.search?.chosen ?? "");
      if (next.search === null || next.search.chosen === "") setEmbedNote("Saved: pages are found by their words alone.");
      else if (next.search.meaning) setEmbedNote(`Saved. The model service made an embedding with ${next.search.chosen}, so pages are found by what they mean as well.`);
      else setEmbedError(`Saved, but pages are still found by their words alone. ${next.search.reason ?? "The model service did not make an embedding."}`);
    } catch (problem) {
      setEmbedError(problem instanceof ApiError ? problem.message : "The model could not be saved.");
      embedRef.current?.focus();
    }
    setBusy("");
  };

  const submitBoost = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBoostNote("");
    setBoostError("");
    setBusy("boost");
    try {
      const next = await saveBoostModel(boost.trim());
      setState(next);
      setBoost(next.boostModel ?? "");
      setBoostNote(next.boostModel === null ? "Saved: no boost model. Boost on the monitor will say so." : `Saved: a boosted agent moves to ${next.boostModel}.`);
    } catch (problem) {
      setBoostError(problem instanceof ApiError ? problem.message : "The model could not be saved.");
      boostRef.current?.focus();
    }
    setBusy("");
  };

  const submitLimit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setLimitNote("");
    const fail = (message: string, where: "usd" | "tokens"): void => {
      setLimitError(message);
      setLimitField(where);
      (where === "usd" ? usdRef : limitRef).current?.focus();
    };
    const wantedUsd = usd.trim() === "" ? 0 : Number(usd.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(wantedUsd) || wantedUsd < 0) return fail("Give an amount in dollars, such as 5 or 2.50. Leave it empty for no limit.", "usd");
    const wanted = limit.trim() === "" ? 0 : Number(limit.replace(/[,_\s]/g, ""));
    if (!Number.isInteger(wanted) || wanted < 0) return fail("Give a whole number of tokens, such as 3000000. Leave it empty for no limit.", "tokens");
    setBusy("limit");
    setLimitError("");
    try {
      const next = await saveLimits({ dailyTokens: wanted, dailyUsd: wantedUsd });
      setState(next);
      const parts = [wantedUsd === 0 ? "no dollar limit" : `${dollars(wantedUsd)} a day`, wanted === 0 ? "no token limit" : `${number(wanted)} tokens a day`];
      setLimitNote(`Saved: ${parts.join(", and ")}.`);
    } catch (problem) {
      fail(problem instanceof ApiError ? problem.message : "The limits could not be saved.", "tokens");
    }
    setBusy("");
  };

  const source = state?.key.source;
  const usedUp = state !== null && state.usage.limit > 0 && state.usage.tokens >= state.usage.limit;
  const spend = state?.spend ?? null;
  const spentUp = spend !== null && !spend.legacy && spend.limitUsd > 0 && spend.todayUsd !== undefined && spend.todayUsd >= spend.limitUsd;
  return (
    <Shell skip="Skip to the settings" form>
      <h1 className="page-title">Settings</h1>
      <p className="lead">How the app is lit, what the team may spend, whose key it spends with, and how its work is kept apart from this machine.</p>
      {loadError && (
        <p className="err" role="alert">
          {loadError}
        </p>
      )}

      <Panel title="Display">
        <fieldset className="fld" style={{ marginTop: 0 }}>
          <legend>How the app is lit</legend>
          <label className="choice">
            <input type="radio" name={`${id}-display`} checked={!day} onChange={() => setDay(false)} />
            <span>
              <strong>Night</strong>
              <span className="hint">Light on dark. Kind to a screen that stays on.</span>
            </span>
          </label>
          <label className="choice">
            <input type="radio" name={`${id}-display`} checked={day} onChange={() => setDay(true)} />
            <span>
              <strong>Daylight</strong>
              <span className="hint">Dark on light, like a display read in the sun.</span>
            </span>
          </label>
        </fieldset>
        <p className="hint" style={{ marginTop: 12 }}>
          Tapping the clock changes it too, on every screen. This browser remembers the choice.
        </p>
      </Panel>

      {state && (
        <>
          <Panel title="Ollama key">
            <p className="prose">
              {source === "saved" && <>A key is saved on this machine{state.key.hint ? `, ending in ${state.key.hint}` : ""}.</>}
              {source === "environment" && (
                <>
                  The key was given where the app was started (OLLAMA_API_KEY){state.key.hint ? `, and ends in ${state.key.hint}` : ""}. It can only be
                  changed there.
                </>
              )}
              {source === "none" &&
                (state.models.services.some((service) => service.kind === "ollama" && service.ready)
                  ? "No key is needed: Ollama's models are served by this machine."
                  : state.canRunModels
                    ? "Ollama has no key. Models on the services below can be used without it."
                    : "No key is saved, so only the demo can run.")}
            </p>
            {state.key.canChange && (
              <form onSubmit={(event) => void submitKey(event)} noValidate>
                <div className="fld">
                  <label htmlFor={`${id}-key`}>{source === "saved" ? "Replace it with another Ollama key" : "Ollama key"}</label>
                  <p className="hint" id={`${id}-key-hint`}>
                    Make one at ollama.com, under Settings, then Keys. It is checked with Ollama, kept in a file on this machine that no run can read,
                    and never shown again.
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
                    <p className="err" id={`${id}-key-error`} role="alert">
                      {keyError}
                    </p>
                  )}
                </div>
                <div className="keys end">
                  <Key type="submit" className="btn on" busy={busy !== ""}>
                    {busy === "key" ? "Checking the key" : "Save the key"}
                  </Key>
                  {source === "saved" && (
                    <Key type="button" className="btn" onClick={() => void forget()} busy={busy !== ""}>
                      Remove the saved key
                    </Key>
                  )}
                </div>
              </form>
            )}
            <p className="saved" role="status">
              {keyNote}
            </p>
          </Panel>

          <ModelServices state={state} onState={setState} onModels={() => void getModels().then(setModels, () => {})} />
          <ModelChoosing state={state} onState={setState} models={models} />
          <RoleInstructions state={state} onState={setState} />
          <WebAccess state={state} onState={setState} />
          <ToolServers state={state} onState={setState} />
          <Notifications state={state} onState={setState} />
          <DiscordBotPanel state={state} onState={setState} />
          <PullRequests state={state} onState={setState} />
          <TerminalAccess />

          <Panel title="Daily limits">
            {spend?.legacy && (
              <p className="prose">
                This Ollama account is on an older plan that is not billed in dollars: {spend.legacy.sessionLeftPercent}% of the session and{" "}
                {spend.legacy.weeklyLeftPercent}% of the week are left. A dollar limit has no effect on it.
              </p>
            )}
            {spend && !spend.legacy && spend.todayUsd !== undefined && (
              <p className={spentUp ? "warn" : "prose"}>
                <span>
                  Ollama reports {dollars(spend.todayUsd)} used today
                  {spentUp ? ", which reaches the limit. No run can start until midnight." : "."}
                  {spend.included && ` The plan has ${dollars(spend.included.leftUsd)} of ${dollars(spend.included.ofUsd)} left${spend.included.until ? ` until ${dateOf(spend.included.until)}` : ""}.`}
                  {spend.purchasedUsd !== undefined && spend.purchasedUsd > 0 && ` Bought credit: ${dollars(spend.purchasedUsd)}.`}
                </span>
              </p>
            )}
            {spend?.problem && (
              <p className="warn">
                <span>
                  {spend.problem}
                  {spend.todayUsd === undefined ? "" : " The figures above are the last ones read."}
                </span>
              </p>
            )}
            {spend && !spend.legacy && spend.limitUsd > 0 && spend.todayUsd !== undefined && (
              <Meter label="Dollars used today" used={spend.todayUsd} limit={spend.limitUsd} show={dollars} />
            )}
            <p className={usedUp ? "warn" : "prose"} style={{ marginTop: 12 }}>
              <span>
                {state.usage.limit === 0
                  ? `Runs here have used ${number(state.usage.tokens)} tokens today.`
                  : usedUp
                    ? `Today's tokens are used up. Runs can start again ${clock(state.usage.resetsAt)}.`
                    : `Both counts start again ${clock(state.usage.resetsAt)}.`}
              </span>
            </p>
            {state.usage.limit > 0 && <Meter label="Tokens used today" used={state.usage.tokens} limit={state.usage.limit} />}
            <form onSubmit={(event) => void submitLimit(event)} noValidate>
              {spend && (
                <div className="fld">
                  <label htmlFor={`${id}-usd`}>Most dollars the account may use in a day</label>
                  <p className="hint" id={`${id}-usd-hint`}>
                    Checked against what Ollama itself says the account has used today, from this app or anywhere else. Once it is reached no run
                    starts, and runs that are going are stopped. Ollama's figures arrive a little late, so the token limit below is what holds in the
                    meantime. Leave this empty for no limit.
                    {state.models.services.length > 1 && " What the other model services charge is not read here: only the token limit covers them."}
                  </p>
                  <input
                    ref={usdRef}
                    id={`${id}-usd`}
                    className="short"
                    type="text"
                    inputMode="decimal"
                    value={usd}
                    onChange={(event) => setUsd(event.target.value)}
                    aria-describedby={`${id}-usd-hint${limitError && limitField === "usd" ? ` ${id}-limit-error` : ""}`}
                    aria-invalid={Boolean(limitError) && limitField === "usd"}
                    autoComplete="off"
                  />
                  {limitError && limitField === "usd" && (
                    <p className="err" id={`${id}-limit-error`} role="alert">
                      {limitError}
                    </p>
                  )}
                </div>
              )}
              <div className="fld">
                <label htmlFor={`${id}-limit`}>Most tokens all runs here may use in a day</label>
                <p className="hint" id={`${id}-limit-hint`}>
                  Counted by this app as each reply arrives. A run is given only what is left of the day, and no run starts once it is used up. The
                  demo is free and is not counted. Leave this empty for no limit.
                </p>
                <input
                  ref={limitRef}
                  id={`${id}-limit`}
                  className="short"
                  type="text"
                  inputMode="numeric"
                  value={limit}
                  onChange={(event) => setLimit(event.target.value)}
                  aria-describedby={`${id}-limit-hint${limitError && limitField === "tokens" ? ` ${id}-limit-error` : ""}`}
                  aria-invalid={Boolean(limitError) && limitField === "tokens"}
                  autoComplete="off"
                />
                {limitError && limitField === "tokens" && (
                  <p className="err" id={`${id}-limit-error`} role="alert">
                    {limitError}
                  </p>
                )}
              </div>
              <div className="keys end">
                <Key type="submit" className="btn on" busy={busy !== ""}>
                  Save the limits
                </Key>
              </div>
            </form>
            <p className="saved" role="status">
              {limitNote}
            </p>
          </Panel>

          <Panel title="Isolation">
            <p className={state.sandbox.isolated ? "prose" : "warn"}>
              <span>{state.sandbox.detail}</span>
            </p>
            <p className="hint" style={{ marginTop: 9 }}>
              {state.sandbox.isolated
                ? "This covers the command that installs a project and every test run. Installing is the one step that may use the network. The sandbox was tried on this machine when the app started, and held."
                : state.sandbox.refuses
                  ? "The app runs nothing on a project that it cannot isolate. Linux needs bubblewrap installed for the sandbox; macOS has what it needs; on Windows, run the app inside WSL."
                  : "The tests a run writes then execute as the account this app runs under, and can read what that account can. Use it only on projects and models you trust. Linux needs bubblewrap installed for the sandbox; macOS has what it needs; on Windows, run the app inside WSL."}
            </p>
          </Panel>

          {state.search !== null && (
            <Panel id="sec-search" title="Wiki search">
              <p className="prose">{searchWords(state.search)}</p>
              <form onSubmit={(event) => void submitEmbed(event)} noValidate>
                <div className="fld">
                  <label htmlFor={`${id}-embed`}>Embedding model</label>
                  <p className="hint" id={`${id}-embed-hint`}>
                    With an embedding model, the team is handed a wiki page that answers its request in other words, not only one that shares the
                    request's words. Name the model as the model service does; the app starts with {state.search.standard}. Not every key may make
                    embeddings: saving asks for one and says what came back.{" "}
                    {state.search.elsewhere
                      ? "Embeddings come from a server of their own, named where the app was started, so they are not counted toward the daily limits."
                      : "What embedding uses counts toward the daily limits."}{" "}
                    Leave this empty to go by words alone.
                  </p>
                  <input
                    ref={embedRef}
                    id={`${id}-embed`}
                    type="text"
                    list={`${id}-embed-models`}
                    value={embed}
                    onChange={(event) => setEmbed(event.target.value)}
                    aria-describedby={`${id}-embed-hint${embedError ? ` ${id}-embed-error` : ""}`}
                    aria-invalid={Boolean(embedError)}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                  />
                  <datalist id={`${id}-embed-models`}>
                    {[...new Set([state.search.standard, ...models.filter((name) => /embed|bge|minilm|e5/i.test(name))])].map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                  {embedError && (
                    <p className="err" id={`${id}-embed-error`} role="alert">
                      {embedError}
                    </p>
                  )}
                </div>
                <div className="keys end">
                  <Key type="submit" className="btn on" busy={busy !== ""}>
                    Save and try it
                  </Key>
                </div>
              </form>
              <p className="saved" role="status">
                {embedNote}
              </p>
            </Panel>
          )}

          <Panel title="Phone monitor">
            <p className="prose">
              <a href="#monitor">Open the monitor</a>: the team's display by itself, made for a phone left on a stand.
            </p>
            <p className="hint">
              On an iPhone, open it in Safari, then Share and Add to Home Screen: it then opens full-screen. It shows the run that is going, and lets
              you approve the plan or send it back. Tapping the work in the middle of its room comes back to the app.
            </p>
            <form onSubmit={(event) => void submitBoost(event)} noValidate>
              <div className="fld">
                <label htmlFor={`${id}-boost`}>Model a boosted agent is moved to</label>
                <p className="hint" id={`${id}-boost-hint`}>
                  The team's display has a second mode in which one agent can be moved to a heavier model while it works. This is that model, named
                  as the model service names it. A heavier model costs more for each reply. Leave this empty to have no boost.
                </p>
                <input
                  ref={boostRef}
                  id={`${id}-boost`}
                  type="text"
                  list={`${id}-boost-models`}
                  value={boost}
                  onChange={(event) => setBoost(event.target.value)}
                  aria-describedby={`${id}-boost-hint${boostError ? ` ${id}-boost-error` : ""}`}
                  aria-invalid={Boolean(boostError)}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                />
                <datalist id={`${id}-boost-models`}>
                  {models.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                {boostError && (
                  <p className="err" id={`${id}-boost-error`} role="alert">
                    {boostError}
                  </p>
                )}
              </div>
              <div className="keys end">
                <Key type="submit" className="btn on" busy={busy !== ""}>
                  Save the model
                </Key>
              </div>
            </form>
            <p className="saved" role="status">
              {boostNote}
            </p>
          </Panel>

          <Panel title="Version">
            <p className="prose">
              {state.version.commit === null ? "This app has been running" : <>Version {state.version.commit}, running</>} since {since(state.version.since)}.
            </p>
            <p className="hint">The version changes when the app is updated, and the time is when it last started. After a change is merged, this is where to see that it has arrived.</p>
          </Panel>

          {session?.required && (
            <Panel title="Password">
              <p className="prose">This app asks who is there, since other devices and programs can reach it. This browser is signed in for thirty days.</p>
              <form onSubmit={(event) => void submitPassword(event)} noValidate>
                <input type="text" name="username" autoComplete="username" value="owner" readOnly hidden />
                <div className="fld">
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
                    <p className="err" id={`${id}-password-error`} role="alert">
                      {passwordError}
                    </p>
                  )}
                </div>
                <div className="fld">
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
                    <p className="err" id={`${id}-password-error`} role="alert">
                      {passwordError}
                    </p>
                  )}
                </div>
                <div className="keys end">
                  <Key type="submit" className="btn on" busy={busy !== ""}>
                    {busy === "password" ? "Checking" : "Change the password"}
                  </Key>
                  <Key type="button" className="btn" onClick={() => void leave()} busy={busy !== ""}>
                    Sign out of this browser
                  </Key>
                </div>
              </form>
              <p className="saved" role="status">
                {passwordNote}
              </p>
            </Panel>
          )}
        </>
      )}
    </Shell>
  );
}
