import assert from "node:assert/strict";
import { test } from "node:test";
import { speechLine } from "../src/speechLine.ts";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** Stands in for a piece of audio. */
const clip = (n: number) => new Uint8Array([n]);

/** A voice whose pieces are finished by hand, in any order. */
function handVoice() {
  const calls: { text: string; signal: AbortSignal; finish: (w: Uint8Array | null) => void }[] = [];
  const speak = (text: string, signal: AbortSignal) =>
    new Promise<Uint8Array | null>((resolve) => {
      calls.push({ text, signal, finish: resolve });
      signal.addEventListener("abort", () => resolve(null));
    });
  return { calls, speak };
}

test("at most two speech calls run at once and the audio goes out in the reply's order", async () => {
  const v = handVoice();
  const out: number[] = [];
  const line = speechLine({ speak: v.speak, send: (w) => out.push(w[0]), signal: new AbortController().signal });
  for (const t of ["a", "b", "c", "d"]) line.add(t);
  await tick();
  assert.deepEqual(v.calls.map((c) => c.text), ["a", "b"]);
  v.calls[1].finish(clip(2)); // the second is ready first: it waits its turn, and makes room for the third
  await tick();
  assert.deepEqual([out, v.calls.map((c) => c.text)], [[], ["a", "b", "c"]]);
  v.calls[0].finish(clip(1));
  await tick();
  assert.deepEqual(out, [1, 2]);
  v.calls[2].finish(clip(3));
  await tick();
  v.calls[3].finish(clip(4));
  await line.done();
  assert.deepEqual(out, [1, 2, 3, 4]);
});

test("a piece that can't be spoken ends the speech there: the ones before it go, nothing after it", async () => {
  const v = handVoice();
  const out: number[] = [];
  const line = speechLine({ speak: v.speak, send: (w) => out.push(w[0]), signal: new AbortController().signal });
  for (const t of ["a", "b", "c", "d"]) line.add(t);
  await tick();
  v.calls[1].finish(null);
  await tick();
  assert.equal(v.calls.length, 2, "nothing new is asked for after a failure");
  assert.equal(v.calls[0].signal.aborted, false, "the piece before it is still wanted");
  v.calls[0].finish(clip(1));
  await line.done();
  assert.deepEqual(out, [1]);
  // A voice that throws is the same as one that gives nothing.
  const thrown = speechLine({ speak: async () => { throw new Error("down"); }, send: () => assert.fail("nothing to send"), signal: new AbortController().signal });
  thrown.add("a");
  await thrown.done();
});
