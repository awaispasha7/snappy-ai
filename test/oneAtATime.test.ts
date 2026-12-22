import assert from "node:assert/strict";
import { test } from "node:test";
import { oneAtATime } from "../src/oneAtATime.ts";

test("background work never overlaps for one key, runs once more when asked meanwhile, and everyone who must see it waits", async () => {
  const reads = oneAtATime(`test-${Math.random()}`);
  const log: string[] = [];
  let inside = 0;
  const job = (name: string, ms = 5, fail = false) => async () => {
    assert.equal(++inside, 1, `${name} is alone`);
    log.push(name);
    await new Promise((r) => setTimeout(r, ms));
    inside--;
    if (fail) throw new Error("model down");
    return name;
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    reads.start("a", job("first", 10, true));
    assert.equal(reads.running("a"), true, "known from the moment it starts");
    assert.equal(reads.running("b"), false);
    reads.start("a", job("dropped"));
    reads.start("a", job("again")); // asked twice meanwhile: once is enough, with the latest
    await reads.wait("a");
    assert.deepEqual(log, ["first", "again"], "a failed one doesn't stop the next");
    assert.equal(reads.running("a"), false);
    await reads.wait("a"); // nothing running: at once

    // A press or a lock: after what runs, never beside another, with its own answer or error.
    log.length = 0;
    reads.start("a", job("background"));
    const two = Promise.all([reads.alone("a", job("lock", 10)), reads.alone("a", job("press"))]);
    await new Promise((r) => setTimeout(r, 8));
    reads.start("a", job("asked during the lock"));
    assert.deepEqual(await two, ["lock", "press"]);
    await reads.wait("a");
    assert.deepEqual([...log].sort(), ["asked during the lock", "background", "lock", "press"]);
    assert.deepEqual(log.slice(0, 2), ["background", "lock"]);
    await assert.rejects(reads.alone("a", job("fails", 1, true)), /model down/);
    assert.equal(reads.running("a"), false, "a failure frees the key");
  } finally {
    console.error = quiet;
  }
  // Every route's own copy of the module shares the slots.
  const name = `test-shared-${Math.random()}`;
  oneAtATime(name).start("k", () => new Promise((r) => setTimeout(r, 1)));
  assert.equal(oneAtATime(name).running("k"), true);
});
