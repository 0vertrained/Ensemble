/**
 * What each agent is writing right now. This is for watching only: nothing
 * here is part of a run's record, and all of it is gone when the reply is in.
 */

export interface LiveText {
  agent: string;
  kind: string;
  subject?: string;
  text: string;
}

/** One piece of news about a reply being written, as the server sends it. */
export interface LiveChunk {
  agent: string;
  kind: string;
  subject?: string;
  chunk: string;
  /** The reply is being asked for again from the start: what arrived of it so far is to be dropped. */
  restart?: boolean;
}

/** The text being written, after one more piece of it has arrived or a reply has started over. */
export function withChunk(current: ReadonlyMap<string, LiveText>, chunk: LiveChunk): Map<string, LiveText> {
  const next = new Map(current);
  const before = chunk.restart === true ? "" : (next.get(chunk.agent)?.text ?? "");
  const text = before + chunk.chunk;
  // A reply that has started over shows nothing until its first piece comes, like one that has not begun.
  if (text === "") next.delete(chunk.agent);
  else next.set(chunk.agent, { agent: chunk.agent, kind: chunk.kind, ...(chunk.subject === undefined ? {} : { subject: chunk.subject }), text });
  return next;
}

/** The text being written, once these agents' replies are in or have been turned down. */
export function without(current: ReadonlyMap<string, LiveText>, agents: readonly string[]): Map<string, LiveText> {
  const next = new Map(current);
  agents.forEach((agent) => next.delete(agent));
  return next;
}
