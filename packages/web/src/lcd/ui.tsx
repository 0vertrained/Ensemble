/**
 * The pieces the app's own screens are made of: panels, robots, tags and
 * meters, drawn on the same display as the team's room.
 */
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type MouseEvent, type ReactNode, type Ref } from "react";
import { useDisplay } from "./display.js";
import { seatRow, type AgentState } from "../monitor/model.js";

/**
 * Follow a link to a part of the screen that is open, without changing the address: the address names the
 * screen, and reloading has to come back to it. Focus goes where the eye does.
 */
export function jumpTo(event: MouseEvent<HTMLAnchorElement>): void {
  const target = document.getElementById((event.currentTarget.getAttribute("href") ?? "").slice(1));
  if (target === null) return;
  event.preventDefault();
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

export const number = (n: number): string => n.toLocaleString("en-US");
export const plural = (n: number, one: string, many = `${one}s`): string => `${number(n)} ${n === 1 ? one : many}`;

/** How a robot stands: at work, waiting, wanting a person, powered down, or not in this run at all. */
export type Stance = AgentState | "off";

const STANCE: Record<Stance, { cls: string; opacity: number }> = {
  work: { cls: "s-work", opacity: 1 },
  wait: { cls: "s-wait", opacity: 1 },
  gate: { cls: "s-gate", opacity: 1 },
  done: { cls: "s-done", opacity: 0.35 },
  paused: { cls: "s-done", opacity: 0.75 },
  off: { cls: "s-off", opacity: 0.13 },
};

/** One agent's robot, moving the way that agent is at this moment. It is a picture of what the words beside it say. */
export function Robot({ seat, stance }: { seat: string; stance: Stance }): ReactNode {
  const { oc } = useDisplay();
  const how = STANCE[stance];
  return <span className={`${oc ? "mbc" : "mb ink"} ${how.cls}`} aria-hidden="true" style={{ backgroundPositionY: -seatRow(seat) * 72, opacity: how.opacity }} />;
}

export interface PanelProps {
  id?: string;
  title: string;
  /** Which heading this is on its page. */
  level?: 1 | 2 | 3;
  /** Whose work this is, and how they stand. */
  seat?: string;
  stance?: Stance;
  /** The line under the title. */
  by?: ReactNode;
  /** What stands at the right of the head, such as how far along this is. */
  side?: ReactNode;
  /** Nothing has been written here yet. */
  unlit?: boolean;
  /** The body can be shut. `open` says whether it starts open. */
  fold?: boolean;
  open?: boolean;
  /** The body runs to the panel's edges, for a list whose rows are lit across their whole width. */
  flush?: boolean;
  /** The page has no use for this part just now, and leaves it out. */
  gone?: boolean;
  /** Given, the title can take the focus: for when the thing that had it is gone from the page. */
  titleRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}

/** A bordered part of a screen, with whoever wrote it standing on the rule under its title. */
export function Panel({ id, title, level = 2, seat, stance = "wait", by, side, unlit = false, fold = false, open = true, flush = false, gone = false, titleRef, children }: PanelProps): ReactNode {
  const own = useId();
  if (gone) return null;
  const titleId = `${id ?? own}-title`;
  const Heading = `h${level}` as "h1" | "h2" | "h3";
  const head = (
    <>
      {seat !== undefined && <Robot seat={seat} stance={stance} />}
      <div className="pnl-names">
        <Heading className="pnl-title" id={titleId} ref={titleRef} tabIndex={titleRef === undefined ? undefined : -1}>
          {title}
        </Heading>
        {by !== undefined && by !== "" && <p className="pnl-by">{by}</p>}
      </div>
      {(side !== undefined || fold) && (
        <div className="pnl-side">
          {side}
          {fold && <span className="fold-mark" aria-hidden="true" />}
        </div>
      )}
    </>
  );
  const body = children === undefined || children === null || children === false ? null : <div className={`pnl-body${flush ? " flush" : ""}`}>{children}</div>;
  if (fold && body !== null) {
    return (
      <details className="pnl" id={id} open={open}>
        <summary className="pnl-head">{head}</summary>
        {body}
      </details>
    );
  }
  return (
    <section className={`pnl${unlit ? " unlit" : ""}`} id={id} aria-labelledby={titleId}>
      <div className="pnl-head">{head}</div>
      {body}
    </section>
  );
}

/**
 * A key that stays where the keyboard left it while its work is being done. A button that is switched off
 * loses the focus, and whoever pressed it with the keyboard is set down at the top of the page. This one keeps
 * the focus, says that it cannot be used just now, and does nothing when it is pressed. `busy` is for work in
 * hand; a key that cannot be used at all, such as Send with nothing written, is still switched off.
 */
export function Key({ busy = false, onClick, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; ref?: Ref<HTMLButtonElement> }): ReactNode {
  return (
    <button
      {...rest}
      aria-disabled={busy || undefined}
      onClick={(event) => {
        // Stopping the press here also stops a form from being sent a second time.
        if (busy) event.preventDefault();
        else onClick?.(event);
      }}
    >
      {children}
    </button>
  );
}

/**
 * A key whose press has to be confirmed. Pressed, two keys take its place: one that changes nothing, and one
 * that goes ahead. The key that changes nothing stands where the press was and is at least as wide as the key
 * it took the place of, so that a second press by mistake, in the same spot, does no harm. The focus goes with
 * them: to the key that changes nothing while the question is open, and back to this key when the answer is to
 * keep things as they are. Without that, the key that was pressed is gone from the page with the focus on it,
 * and whoever pressed it with the keyboard is set down at the top of the page.
 *
 * Whether the question is open is the caller's to hold, so that it can say beside the keys what going ahead
 * means, and close the question when the work is done.
 */
export function AskFirst({
  asking,
  onAsking,
  onYes,
  ask,
  yes,
  keep = "Keep it",
  busy = false,
}: {
  asking: boolean;
  onAsking: (asking: boolean) => void;
  onYes: () => void;
  /** What the key says before it is pressed. */
  ask: ReactNode;
  /** What the key that goes ahead says. */
  yes: ReactNode;
  /** What the key that changes nothing says. */
  keep?: ReactNode;
  busy?: boolean;
}): ReactNode {
  const asks = useRef<HTMLButtonElement>(null);
  const keeps = useRef<HTMLButtonElement>(null);
  const was = useRef(asking);
  /** How wide the key that asked was drawn. */
  const [wide, setWide] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (was.current === asking) return;
    was.current = asking;
    (asking ? keeps : asks).current?.focus();
  }, [asking]);
  return asking ? (
    <>
      <Key type="button" className="btn" style={wide === undefined ? undefined : { minWidth: wide }} onClick={() => onAsking(false)} busy={busy} ref={keeps}>
        {keep}
      </Key>
      <Key type="button" className="btn" onClick={onYes} busy={busy}>
        {yes}
      </Key>
    </>
  ) : (
    <Key
      type="button"
      className="btn"
      onClick={() => {
        setWide(asks.current?.offsetWidth);
        onAsking(true);
      }}
      busy={busy}
      ref={asks}
    >
      {ask}
    </Key>
  );
}

/** A small bordered label. `alarm` is for someone who needs a person, and blinks. */
export function Tag({ children, dim = false, alarm = false, still = false }: { children: ReactNode; dim?: boolean; alarm?: boolean; still?: boolean }): ReactNode {
  return <span className={`tag${dim ? " dim" : ""}${alarm ? ` alarm${still ? " steady" : ""}` : ""}`}>{children}</span>;
}

/** A name for a value, in the display's own way: the name small and half lit, the value after it. */
export function Labelled({ name, children }: { name: string; children: ReactNode }): ReactNode {
  return (
    <>
      <span className="lbl">{name}</span>
      {children}
    </>
  );
}

const SEGMENTS = 20;

/** How much of something is used, as lit segments, with the figures beside it. */
export function Meter({ label, used, limit, show = number }: { label: string; used: number; limit: number | undefined; show?: (n: number) => string }): ReactNode {
  const share = limit ? Math.min(1, used / limit) : 0;
  // Anything used at all lights the first segment, so a small spend is not shown as none.
  const lit = share <= 0 ? 0 : Math.max(1, Math.round(share * SEGMENTS));
  return (
    <div className="meter">
      <div className="meter-label">
        <span>{label}</span>
        <span>{limit ? `${show(used)} of ${show(limit)}` : show(used)}</span>
      </div>
      {limit !== undefined && limit > 0 && (
        <div className="seg" aria-hidden="true">
          {Array.from({ length: SEGMENTS }, (_, i) => (
            <i key={i} className={i < lit ? "on" : undefined} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A line that wants reading before anything else on the screen. */
export function Notice({ children }: { children: ReactNode }): ReactNode {
  return <p className="notice">{children}</p>;
}
