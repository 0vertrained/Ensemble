import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, removeService, saveModels, saveService, type ModelChoices, type ServerState, type ServiceView } from "./data.js";
import { Key, Panel } from "./lcd/ui.js";

/** The services a person can add without knowing an address, and one for everything else that speaks the OpenAI API. */
const KINDS = [
  { pick: "anthropic", kind: "anthropic", name: "Anthropic", hint: "Claude models. Make a key in the Claude Console." },
  { pick: "openai", kind: "openai", name: "OpenAI", hint: "Make a key on platform.openai.com." },
  { pick: "openrouter", kind: "openai", name: "OpenRouter", hint: "Many makers' models behind one key." },
  {
    pick: "switchyard",
    kind: "switchyard",
    name: "Switchyard",
    hint: "Your own LLM gateway. Each call tells it which role made it and which run it is for, so it can show what each one cost.",
  },
  { pick: "other", kind: "openai", name: "", hint: "Any service or server that speaks the OpenAI API: LM Studio, vLLM, Gemini's compatible address." },
] as const;

type Choice = (typeof KINDS)[number]["pick"];

/** The roles a run's team is made of, in the order they work, with the model each uses when it has none of its own. */
const ROLES: { id: string; name: string; tier: "strong" | "fast" }[] = [
  { id: "product_owner", name: "Product owner", tier: "fast" },
  { id: "architect", name: "Architect", tier: "strong" },
  { id: "designer", name: "Designer", tier: "strong" },
  { id: "tech_lead", name: "Tech lead", tier: "strong" },
  { id: "developer", name: "Developers", tier: "strong" },
  { id: "reviewer", name: "Reviewer", tier: "strong" },
  { id: "qa", name: "QA", tier: "strong" },
  { id: "security", name: "Security", tier: "strong" },
  { id: "release", name: "Release", tier: "fast" },
];

const keyWords = (service: ServiceView): string =>
  service.key === "none"
    ? "No key."
    : service.key === "environment"
      ? `Its key was given where the app was started${service.hint ? `, and ends in ${service.hint}` : ""}.`
      : `Its key is saved on this machine${service.hint ? `, ending in ${service.hint}` : ""}.`;

interface Shared {
  state: ServerState;
  /** Take the server's state as it stands after a change. */
  onState: (next: ServerState) => void;
  /** A change here may add or take away models, so the list of them is read again. */
  onModels: () => void;
}

/** The model services beside Ollama: which are set up, and a form that adds one. */
export function ModelServices({ state, onState, onModels }: Shared): ReactNode {
  const id = useId();
  const [pick, setPick] = useState<Choice>("anthropic");
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<{ field: "name" | "address" | "key"; text: string } | undefined>();
  const [note, setNote] = useState("");
  const [listError, setListError] = useState("");
  const refs = { name: useRef<HTMLInputElement>(null), address: useRef<HTMLInputElement>(null), key: useRef<HTMLInputElement>(null) };
  const heading = useRef<HTMLHeadingElement>(null);

  const others = state.models.services.filter((service) => service.kind !== "ollama");
  const chosen = KINDS.find((kind) => kind.pick === pick) ?? KINDS[0];
  const other = pick === "other";
  // Switchyard runs wherever its owner put it, so its address is asked for too.
  const needsAddress = other || pick === "switchyard";

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setNote("");
    setError(undefined);
    setListError("");
    const short = other ? name.trim().toLowerCase() : pick;
    setBusy("save");
    try {
      const next = await saveService({
        kind: chosen.kind,
        id: short,
        name: other ? name.trim() : chosen.name,
        ...(needsAddress ? { address: address.trim() } : {}),
        ...(key.trim() === "" ? {} : { key: key.trim() }),
      });
      onState(next);
      onModels();
      setKey("");
      setNote(`Saved. Its models are written with ${short}/ in front, such as ${short}/NAME.`);
    } catch (problem) {
      const text = problem instanceof ApiError ? problem.message : "The service could not be saved.";
      // The sentence says which field it is about. Focus goes there, so a correction starts where the trouble is.
      const field = other && /short name|another name/i.test(text) ? "name" : needsAddress && /address|reached/i.test(text) ? "address" : "key";
      setError({ field, text });
      refs[field].current?.focus();
    }
    setBusy("");
  };

  const remove = async (service: ServiceView): Promise<void> => {
    setNote("");
    setListError("");
    setBusy(`remove ${service.id}`);
    try {
      onState(await removeService(service.id));
      onModels();
      setNote(`Removed ${service.name}.`);
      // The key that was pressed is gone with its row, so focus goes to the panel's own heading.
      heading.current?.focus();
    } catch (problem) {
      setListError(problem instanceof ApiError ? problem.message : "The service could not be removed.");
    }
    setBusy("");
  };

  const describedBy = (field: "name" | "address" | "key"): string => `${id}-${field}-hint${error?.field === field ? ` ${id}-error` : ""}`;
  const errorFor = (field: "name" | "address" | "key"): ReactNode =>
    error?.field === field && (
      <p className="err" id={`${id}-error`} role="alert">
        {error.text}
      </p>
    );

  return (
    <Panel id="sec-services" title="Other model services">
      <p className="prose">
        Ollama is set up with its key, above. A service added here can be used beside it or in its place. A model on one is written with the service in front:{" "}
        <span className="path">anthropic/claude-sonnet-5-5</span>.
      </p>
      <h3 className="sub" tabIndex={-1} ref={heading}>
        {others.length === 0 ? "None added yet" : others.length === 1 ? "One service added" : `${others.length} services added`}
      </h3>
      {others.length > 0 && (
        <ul className="lines services">
          {others.map((service) => (
            <li key={service.id}>
              <span className="lbl">{service.name}</span>
              <span>
                {/* The address comes last and ends the line, so a long one does not leave a full stop alone on the next. */}
                Its models are written <span className="path">{service.id}/NAME</span>. {keyWords(service)} It is at <span className="path">{service.address}</span>
              </span>
              {service.removable && (
                <Key type="button" className="btn sm" onClick={() => void remove(service)} busy={busy !== ""} aria-label={`Remove ${service.name}`}>
                  Remove
                </Key>
              )}
            </li>
          ))}
        </ul>
      )}
      {listError && (
        <p className="err" role="alert">
          {listError}
        </p>
      )}

      <form onSubmit={(event) => void submit(event)} noValidate>
        <fieldset className="fld">
          <legend>Add a service</legend>
          {KINDS.map((kind) => (
            <label className="choice" key={kind.pick}>
              <input
                type="radio"
                name={`${id}-kind`}
                checked={pick === kind.pick}
                onChange={() => {
                  setPick(kind.pick);
                  setError(undefined);
                }}
              />
              <span>
                <strong>{kind.name === "" ? "Another service" : kind.name}</strong>
                <span className="hint">{kind.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {other && (
          <div className="fld">
            <label htmlFor={`${id}-name`}>Short name for it</label>
            <p className="hint" id={`${id}-name-hint`}>
              Goes in front of its models' names. Lower-case letters, digits and dashes, such as <span className="path">lmstudio</span>.
            </p>
            <input
              ref={refs.name}
              id={`${id}-name`}
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-describedby={describedBy("name")}
              aria-invalid={error?.field === "name"}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
            {errorFor("name")}
          </div>
        )}
        {needsAddress && (
          <div className="fld">
            <label htmlFor={`${id}-address`}>Its address</label>
            <p className="hint" id={`${id}-address-hint`}>
              In full, up to the version: <span className="path">{other ? "http://localhost:1234/v1" : "http://switchyard:8080/v1"}</span>.
            </p>
            <input
              ref={refs.address}
              id={`${id}-address`}
              type="text"
              inputMode="url"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              aria-describedby={describedBy("address")}
              aria-invalid={error?.field === "address"}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
            {errorFor("address")}
          </div>
        )}
        <div className="fld">
          <label htmlFor={`${id}-key`}>{other ? "Its key, if it needs one" : `${chosen.name} key`}</label>
          <p className="hint" id={`${id}-key-hint`}>
            The service is asked whether it takes the key before anything is saved. The key is kept in a file on this machine that no run can read, and never shown
            again.{others.some((service) => service.id === (other ? name.trim().toLowerCase() : pick)) ? " Leave it empty to keep the key this service already has." : ""}
          </p>
          <input
            ref={refs.key}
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
          {errorFor("key")}
        </div>
        <div className="keys end">
          <Key type="submit" className="btn on" busy={busy !== ""}>
            {busy === "save" ? "Asking the service" : "Check and save"}
          </Key>
        </div>
      </form>
      <p className="saved" role="status">
        {note}
      </p>
    </Panel>
  );
}

interface Chosen {
  strong: string;
  fast: string;
  aide: string;
  roles: Record<string, string>;
  backups: string[];
}

const formOf = (choices: ModelChoices, backups: number): Chosen => ({
  strong: choices.strong ?? "",
  fast: choices.fast ?? "",
  aide: choices.aide ?? "",
  roles: Object.fromEntries(ROLES.map((role) => [role.id, choices.roles?.[role.id] ?? ""])),
  backups: Array.from({ length: backups }, (_, at) => choices.backups?.[at] ?? ""),
});

/** Which model does what: the team's two models, the aide's, one for any single role, and the backups. */
export function ModelChoosing({ state, onState, models }: ChoosingProps): ReactNode {
  const id = useId();
  const most = state.models.mostBackups;
  const [form, setForm] = useState<Chosen>(() => formOf(state.models.chosen, most));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const first = useRef<HTMLInputElement>(null);
  // Open from the start where a role has a model of its own, so a choice that is in force is never out of sight.
  const [rolesOpen, setRolesOpen] = useState(() => Object.keys(state.models.chosen.roles ?? {}).length > 0);
  const saved = JSON.stringify(state.models.chosen);
  // What is kept changed under the form: by a save here, or in another tab.
  useEffect(() => setForm(formOf(state.models.chosen, most)), [saved, most]); // eslint-disable-line react-hooks/exhaustive-deps

  const standard = state.defaultModel;
  const strong = form.strong.trim() || form.fast.trim() || standard;
  const fast = form.fast.trim() || form.strong.trim() || standard;
  const ownRoles = ROLES.filter((role) => (form.roles[role.id] ?? "").trim() !== "").length;

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setNote("");
    setError("");
    setBusy(true);
    try {
      const next = await saveModels({
        strong: form.strong.trim(),
        fast: form.fast.trim(),
        aide: form.aide.trim(),
        roles: Object.fromEntries(Object.entries(form.roles).map(([role, model]) => [role, model.trim()])),
        backups: form.backups.map((model) => model.trim()).filter((model) => model !== ""),
      });
      onState(next);
      const line = next.models.chosen.backups ?? [];
      setNote(`Saved. ${line.length === 0 ? "There is no backup: a model that does not answer stops the run it is in." : `When a model does not answer, its call goes to ${line.join(", then ")}.`}`);
    } catch (problem) {
      setError(problem instanceof ApiError ? problem.message : "The models could not be saved.");
      first.current?.focus();
    }
    setBusy(false);
  };

  const field = (name: string, label: string, hint: string, value: string, change: (next: string) => void, more: { ref?: boolean; placeholder?: string } = {}): ReactNode => (
    <div className="fld" key={name}>
      <label htmlFor={`${id}-${name}`}>{label}</label>
      {hint !== "" && (
        <p className="hint" id={`${id}-${name}-hint`}>
          {hint}
        </p>
      )}
      <input
        {...(more.ref ? { ref: first } : {})}
        id={`${id}-${name}`}
        type="text"
        list={`${id}-models`}
        value={value}
        placeholder={more.placeholder}
        onChange={(event) => change(event.target.value)}
        aria-describedby={[hint !== "" ? `${id}-${name}-hint` : "", more.ref && error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined}
        {...(more.ref ? { "aria-invalid": Boolean(error) } : {})}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
      />
    </div>
  );

  return (
    <Panel id="sec-models" title="Models">
      <p className="prose">
        Which model does what, in every run started from now on. A field left empty takes the model above it, and the first takes the model the app was started with
        {standard === "" ? "" : <>: <span className="path">{standard}</span></>}. The form that starts a run can still name other models for that run alone.
      </p>
      <form onSubmit={(event) => void submit(event)} noValidate>
        {field("strong", "Model that designs, writes and checks code", "Used by the architect, designer, tech lead, developers, reviewer, QA and security.", form.strong, (next) => setForm({ ...form, strong: next }), { ref: true, placeholder: standard })}
        {error && (
          <p className="err" id={`${id}-error`} role="alert">
            {error}
          </p>
        )}
        {field("fast", "Model for the lighter roles", "Used by the product owner and for the release note.", form.fast, (next) => setForm({ ...form, fast: next }), { placeholder: strong })}
        {field("aide", "Model for the aide", "The agent you talk with, under Talk to the aide.", form.aide, (next) => setForm({ ...form, aide: next }), { placeholder: fast })}

        <details className="more" open={rolesOpen} onToggle={(event) => setRolesOpen(event.currentTarget.open)}>
          <summary>
            <span className="fold-mark" aria-hidden="true" />
            A model for one role
            <span className="lbl">{ownRoles === 0 ? "Optional. None set." : ownRoles === 1 ? "One role has its own." : `${ownRoles} roles have their own.`}</span>
          </summary>
          <div className="more-in">
            <p className="hint">Lets a heavier model do only the work that needs it. A role left empty uses the model for its kind of work, above.</p>
            {ROLES.map((role) =>
              field(`role-${role.id}`, role.name, "", form.roles[role.id] ?? "", (next) => setForm({ ...form, roles: { ...form.roles, [role.id]: next } }), { placeholder: role.tier === "strong" ? strong : fast }),
            )}
          </div>
        </details>

        <fieldset className="fld">
          <legend>Backup models</legend>
          <p className="hint">
            When a model does not answer, its call goes to the first of these, then the next. Without one, a model that fails stops the run it is in. A backup on
            another service still works when a whole service is down.
          </p>
          {form.backups.map((model, at) =>
            field(`backup-${at}`, at === 0 ? "First backup" : at === 1 ? "Second backup" : "Third backup", "", model, (next) => setForm({ ...form, backups: form.backups.map((kept, i) => (i === at ? next : kept)) })),
          )}
        </fieldset>
        <datalist id={`${id}-models`}>
          {models.map((model) => (
            <option key={model} value={model} />
          ))}
        </datalist>
        <div className="keys end">
          <Key type="submit" className="btn on" busy={busy}>
            {busy ? "Checking the names" : "Save the models"}
          </Key>
        </div>
      </form>
      <p className="saved" role="status">
        {note}
      </p>
    </Panel>
  );
}

interface ChoosingProps {
  state: ServerState;
  onState: (next: ServerState) => void;
  /** Every model the services list, by the names a run would use. */
  models: string[];
}
