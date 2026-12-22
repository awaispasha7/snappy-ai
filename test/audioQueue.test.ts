import assert from "node:assert/strict";
import { test } from "node:test";
import { createAudioQueue } from "../src/audioQueue.ts";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** An <audio> element that plays nothing: `end()` finishes the piece it holds. */
function fakeAudio(allow: () => boolean) {
  const on: Record<string, () => void> = {};
  const played: string[] = [];
  const el = {
    src: "", ended: false, error: null as unknown, paused: true,
    addEventListener: (name: string, f: () => void) => void (on[name] = f),
    play: async () => {
      if (!allow()) throw new DOMException("blocked", "NotAllowedError");
      el.ended = false;
      el.paused = false;
      played.push(el.src);
    },
    pause: () => void (el.paused = true),
  };
  return { el, played, end: () => ((el.ended = true), (el.paused = true), on.ended()), break: () => ((el.error = {}), on.error(), (el.error = null)) };
}

test("pieces play one after another on one element, and stopping forgets the rest", async () => {
  const a = fakeAudio(() => true);
  const freed: string[] = [];
  let made = 0;
  const p = createAudioQueue({ onBlocked: () => {}, makeAudio: () => (made++, a.el as unknown as HTMLAudioElement), free: (u) => freed.push(u) });
  p.add("1");
  p.add("2");
  assert.deepEqual(a.played, ["1"], "the second waits: never two at once");
  a.end();
  assert.deepEqual([a.played, freed], [["1", "2"], ["1"]]);
  a.end();
  p.add("3"); // arrived after a silence: it starts at once
  p.add("4");
  a.break(); // a piece that can't be played is passed over
  assert.deepEqual(a.played, ["1", "2", "3", "4"]);
  p.add("5");
  p.stop();
  assert.equal(a.el.paused, true);
  a.end(); // a late event of the stopped piece starts nothing
  assert.deepEqual([a.played.length, [...freed].sort(), made], [4, ["1", "2", "3", "4", "5"], 1]);
  p.add("6");
  assert.equal(a.played.at(-1), "6");
});

test("when the browser blocks sound, a tap starts the piece that was held and the rest follow", async () => {
  let allowed = false;
  const a = fakeAudio(() => allowed);
  const blocked: boolean[] = [];
  const p = createAudioQueue({ onBlocked: (b) => blocked.push(b), makeAudio: () => a.el as unknown as HTMLAudioElement, free: () => {} });
  p.add("1");
  p.add("2");
  await tick();
  assert.deepEqual([a.played, blocked.at(-1)], [[], true]);
  allowed = true;
  p.resume();
  await tick();
  assert.deepEqual([a.played, blocked.at(-1)], [["1"], false]);
  a.end();
  assert.deepEqual(a.played, ["1", "2"]);
  // Stopped while blocked: the button goes too.
  allowed = false;
  p.stop();
  p.add("3");
  await tick();
  assert.equal(blocked.at(-1), true);
  p.stop();
  assert.equal(blocked.at(-1), false);
});
