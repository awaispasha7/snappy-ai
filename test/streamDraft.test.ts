import assert from "node:assert/strict";
import { test } from "node:test";
import { addDraft, jsonTextReader, retryWait, streamDraft, type ChatChunk, type DraftEvent } from "../src/streamDraft.ts";

const readIn = (json: string, size: number, key = "long_text") => {
  const next = jsonTextReader(key);
  let out = "";
  for (let i = 0; i < json.length; i += size) out += next(json.slice(i, i + size));
  return out;
};

test("the text comes out whole however the JSON is cut, escapes and emoji included", () => {
  const text = '## HEADING\n\tSay "hi" \\ / é 😀 \u2028 {not} [a] "long_text": "no"\r\n';
  const plain = JSON.stringify({ long_text: text, title: "Hello", notes: ["one"] });
  const escaped = plain.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  assert.ok(escaped.includes("\\ud83d\\ude00"));
  for (const json of [plain, escaped, JSON.stringify(JSON.parse(plain), null, 2)]) {
    for (const size of [1, 2, 3, 5, 7, 11, json.length]) assert.equal(readIn(json, size), text, `pieces of ${size}`);
  }
});

test("only the top-level key counts, in any order", () => {
  const json = JSON.stringify({
    title: 'the "long_text": "decoy" key',
    notes: ["long_text", { long_text: "deeper" }],
    extra: { long_text: "deeper still" },
    n: 1.5,
    long_text: "The real one",
    after: "long_text",
  });
  for (const size of [1, 4, json.length]) assert.equal(readIn(json, size), "The real one");
  assert.equal(readIn(JSON.stringify({ other: "Trial", long_text: "x" }), 3, "other"), "Trial");
  assert.equal(readIn(JSON.stringify({ long_text: null, title: "Hi" }), 1), "");
  assert.equal(readIn("not json at all", 1), "");
});

test("an unfinished escape or half an emoji waits for the rest", () => {
  const next = jsonTextReader("p");
  assert.equal(next('{"p":"a\\'), "a");
  assert.equal(next("n"), "\n");
  assert.equal(next("\\ud83d"), "");
  assert.equal(next("\\ude0"), "");
  assert.equal(next("0!"), "😀!");
  assert.equal(next('"'), "");
  assert.equal(next(',"q":"more"}'), "", "nothing after the text has ended");
});

const say = (...pieces: string[]): ChatChunk[] => [...pieces.map((content) => ({ choices: [{ delta: { content }, finish_reason: null }] })), { choices: [{ delta: {}, finish_reason: "stop" }] }];
async function* from(chunks: (ChatChunk | Error)[]) {
  for (const c of chunks) {
    if (c instanceof Error) throw c;
    yield c;
  }
}
/** Runs streamDraft over the given tries; a try is its chunks, or the error it opens with. */
async function run(tries: ((ChatChunk | Error)[] | Error)[], timeoutMs = 1_000) {
  const events: DraftEvent[] = [];
  const waits: number[] = [];
  let opened = 0;
  const raw = await streamDraft({
    key: "p",
    timeoutMs,
    totalMs: 3_000,
    onDraft: (e) => events.push(e),
    sleep: async (ms) => waits.push(ms),
    open: async () => {
      const t = tries[opened++];
      if (t instanceof Error) throw t;
      return from(t);
    },
  }).catch((err: Error) => err);
  return { raw, events, waits, opened, draft: events.reduce<string | null>((d, e) => addDraft(d, e), "") };
}
const status = (code: number, headers?: Record<string, string>) => Object.assign(new Error(String(code)), { status: code, headers });

test("the raw answer comes back whole, the draft on the way", async () => {
  const r = await run([say('{"p":"He', 'llo","b":', '"x"}')]);
  assert.equal(r.raw, '{"p":"Hello","b":"x"}');
  assert.deepEqual(r.events, [{ type: "text", text: "He" }, { type: "text", text: "llo" }]);
  assert.equal(r.opened, 1);
});

test("one retry at most, and a second try starts the draft again", async () => {
  const cut = await run([[say('{"p":"Half')[0], new Error("reset")], say('{"p":"Whole"}')]);
  assert.equal(cut.raw, '{"p":"Whole"}');
  assert.deepEqual(cut.events, [{ type: "text", text: "Half" }, { type: "restart" }, { type: "text", text: "Whole" }]);
  assert.equal(cut.draft, "Whole");
  // A connection that is simply cut ends the stream quietly: without the model's "stop" it isn't an answer.
  assert.equal((await run([[say('{"p":"Half')[0]], say('{"p":"Whole"}')])).raw, '{"p":"Whole"}');
  const twice = await run([status(500), status(503), say('{"p":"never"}')]);
  assert.ok(twice.raw instanceof Error);
  assert.equal(twice.opened, 2);
  assert.deepEqual(twice.events, [], "nothing was shown, so nothing to restart");
  // An answer cut by the length limit is an answer: it isn't asked for again.
  const long = await run([[...say('{"p":"Lo').slice(0, 1), { choices: [{ delta: {}, finish_reason: "length" }] }]]);
  assert.equal(long.raw, '{"p":"Lo');
  assert.equal(long.opened, 1);
});

test("what is retried, and how long it waits", async () => {
  for (const code of [400, 401, 403, 404, 422]) assert.equal(retryWait(status(code)), null, String(code));
  for (const code of [408, 409, 429, 500, 503]) assert.equal(retryWait(status(code)), 500, String(code));
  assert.equal(retryWait(new Error("socket")), 500);
  assert.equal(retryWait(status(429, { "retry-after": "3" })), 3_000);
  assert.equal(retryWait(status(429, { "retry-after-ms": "250" })), 250);
  assert.equal(retryWait(Object.assign(new Error("429"), { status: 429, headers: new Headers({ "Retry-After": "3" }) })), 3_000, "a Headers object reads the same");
  assert.equal(retryWait(status(429, { "retry-after": "900" })), 500, "never a very long wait");
  const bad = await run([status(400), say('{"p":"never"}')]);
  assert.equal((bad.raw as unknown as { status: number }).status, 400);
  assert.equal(bad.opened, 1);
});

test("a try that goes silent is stopped, and nothing it says later is shown", async () => {
  const signals: AbortSignal[] = [];
  const events: DraftEvent[] = [];
  const err = await streamDraft({
    key: "p",
    timeoutMs: 30,
    totalMs: 1_000,
    sleep: async () => {},
    onDraft: (e) => events.push(e),
    open: async (signal) => {
      signals.push(signal);
      return (async function* () {
        yield say('{"p":"slow')[0];
        await new Promise((r) => setTimeout(r, 80));
        yield say(" too late")[0];
      })();
    },
  }).catch((e: Error) => e);
  assert.match((err as Error).message, /too long/);
  assert.equal(signals.length, 2);
  assert.ok(signals.every((s) => s.aborted));
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(events, [{ type: "text", text: "slow" }, { type: "restart" }, { type: "text", text: "slow" }], "nothing from a stopped try");
});

test("a long text still being written isn't cut, and both tries together stay inside the total", async () => {
  let opened = 0;
  const slowly = (words: number, totalMs: number) => {
    opened = 0;
    return streamDraft({
      key: "p",
      timeoutMs: 60,
      totalMs,
      sleep: async () => {},
      onDraft: () => {},
      open: async () => {
        opened++;
        return (async function* () {
          yield say('{"p":"')[0];
          for (let i = 0; i < words; i++) {
            await new Promise((r) => setTimeout(r, 15));
            yield say("a")[0];
          }
          yield* say('"}');
        })();
      },
    }).catch((e: Error) => e);
  };
  assert.equal(await slowly(10, 2_000), `{"p":"${"a".repeat(10)}"}`, "past timeoutMs in all, but never silent for that long");
  assert.equal(opened, 1);
  assert.match(((await slowly(100, 150)) as Error).message, /too long/);
  assert.equal(opened, 1, "no second try with no time left for it");
});

test("a piece that arrives when nothing is being written changes nothing", () => {
  assert.equal(addDraft(null, { type: "text", text: "late" }), null);
  assert.equal(addDraft("a", { type: "text", text: "b" }), "ab");
  assert.equal(addDraft("a", { type: "restart" }), "");
  assert.equal(addDraft("a", { type: "something-new" }), "a");
});
