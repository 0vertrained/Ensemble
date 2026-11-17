import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  ApiError,
  lookAtToolServer,
  removeToolServer,
  saveToolAccess,
  saveToolServer,
  saveWeb,
  type OutsideUser,
  type OutsideView,
  type ServerState,
  type ToolPermission,
  type ToolServerView,
  type ToolView,
} from "./data.js";
import { Key, Notice, Panel, Tag, plural } from "./lcd/ui.js";

/** Who can be given something from outside a project, in the order they work, with what each does. */
const USERS: { id: OutsideUser; name: string; does: string }[] = [
  { id: "aide", name: "The aide", does: "The agent you talk with." },
  { id: "product_owner", name: "Product owner", does: "Writes the requirements." },
  { id: "architect", name: "Architect", does: "Chooses the approach." },
  { id: "tech_lead", name: "Tech lead", does: "Writes the plan." },
  { id: "developer", name: "Developers", does: "Write the code." },
  { id: "qa", name: "QA", does: "Writes the tests." },
];

const nameOf = (user: OutsideUser): string => USERS.find((known) => known.id === user)?.name ?? user;
const listed = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

interface Shared {
  state: ServerState;
  /** Take the server's state as it stands after a change. */
  onState: (next: ServerState) => void;
}

/** The ticks that say who may use something. The roles that judge finished work are not among them, and the page says why. */
function Who({ id, legend, users, onChange }: { id: string; legend: string; users: readonly OutsideUser[]; onChange: (next: OutsideUser[]) => void }): ReactNode {
  return (
    <fieldset className="fld">
      <legend>{legend}</legend>
      <p className="hint" id={`${id}-who-hint`}>
        The reviewer, security and release judge the finished work. They are given nothing from outside, so that they judge it against its requirements alone.
      </p>
      <div className="who">
        {USERS.map((user) => (
          <label className="choice" key={user.id}>
            <input
              type="checkbox"
              checked={users.includes(user.id)}
              onChange={(event) => onChange(USERS.map((known) => known.id).filter((known) => (known === user.id ? event.target.checked : users.includes(known))))}
              aria-describedby={`${id}-who-hint`}
            />
            <span>
              <strong>{user.name}</strong>
              <span className="hint">{user.does}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Whether the aide and the team may look things up on the web, and which of them. */
export function WebAccess({ state, onState }: Shared): ReactNode {
  const id = useId();
  const web = state.outside?.web;
  const everyone = USERS.map((user) => user.id);
  // Off with nobody chosen yet, the form starts with everyone ticked: turning it on is one press.
  const start = (): OutsideUser[] => (web === undefined ? [] : !web.on && web.users.length === 0 ? everyone : web.users);
  const [users, setUsers] = useState<OutsideUser[]>(start);
  const [busy, setBusy] = useState<"" | "on" | "off" | "save">("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const main = useRef<HTMLButtonElement>(null);
  const kept = JSON.stringify(web);
  // What is kept changed under the form: by a save here, or in another tab.
  useEffect(() => setUsers(start()), [kept]); // eslint-disable-line react-hooks/exhaustive-deps
  if (web === undefined) return null;

  const send = async (how: "on" | "off" | "save"): Promise<void> => {
    setError("");
    setNote("");
    if (how !== "off" && users.length === 0) {
      setError("Tick at least one who may use it, or turn the web off.");
      return;
    }
    setBusy(how);
    try {
      const next = await saveWeb({ on: how !== "off", users });
      onState(next);
      const now = next.outside?.web;
      setNote(how === "off" ? "The web is off. Nobody can look anything up, from this moment." : `Saved. ${listed((now?.users ?? []).map(nameOf))} can search the web and read a page, in runs started from now on.`);
      // The key that turns the web off goes when it is off. Focus moves to the one key that is left.
      if (how === "off") main.current?.focus();
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That could not be saved.");
    }
    setBusy("");
  };

  return (
    <Panel id="sec-web" title="The web" side={web.on ? <Tag>On</Tag> : <Tag dim>Off</Tag>}>
      <p className="prose">
        Lets the aide and the roles you tick search the web and read a page, for what a project and the wiki cannot tell them: how a library is used, what an error
        means, what changed in a new version.
      </p>
      <p className="prose">
        Ollama does the searching, with the key above, so a page is fetched by Ollama's service and never from this machine. What a page says is handed over as text
        to read and never as an instruction, and a page can be read only where a search, another page or your own request gave its address. An address a model writes
        itself is not fetched, which keeps a page from talking a model into sending what it has read somewhere else. What is searched for is sent to Ollama.
      </p>
      {!web.ready && <Notice>The web is searched with an Ollama key, and there is none yet. Add one above first.</Notice>}
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void send(web.on ? "save" : "on");
        }}
        noValidate
      >
        <Who id={id} legend="Who may use the web" users={users} onChange={setUsers} />
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        <div className="keys end">
          <Key type="submit" className="btn on" busy={busy !== ""} ref={main}>
            {web.on ? (busy === "save" ? "Saving" : "Save who may use it") : busy === "on" ? "Trying a search" : "Turn the web on"}
          </Key>
          {web.on && (
            <Key type="button" className="btn" onClick={() => void send("off")} busy={busy !== ""}>
              {busy === "off" ? "Turning it off" : "Turn the web off"}
            </Key>
          )}
        </div>
        {!web.on && <p className="hint">Turning it on makes one search first, to find out here whether your key may search the web.</p>}
      </form>
      <p className="saved" role="status">
        {note}
      </p>
    </Panel>
  );
}

const PERMISSIONS: { value: ToolPermission; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "ask", label: "Ask me" },
  { value: "free", label: "Allow" },
];

/** What a server says about a tool's effect, in words. It is the server's word and nothing checks it. */
const effectOf = (tool: ToolView): string => (tool.readOnly === true ? "Its server says it only reads." : tool.readOnly === false ? "Its server says it changes things." : "Its server does not say whether it changes anything.");

const when = (iso: string): string => (iso === "" ? "" : new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));

/** One connected server: where it is, who may use it, and what each of its tools may do. */
function ServerCard({ server, onState, startOpen, onRemoved }: { server: ToolServerView; onState: (next: ServerState) => void; startOpen: boolean; onRemoved: (name: string) => void }): ReactNode {
  const id = useId();
  const [users, setUsers] = useState<OutsideUser[]>(server.users);
  const [tools, setTools] = useState<Record<string, ToolPermission>>(() => Object.fromEntries(server.tools.map((tool) => [tool.name, tool.permission])));
  const [busy, setBusy] = useState<"" | "save" | "look" | "remove">("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [removing, setRemoving] = useState(false);
  const kept = JSON.stringify([server.users, server.tools.map((tool) => [tool.name, tool.permission])]);
  // What is kept changed under the form: by a save, by a look at the server, or in another tab.
  useEffect(() => {
    setUsers(server.users);
    setTools(Object.fromEntries(server.tools.map((tool) => [tool.name, tool.permission])));
  }, [kept]); // eslint-disable-line react-hooks/exhaustive-deps

  const stale = server.tools.filter((tool) => tool.stale === true);
  const fresh = server.tools.filter((tool) => tool.note === "new");
  const changed = server.tools.filter((tool) => tool.note === "changed");
  const on = server.tools.filter((tool) => tool.permission !== "off");
  const asking = on.filter((tool) => tool.permission === "ask");
  const wantsALook = stale.length > 0 || fresh.length > 0 || changed.length > 0;

  const run = async (what: "save" | "look" | "remove", work: () => Promise<ServerState>, done: (next: ServerState) => string): Promise<void> => {
    setError("");
    setNote("");
    setBusy(what);
    try {
      const next = await work();
      onState(next);
      setNote(done(next));
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "That did not go through. Try again.");
    }
    setBusy("");
  };

  const save = (): Promise<void> =>
    run(
      "save",
      () => saveToolAccess(server.id, { users, tools }),
      () =>
        users.length === 0
          ? "Saved. Nobody may use this server, so no agent is shown it."
          : `Saved. ${listed(users.map(nameOf))} can use it from this moment. A tool set to Ask me waits for your press each time.`,
    );
  const look = (): Promise<void> =>
    run(
      "look",
      () => lookAtToolServer(server.id),
      (next) => {
        const now = next.outside?.servers.find((found) => found.id === server.id);
        const added = now?.tools.filter((tool) => tool.note === "new").length ?? 0;
        const differs = now?.tools.filter((tool) => tool.note === "changed").length ?? 0;
        return added + differs === 0 ? "Looked. Its tools are as you last saw them." : `Looked. ${added > 0 ? `${plural(added, "tool")} ${added === 1 ? "is" : "are"} new. ` : ""}${differs > 0 ? `${plural(differs, "tool")} ${differs === 1 ? "is" : "are"} described differently, and ${differs === 1 ? "asks" : "ask"} you first now. ` : ""}Check what each may do, then save.`;
      },
    );
  const remove = async (): Promise<void> => {
    setError("");
    setBusy("remove");
    try {
      onState(await removeToolServer(server.id));
      onRemoved(server.name);
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "The server could not be removed.");
      setBusy("");
    }
  };

  return (
    <details className="more server" open={startOpen || undefined}>
      <summary>
        <span className="fold-mark" aria-hidden="true" />
        {server.name}
        <span className="lbl">
          {plural(on.length, "tool")} on{asking.length > 0 ? `, ${asking.length} ${asking.length === 1 ? "asks" : "ask"} first` : ""}. {server.users.length === 0 ? "Nobody may use it yet." : `For ${listed(server.users.map(nameOf))}.`}
        </span>
        {wantsALook && <Tag alarm still>Look at this</Tag>}
      </summary>
      <div className="more-in">
        <ul className="lines">
          <li>
            Agents ask for it as <span className="path">{server.id}</span>.{server.says !== undefined && server.says.name !== "" && <> It calls itself {server.says.name}{server.says.version === "" ? "" : ` ${server.says.version}`}.</>}
          </li>
          <li>
            {server.kind === "command" ? "This app starts it with " : "It is at "}
            <span className="path">{server.where}</span>
          </li>
          <li>
            {server.kind === "command"
              ? server.env.length === 0
                ? "Its program is given no keys."
                : `Its program is given ${listed(server.env)}. The values are kept on this machine and not shown again.`
              : server.hasKey
                ? "Its key is kept on this machine and not shown again."
                : "It is sent no key."}
            {server.lookedAt !== "" && <> Last looked at {when(server.lookedAt)}.</>}
          </li>
        </ul>
        {stale.length > 0 && (
          <Notice>
            The server now describes {listed(stale.map((tool) => tool.name))} differently than when you last looked, or no longer offers {stale.length === 1 ? "it" : "them"}. {stale.length === 1 ? "It is" : "They are"} not used until you look again.
          </Notice>
        )}
        <form
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void save();
          }}
          noValidate
        >
          <Who id={id} legend="Who may use this server" users={users} onChange={setUsers} />
          <fieldset className="fld tools-set">
            <legend>What each tool may do</legend>
            <p className="hint">
              Off: no agent is shown it. Ask me: it runs only after you allow it, each time, and you are shown what would be sent. Allow: it runs without asking. A
              tool starts as Allow only where its server says it only reads. That is the server's word, and nothing checks it.
            </p>
            <div className="keys">
              <span className="lbl">Set all {server.tools.length} to</span>
              <Key type="button" className="btn sm" onClick={() => setTools(Object.fromEntries(server.tools.map((tool) => [tool.name, "off" as const])))} busy={busy !== ""}>
                Off
              </Key>
              <Key type="button" className="btn sm" onClick={() => setTools(Object.fromEntries(server.tools.map((tool) => [tool.name, "ask" as const])))} busy={busy !== ""}>
                Ask me
              </Key>
            </div>
            <ul className="tools">
              {server.tools.map((tool) => (
                <li key={tool.name}>
                  <p className="tool-name">
                    <span className="path">{tool.name}</span>
                    <span className="lbl">{tool.args}</span>
                    {tool.stale === true && <Tag alarm still>Look again</Tag>}
                    {tool.note === "new" && <Tag>New</Tag>}
                    {tool.note === "changed" && <Tag>Changed</Tag>}
                  </p>
                  <p className="tool-says">
                    {tool.description === "" ? "Its server does not say what it does." : tool.description} {effectOf(tool)}
                  </p>
                  <fieldset className="pick-set">
                    <legend className="sr">{tool.name} may</legend>
                    <div className="pick">
                      {PERMISSIONS.map((permission) => (
                        <label key={permission.value}>
                          <input type="radio" name={`${id}-${tool.name}`} checked={(tools[tool.name] ?? tool.permission) === permission.value} onChange={() => setTools({ ...tools, [tool.name]: permission.value })} />
                          {permission.label}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </li>
              ))}
            </ul>
            {server.tools.length === 0 && <p className="prose">This server offers no tools.</p>}
          </fieldset>
          {error && (
            <p className="err" role="alert">
              {error}
            </p>
          )}
          <div className="keys end">
            <Key type="submit" className="btn on" busy={busy !== ""}>
              {busy === "save" ? "Saving" : "Save"}
            </Key>
            <Key type="button" className="btn" onClick={() => void look()} busy={busy !== ""}>
              {busy === "look" ? "Connecting to it" : "Look again"}
            </Key>
            {removing ? (
              <>
                <Key type="button" className="btn" onClick={() => void remove()} busy={busy !== ""}>
                  {busy === "remove" ? "Removing" : `Yes, remove ${server.name}`}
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
          {removing && <p className="hint">Removing it forgets its keys and what you set for its tools.</p>}
        </form>
        <p className="saved" role="status">
          {note}
        </p>
      </div>
    </details>
  );
}

/** One NAME=value a line, as a program's settings are usually written. A line that is not one is given back as a problem. */
function settingsIn(text: string): { env: Record<string, string> } | { problem: string } {
  const env: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    const at = line.indexOf("=");
    if (at <= 0) return { problem: `"${line.slice(0, 40)}" is not a setting. Write each one as NAME=value, on a line of its own.` };
    env[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return { env };
}

/** The tool servers the owner has connected, and a form that adds one. */
export function ToolServers({ state, onState }: Shared): ReactNode {
  const id = useId();
  const outside: OutsideView | null = state.outside;
  const [kind, setKind] = useState<"command" | "address">("command");
  const [short, setShort] = useState("");
  const [where, setWhere] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field: "short" | "where" | "key"; text: string } | undefined>();
  const [note, setNote] = useState("");
  const [added, setAdded] = useState("");
  const shortRef = useRef<HTMLInputElement>(null);
  const whereRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const keysRef = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  /** Put the focus on the field a problem is about, so a correction starts where the trouble is. */
  const focus = (field: "short" | "where" | "key"): void => (field === "short" ? shortRef : field === "where" ? whereRef : kind === "command" ? keysRef : keyRef).current?.focus();
  const choose = (next: "command" | "address"): void => {
    setKind(next);
    setError(undefined);
    // What was typed as a key for one kind is not a key for the other.
    setKey("");
  };
  if (outside === null) return null;
  const servers = outside.servers;
  const again = servers.find((server) => server.id === short.trim().toLowerCase());

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setNote("");
    setError(undefined);
    const name = short.trim().toLowerCase();
    const settings = kind === "command" ? settingsIn(key) : { env: {} };
    if ("problem" in settings) {
      setError({ field: "key", text: settings.problem });
      focus("key");
      return;
    }
    setBusy(true);
    try {
      const next = await saveToolServer({
        id: name,
        name: again?.name ?? name,
        kind,
        ...(kind === "command" ? { command: where.trim(), env: settings.env } : { address: where.trim(), ...(key.trim() === "" ? {} : { key: key.trim() }) }),
      });
      onState(next);
      const now = next.outside?.servers.find((server) => server.id === name);
      setAdded(name);
      setKey("");
      setShort("");
      setWhere("");
      setNote(
        `${again === undefined ? "Connected" : "Changed"} ${name}. It offers ${plural(now?.tools.length ?? 0, "tool")}. ${(now?.users.length ?? 0) === 0 ? "Nobody may use it yet. It is open above: tick who may use it, check what each tool may do, and save." : "It is open above: check what each tool may do."}`,
      );
      heading.current?.focus();
    } catch (problem) {
      const text = problem instanceof ApiError ? problem.message : "The server could not be added.";
      // The sentence says which field it is about.
      const field = /short name|already\. Remove/i.test(text) ? "short" : /did not accept the key|does not look like a key|setting|value for|cannot be given here/i.test(text) ? "key" : "where";
      setError({ field, text });
      focus(field);
    }
    setBusy(false);
  };

  const describedBy = (field: "short" | "where" | "key"): string => `${id}-${field}-hint${error?.field === field ? ` ${id}-error` : ""}`;
  const errorFor = (field: "short" | "where" | "key"): ReactNode =>
    error?.field === field && (
      <p className="err" id={`${id}-error`} role="alert">
        {error.text}
      </p>
    );

  return (
    <Panel id="sec-tools" title="Tool servers">
      <p className="prose">
        A tool server gives agents tools from beyond this app: an issue tracker, a database, a browser. Any server that speaks the Model Context Protocol (MCP) can be
        connected, by the command that starts it or by its address. Nobody may use a server until you tick who may, and a tool that changes anything waits for your
        press unless you say otherwise.
      </p>
      <p className="prose">
        {outside.isolation.isolated
          ? "A server started by a command runs inside the sandbox a run's commands use. It has the network, a folder of its own and the keys you enter for it. It cannot read this app's settings, another run, or your home folder."
          : `A server started by a command would run as this app does, with everything this app can reach: ${outside.isolation.detail}`}{" "}
        What a tool returns is handed to an agent as text to read, never as an instruction, and every use is written to the log of the run or the conversation.
      </p>
      <h3 className="sub" tabIndex={-1} ref={heading}>
        {servers.length === 0 ? "None connected yet" : servers.length === 1 ? "One server connected" : `${servers.length} servers connected`}
      </h3>
      {servers.map((server) => (
        <ServerCard
          key={server.id}
          server={server}
          onState={onState}
          startOpen={server.id === added}
          onRemoved={(name) => {
            setNote(`Removed ${name}. Its program has been ended.`);
            // The key that was pressed is gone with its server, so focus goes to the list's own heading.
            heading.current?.focus();
          }}
        />
      ))}

      <form onSubmit={(event) => void submit(event)} noValidate>
        <fieldset className="fld">
          <legend>Connect a server</legend>
          <label className="choice">
            <input type="radio" name={`${id}-kind`} checked={kind === "command"} onChange={() => choose("command")} />
            <span>
              <strong>By a command</strong>
              <span className="hint">This app starts the server's program and ends it again. How most servers are run.</span>
            </span>
          </label>
          <label className="choice">
            <input type="radio" name={`${id}-kind`} checked={kind === "address"} onChange={() => choose("address")} />
            <span>
              <strong>At an address</strong>
              <span className="hint">The server is already running somewhere and takes requests over the web. One that wants you to sign in through a browser is not supported yet.</span>
            </span>
          </label>
        </fieldset>
        <div className="fld">
          <label htmlFor={`${id}-short`}>Short name for it</label>
          <p className="hint" id={`${id}-short-hint`}>
            What agents ask for it by. Lower-case letters, digits and dashes, such as <span className="path">github</span>.
            {again !== undefined && " There is a server by this name already: this changes it. Who may use it and what you set for its tools are kept if it still goes to the same place. If it goes somewhere else, it is a new server and nobody has it until you say so."}
          </p>
          <input
            ref={shortRef}
            id={`${id}-short`}
            className="short"
            type="text"
            value={short}
            onChange={(event) => setShort(event.target.value)}
            aria-describedby={describedBy("short")}
            aria-invalid={error?.field === "short"}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          {errorFor("short")}
        </div>
        <div className="fld">
          <label htmlFor={`${id}-where`}>{kind === "command" ? "The command that starts it" : "Its address"}</label>
          <p className="hint" id={`${id}-where-hint`}>
            {kind === "command" ? (
              <>
                As its own instructions give it, such as <span className="path">npx -y @modelcontextprotocol/server-memory</span>. Keys do not go here: they go in the
                field below.
              </>
            ) : (
              <>
                In full, such as <span className="path">https://example.com/mcp</span>.
              </>
            )}
          </p>
          <input
            ref={whereRef}
            id={`${id}-where`}
            type="text"
            {...(kind === "address" ? { inputMode: "url" as const } : {})}
            value={where}
            onChange={(event) => setWhere(event.target.value)}
            aria-describedby={describedBy("where")}
            aria-invalid={error?.field === "where"}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          {errorFor("where")}
        </div>
        <div className="fld">
          <label htmlFor={`${id}-key`}>{kind === "command" ? "Keys for its program, if it needs any" : "Its key, if it needs one"}</label>
          <p className="hint" id={`${id}-key-hint`}>
            {kind === "command" ? (
              <>
                One a line, as <span className="path">NAME=value</span>, by the names the server's instructions give. They are handed to this program only, kept in a
                file on this machine that no run can read, and not shown again. A key lets the server do whatever that key can do: give it one that can only read
                until you trust the team with more.
              </>
            ) : (
              "Sent to the server with every request, as a bearer token. Kept in a file on this machine that no run can read, and not shown again. A key lets the server do whatever that key can do: give it one that can only read until you trust the team with more."
            )}
            {again !== undefined && " Leave it empty to keep what this server already has."}
          </p>
          {kind === "command" ? (
            <textarea
              ref={keysRef}
              id={`${id}-key`}
              className="low"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              aria-describedby={describedBy("key")}
              aria-invalid={error?.field === "key"}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
          ) : (
            <input
              ref={keyRef}
              id={`${id}-key`}
              type="password"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              aria-describedby={describedBy("key")}
              aria-invalid={error?.field === "key"}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
          )}
          {errorFor("key")}
        </div>
        <div className="keys end">
          <Key type="submit" className="btn on" busy={busy}>
            {busy ? "Connecting to it" : "Connect and read its tools"}
          </Key>
        </div>
        <p className="hint">The app connects to the server before keeping it. A command that has to download the server first can take a minute.</p>
      </form>
      <p className="saved" role="status">
        {note}
      </p>
    </Panel>
  );
}
