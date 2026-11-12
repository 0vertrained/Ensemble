/**
 * What a conversation with the aide shows beyond what was said: the runs it
 * put up, as each stands, and where a link in its answer may lead. Kept apart
 * from the screen so that it can be checked without one.
 */
import type { ChatEvent, Proposal, ProposalView } from "../data.js";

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
