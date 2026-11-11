import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, choosePassword, signIn, type Session } from "./data.js";

export const MIN_PASSWORD = 10;

/**
 * The screen in front of the app when it runs on a server: choose the owner's password the first time, type it
 * after that.
 */
export function SignIn({ configured, onDone }: { configured: boolean; onDone: (session: Session) => void }) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [field, setField] = useState<"password" | "again">("password");
  const [busy, setBusy] = useState(false);
  const id = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = `${configured ? "Sign in" : "Choose a password"} · Ensemble`;
  }, [configured]);

  const fail = (message: string, where: "password" | "again" = "password"): void => {
    setError(message);
    setField(where);
    (where === "again" ? againRef : passwordRef).current?.focus();
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (password === "") return fail(configured ? "Type the password." : "Choose a password first.");
    if (!configured) {
      if (password.length < MIN_PASSWORD) return fail(`That is ${password.length} characters. Use at least ${MIN_PASSWORD}.`);
      if (again !== password) return fail("The two do not match. Type the same password again.", "again");
    }
    setBusy(true);
    setError("");
    try {
      onDone(await (configured ? signIn(password) : choosePassword(password)));
    } catch (problem) {
      setBusy(false);
      fail(problem instanceof ApiError ? problem.message : "That did not work. Try again.");
    }
  };

  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to the form
      </a>
      <header className="bar desk">
        <div className="bar-title">
          <p className="bar-name">Ensemble</p>
        </div>
      </header>
      <div className="frame single">
        <main className="sheet" id="main">
          <span className="crop tl" aria-hidden="true" />
          <span className="crop tr" aria-hidden="true" />
          <span className="crop bl" aria-hidden="true" />
          <span className="crop br" aria-hidden="true" />
          <h1>{configured ? "Sign in" : "Choose a password"}</h1>
          <p className="lead">
            {configured
              ? "Other devices can reach this app, so it asks who is there. This browser stays signed in for thirty days."
              : "Other devices can reach this app, so it asks who is there. Nobody has chosen its password yet: the one you choose now is the one it will ask for."}
          </p>
          <form onSubmit={(event) => void submit(event)} noValidate>
            {/* Lets a password manager file the password under a name. */}
            <input type="text" name="username" autoComplete="username" value="owner" readOnly hidden />
            <div className="field">
              <label htmlFor={`${id}-password`}>Password</label>
              {!configured && (
                <p className="hint" id={`${id}-hint`}>
                  At least {MIN_PASSWORD} characters. A few unrelated words work well. It cannot be recovered from here; if it is lost, it is
                  reset on the machine the app runs on.
                </p>
              )}
              <input
                ref={passwordRef}
                id={`${id}-password`}
                name="password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={configured ? "current-password" : "new-password"}
                aria-describedby={[configured ? "" : `${id}-hint`, error && field === "password" ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined}
                aria-invalid={Boolean(error) && field === "password"}
                autoFocus
              />
              {error && field === "password" && (
                <p className="error" id={`${id}-error`} role="alert">
                  {error}
                </p>
              )}
            </div>
            {!configured && (
              <div className="field">
                <label htmlFor={`${id}-again`}>The same password again</label>
                <input
                  ref={againRef}
                  id={`${id}-again`}
                  name="password-again"
                  type="password"
                  value={again}
                  onChange={(event) => setAgain(event.target.value)}
                  autoComplete="new-password"
                  aria-describedby={error && field === "again" ? `${id}-error` : undefined}
                  aria-invalid={Boolean(error) && field === "again"}
                />
                {error && field === "again" && (
                  <p className="error" id={`${id}-error`} role="alert">
                    {error}
                  </p>
                )}
              </div>
            )}
            <div className="actions">
              <button type="submit" className="btn solid" disabled={busy}>
                {busy ? "Checking" : configured ? "Sign in" : "Set the password"}
              </button>
            </div>
          </form>
        </main>
      </div>
    </div>
  );
}
