/**
 * How to use the app from a terminal: the two lines that fetch the terminal app and run it, written with the
 * address this page was opened at, so they can be copied as they stand.
 */
import { useId, type ReactNode } from "react";
import { Notice, Panel } from "./lcd/ui.js";

/** An address only this computer can open. A command that names it works nowhere else. */
const onlyHere = (address: string): boolean => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(address);

export function TerminalAccess(): ReactNode {
  const id = useId();
  const here = window.location.origin;
  const line = (name: string, label: string, hint: string, command: string): ReactNode => (
    <div className="fld">
      <label htmlFor={`${id}-${name}`}>{label}</label>
      <p className="hint" id={`${id}-${name}-hint`}>
        {hint}
      </p>
      <input id={`${id}-${name}`} type="text" readOnly value={command} aria-describedby={`${id}-${name}-hint`} onFocus={(event) => event.target.select()} spellCheck={false} />
    </div>
  );
  return (
    <Panel id="sec-terminal" title="From a terminal">
      <p className="prose">
        The same app, typed instead of pressed: talk to the aide, start a run it put up, read a plan and approve it, answer a tool that waits, and watch the team
        work. It runs on any computer that has Node, signs in with your password, and can do nothing this app's own screens cannot.
      </p>
      {line("fetch", "Fetch it", "One file. Nothing else of the app is needed where it runs.", `curl -o ensemble.mjs ${here}/ensemble.mjs`)}
      {line("run", "Run it", "Type /help once it is open. It keeps your session, never your password, in a file only your account can read.", `node ensemble.mjs --server ${here}`)}
      {onlyHere(here) && <Notice>These lines name this computer, so they work on this computer only. On another one, open the app at the address that computer uses for it and copy them from there.</Notice>}
      <p className="hint" style={{ marginTop: 12 }}>
        It says so when it has fallen behind the app. Fetch it again then.
      </p>
    </Panel>
  );
}
