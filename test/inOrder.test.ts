import assert from "node:assert/strict";
import { test } from "node:test";
import { inOrder } from "../src/inOrder.ts";

test("keeps the items' order, never runs more than asked at once, and after a failure starts nothing new, waits for what runs and throws the first failure", async () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let running = 0;
  let most = 0;
  const out = await inOrder([40, 5, 20, 1, 10], 3, async (ms, i) => {
    most = Math.max(most, ++running);
    await wait(ms);
    running--;
    return `${i}:${ms}`;
  });
  assert.deepEqual([out, most], [["0:40", "1:5", "2:20", "3:1", "4:10"], 3]);
  assert.deepEqual(await inOrder([], 3, async () => 1), []);
  const started: number[] = [];
  let ended = 0;
  await assert.rejects(
    inOrder([0, 1, 2, 3, 4, 5], 3, async (i) => {
      started.push(i);
      await wait(i === 1 ? 5 : 30);
      ended++;
      if (i === 1) throw new Error("first");
      if (i === 2) throw new Error("second");
    }),
    /first/,
  );
  assert.deepEqual([started, ended], [[0, 1, 2], 3], "nothing new after the failure, and nothing left running");
});
