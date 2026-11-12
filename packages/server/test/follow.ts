import type { RunEvent } from "@ensemble/core";
import type { RunManager } from "../src/index.js";

/**
 * Follow a run until it stops being live. `onEvent` can act on the run while it goes.
 *
 * What the run did before anyone listened is heard too, each event once. A run is going from the moment it is
 * started, and on a slow machine it can ask for its plan to be approved before the test that started it has
 * begun to listen. A test that heard only what came after would wait for a question that was already asked.
 */
export async function follow(manager: RunManager, id: string, onEvent?: (event: RunEvent) => void | Promise<void>): Promise<RunEvent[]> {
  const seen = new Set<number>();
  const acting: Promise<void>[] = [];
  const hear = (event: RunEvent): void => {
    if (seen.has(event.seq)) return;
    seen.add(event.seq);
    // After the run has taken its next step, as a person's answer would arrive.
    acting.push(new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => onEvent?.(event)));
  };
  let past: Promise<void> = Promise.resolve();
  await new Promise<void>((resolve) => {
    // A run that is over says so at once, before there is anything to stop listening to.
    let stop = (): void => {};
    stop = manager.subscribe(id, (message) => {
      if (message.type === "event") hear(message.event);
      if (message.type === "end") {
        stop();
        resolve();
      }
    });
    past = manager.events(id).then((events) => events.forEach(hear));
  });
  await past;
  await Promise.all(acting);
  return manager.events(id);
}
