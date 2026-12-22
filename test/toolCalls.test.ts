import assert from "node:assert/strict";
import { test } from "node:test";
import { runToolCalls } from "../src/toolCalls.ts";

test("searches asked for together run together, changes one after another, and the answers go back in the order asked", async () => {
  const log: string[] = [];
  let searches = 0;
  let searching = 0;
  let most = 0;
  const run = async (name: string, args: string) => {
    if (name === "web_search") {
      const nth = ++searches; // counted before the first wait
      if (nth > 2) return "Over the limit";
      most = Math.max(most, ++searching);
      await new Promise((r) => setTimeout(r, nth === 1 ? 30 : 5));
      searching--;
      return `found ${args}`;
    }
    log.push(`start ${args}`);
    await new Promise((r) => setTimeout(r, args === "A" ? 20 : 1));
    log.push(`end ${args}`);
    if (args === "B") throw new Error("not saved");
    return `saved ${args}`;
  };
  const calls = [["1", "web_search", "x"], ["2", "save_note", "A"], ["3", "web_search", "y"], ["4", "save_note", "B"], ["5", "web_search", "z"], ["6", "save_note", ""]].map(([id, name, args]) => ({ id, name, args }));
  const out = await runToolCalls(calls, run, { together: (n) => n === "web_search", failed: "the update failed" });
  assert.deepEqual(out.map((m) => [m.role, m.tool_call_id, m.content]), [
    ["tool", "1", "found x"], ["tool", "2", "saved A"], ["tool", "3", "found y"], ["tool", "4", "Error: not saved"], ["tool", "5", "Over the limit"], ["tool", "6", "saved {}"],
  ]);
  assert.equal(most, 2, "both searches at once");
  assert.deepEqual(log, ["start A", "end A", "start B", "end B", "start {}", "end {}"], "never two changes at once, and a failed one doesn't stop the next");
});
