/**
 * What a conversation with the aide shows beyond what was said: the runs it
 * put up, as each stands, and where a link in its answer may lead. Kept apart
 * from the screen so that it can be checked without one.
 */
import type { ChatEvent, Proposal, ProposalView, TidyView } from "../data.js";

/** Every list of skills put up for removal in a conversation, by its name there, as each stands now. One is open at a time. */
export function tidiesOf(events: readonly ChatEvent[]): Map<string, TidyView> {
  const all = new Map<string, TidyView>();
  for (const event of events) {
    if (event.type === "tidy.proposed") {
      for (const earlier of all.values()) if (earlier.state === "open") earlier.state = "replaced";
      all.set(event.id, { id: event.id, remove: event.remove, state: "open" });
    } else if (event.type === "tidy.applied") {
      const found = all.get(event.tidy);
      if (found !== undefined) Object.assign(found, { state: "answered", removed: event.removed });
    }
  }
  return all;
}

/** Every run put up in a conversation, by its name there, as each stands now. One is open at a time. */
export function proposalsOf(events: readonly ChatEvent[]): Map<string, ProposalView> {
  const all = new Map<string, ProposalView>();
  for (const event of events) {
    if (event.type === "proposal.made") {
      for (const earlier of all.values()) if (earlier.state === "open") earlier.state = "replaced";
      const { type: _type, seq: _seq, at: _at, ...proposal } = event;
      all.set(proposal.id, { ...proposal, state: "open" });
    } else if (event.type === "proposal.started") {
      const found = all.get(event.proposal);
      if (found !== undefined) Object.assign(found, { state: "started", run: event.run });
    }
  }
  return all;
}

/** A tool the aide asked to use, as it stands: still waiting for the person, answered, or left behind when the aide stopped. */
export type AskState = "waiting" | "allowed" | "refused" | "dropped";

/**
 * Every tool the aide asked the person about, by the question's name, as each stands now. A question waits only
 * while the aide is still working: one that was never answered when it stopped can no longer be.
 */
export function asksOf(events: readonly ChatEvent[], busy: boolean): Map<string, AskState> {
  const all = new Map<string, AskState>();
  for (const event of events) {
    if (event.type === "tool.asked") all.set(event.ask, "waiting");
    else if (event.type === "tool.answered") all.set(event.ask, event.allowed ? "allowed" : event.by === "you" ? "refused" : "dropped");
    // A turn that ended leaves nothing waiting behind it.
    else if (event.type === "chat.answered" || event.type === "chat.failed") for (const [ask, state] of all) if (state === "waiting") all.set(ask, "dropped");
  }
  if (!busy) for (const [ask, state] of all) if (state === "waiting") all.set(ask, "dropped");
  return all;
}

/**
 * The uses of a tool that never happened because the person, or nobody, said it might not. The log notes each as
 * a use that did not work, right after the answer; a page that shows the answer does not need to say it twice.
 */
export function refusedUses(events: readonly ChatEvent[]): Set<number> {
  const seqs = new Set<number>();
  let refused = false;
  for (const event of events) {
    if (event.type === "tool.answered") refused = !event.allowed;
    else if (event.type === "chat.tool") {
      if (refused && !event.ok) seqs.add(event.seq);
      refused = false;
    }
  }
  return seqs;
}

/** What a proposed run would work on, in words. */
export function whereWords(proposal: Pick<Proposal, "source" | "sample" | "repo" | "folder">): string {
  if (proposal.source === "github") return `A copy of github.com/${proposal.repo ?? ""}`;
  if (proposal.source === "folder") return `A copy of the folder ${proposal.folder ?? ""}`;
  return "The sample project";
}

/**
 * Where a link written as [words](target) may lead: out to the web, or to a run or a wiki page of this app.
 * Anything else is not made a link at all, and is shown as the text it was written as.
 */
export function linkTarget(target: string): { href: string; outside: boolean } | undefined {
  if (/^https?:\/\/[^\s)]{1,500}$/.test(target)) return { href: target, outside: true };
  if (/^#(run|wiki)-[a-z0-9-]{1,80}$/.test(target)) return { href: target, outside: false };
  return undefined;
}

/** Ways to begin, offered while nothing has been said. Each puts words in the box for the person to finish. */
export const STARTERS: readonly { key: string; text: string }[] = [
  { key: "Think an idea through", text: "Help me think this through: " },
  { key: "Plan a run", text: "I want the team to build something. Help me shape it into a run: " },
  { key: "Ask about a run", text: "How did the last run go?" },
  { key: "Keep something", text: "Remember this: " },
];
