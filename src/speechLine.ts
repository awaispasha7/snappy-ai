// Speech for a reply that is still being written: pieces are made a few at a time and sent in the reply's order.

export type AudioBytes = Uint8Array;
export type Speak = (text: string, signal: AbortSignal) => Promise<AudioBytes | null>;

/**
 * Speaks pieces a few at a time and sends them in the order they were added. A piece that can't be spoken ends the speech
 * there: the ones before it still go, nothing after it does (a jump in the middle would sound broken). `atOnce`: how many
 * speech calls run together, 2 by default: the piece being waited for and the one after it.
 */
export function speechLine(o: { speak: Speak; send: (audio: AudioBytes) => void; signal: AbortSignal; atOnce?: number }) {
  const atOnce = Math.max(1, o.atOnce ?? 2);
  const stopper = new AbortController();
  const signal = AbortSignal.any([o.signal, stopper.signal]);
  const waiting: { text: string; made: (audio: AudioBytes | null) => void }[] = [];
  let running = 0;
  let failed = false;
  let sending: Promise<void> = Promise.resolve();

  const run = async (piece: (typeof waiting)[number]) => {
    running++;
    const audio = await o.speak(piece.text, signal).catch(() => null);
    running--;
    if (!audio) failed = true;
    piece.made(audio);
    pump();
  };
  const pump = () => {
    while (waiting.length && running < atOnce) {
      const piece = waiting.shift()!;
      if (failed || signal.aborted) piece.made(null);
      else void run(piece);
    }
  };

  return {
    add(text: string) {
      const made = new Promise<AudioBytes | null>((resolve) => waiting.push({ text, made: resolve }));
      pump();
      sending = sending.then(async () => {
        if (signal.aborted) return;
        const audio = await made;
        if (signal.aborted) return;
        if (!audio) return stopper.abort(); // also stops a later piece that is already being made
        o.send(audio);
      });
    },
    /** Resolves when every piece was sent, or the speech ended early. */
    done: () => sending,
    stop: () => stopper.abort(),
  };
}
