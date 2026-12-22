// Work that may run for one thing (a conversation, a document) only one at a time.
//
// Why it saves waiting: a chat reply's stream can end as soon as the reply is written, and the slow follow-up (reading the
// conversation into a summary, say) runs after it. A second read, or a "save" pressed at once, must then wait its turn
// instead of writing over it.
//
// For one long-lived Node server: the slots live in this process. On serverless, or with several servers, use a queue or a
// database lock instead. A restart loses the work in hand, so start only work that can be done again.

type Slot = { next: (() => Promise<unknown>) | null; done: Promise<void> };

declare global {
  var __oneAtATime: Map<string, Map<string, Slot>> | undefined;
}

/** `name`: one set of slots for the whole server, whichever route's bundle asks. */
export function oneAtATime(name: string) {
  const all = (globalThis.__oneAtATime ??= new Map());
  const slots = all.get(name) ?? new Map<string, Slot>();
  all.set(name, slots);

  /**
   * Starts `work` in the background and returns at once. When something already runs for `key`, `work` runs once after it,
   * however often it was asked for meanwhile. A failure is logged, never thrown.
   */
  function start(key: string, work: () => Promise<unknown>): void {
    const busy = slots.get(key);
    if (busy) {
      busy.next = work;
      return;
    }
    const mine: Slot = { next: work, done: Promise.resolve() };
    slots.set(key, mine);
    mine.done = (async () => {
      while (mine.next) {
        const run = mine.next;
        mine.next = null;
        try {
          await run();
        } catch (err) {
          console.error(`[${name}] background work failed`, err instanceof Error ? err.message : err);
        }
      }
      // In the same step as the check above, so work asked for now is never lost.
      slots.delete(key);
    })();
  }

  /** Resolves once nothing runs or waits for `key`; at once when nothing does. Never throws. */
  async function wait(key: string): Promise<void> {
    for (let slot = slots.get(key); slot; slot = slots.get(key)) await slot.done;
  }

  /** Runs `work` once nothing else runs for `key`, and keeps everything else out until it ends. Not from inside itself. */
  async function alone<T>(key: string, work: () => Promise<T>): Promise<T> {
    // Not wait(): the check and the claim must be one step, or two callers woken together would both go in.
    for (let slot = slots.get(key); slot; slot = slots.get(key)) await slot.done;
    let end = () => {};
    const mine: Slot = { next: null, done: new Promise<void>((resolve) => (end = resolve)) };
    slots.set(key, mine);
    try {
      return await work();
    } finally {
      slots.delete(key);
      if (mine.next) start(key, mine.next); // asked for meanwhile
      end();
    }
  }

  return { start, wait, alone, running: (key: string) => slots.has(key) };
}
