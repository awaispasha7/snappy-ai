// Plays a spoken reply that arrives in pieces: one after the other, never two at once. One <audio> element for all of them,
// kept for the whole visit: Safari on iPhone lets an element that was once started by a tap play again by itself, so after
// one tap the pieces and replies that follow should need no more taps.

export type AudioQueue = {
  /** Adds the next piece (a blob address, freed here once played or dropped). It starts at once when nothing is playing. */
  add: (url: string) => void;
  /** Stops at once and forgets everything still waiting. */
  stop: () => void;
  /** Starts the piece the browser refused to start by itself: call it inside a tap. */
  resume: () => void;
};

export function createAudioQueue(o: { onBlocked: (blocked: boolean) => void; makeAudio?: () => HTMLAudioElement; free?: (url: string) => void }): AudioQueue {
  const free = o.free ?? ((url: string) => URL.revokeObjectURL(url));
  const waiting: string[] = [];
  let audio: HTMLAudioElement | null = null;
  let current: string | null = null;

  const start = () => {
    const url = current;
    if (!audio || !url) return;
    // An answer about a piece that was stopped or passed since is about nothing on the page any more.
    audio.play().then(
      () => current === url && o.onBlocked(false),
      () => current === url && o.onBlocked(true), // the browser blocked autoplay: a button plays it inside a tap
    );
  };
  const next = () => {
    if (current) free(current);
    current = waiting.shift() ?? null;
    if (!current) return o.onBlocked(false);
    if (!audio) {
      audio = o.makeAudio ? o.makeAudio() : new Audio();
      // `ended` is checked because the event of a piece stopped at its very end can arrive after the next one was set.
      audio.addEventListener("ended", () => audio?.ended && current && next());
      audio.addEventListener("error", () => audio?.error && current && next()); // a piece that can't be played is passed over
    }
    audio.src = current;
    start();
  };

  return {
    add(url) {
      waiting.push(url);
      if (!current) next();
    },
    stop() {
      audio?.pause();
      if (current) free(current);
      waiting.forEach(free);
      waiting.length = 0;
      current = null;
      o.onBlocked(false);
    },
    resume: start,
  };
}
