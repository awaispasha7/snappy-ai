import assert from "node:assert/strict";
import { test } from "node:test";
import { EVENT_STREAM_TYPE, asksForEvents, eventResponse, readReply, type SendEvent, type StreamEvent } from "../src/eventStream.ts";

const failure = (err: unknown) => ({ status: 502, body: { error: (err as Error).message, code: "run_failed" } });
const read = async (res: Response) => {
  const events: StreamEvent[] = [];
  return { reply: await readReply(res, (e) => events.push(e)), events };
};
/** A response whose bytes arrive exactly as cut here. */
const inPieces = (pieces: Uint8Array[], breaks?: Error) =>
  new Response(
    new ReadableStream({
      start(c) {
        for (const p of pieces) c.enqueue(p);
        if (breaks) c.error(breaks);
        else c.close();
      },
    }),
    { headers: { "Content-Type": `${EVENT_STREAM_TYPE}; charset=utf-8` } },
  );

test("the pieces come in order and the last line is the usual answer", async () => {
  const res = await eventResponse(async (send) => {
    send({ type: "a", n: 1 });
    await new Promise((r) => setTimeout(r, 5));
    send({ type: "b", text: "line\nbreak é 😀" });
    return { ok: true };
  }, failure);
  assert.match(res.headers.get("content-type")!, /^application\/x-ndjson/);
  assert.match(res.headers.get("cache-control")!, /no-transform/);
  assert.deepEqual(await read(res), { events: [{ type: "a", n: 1 }, { type: "b", text: "line\nbreak é 😀" }], reply: { status: 200, data: { ok: true } } });
});

test("the first piece reaches the page before the work is finished", async () => {
  let finish!: () => void;
  const res = await eventResponse(async (send) => {
    send({ type: "first" });
    await new Promise<void>((r) => (finish = r));
    return {};
  }, failure);
  const first = await res.body!.getReader().read();
  assert.equal(new TextDecoder().decode(first.value), '{"type":"first"}\n');
  finish();
});

test("before the first piece an error is thrown to the route and an answer is plain JSON", async () => {
  await assert.rejects(eventResponse(async () => Promise.reject(new Error("limit")), failure), /limit/);
  const res = await eventResponse(async () => ({ ok: 1 }), failure);
  assert.match(res.headers.get("content-type")!, /^application\/json/);
  assert.deepEqual(await read(res), { events: [], reply: { status: 200, data: { ok: 1 } } });
});

test("an error after a piece carries the status and body the route would have sent", async () => {
  const res = await eventResponse(async (send) => {
    send({ type: "a" });
    throw new Error("It broke");
  }, failure);
  assert.equal(res.status, 200);
  assert.deepEqual((await read(res)).reply, { status: 502, data: { error: "It broke", code: "run_failed" } });
});

test("a reader who leaves doesn't stop the work", async () => {
  let ended = false;
  let send!: SendEvent;
  let finish!: () => void;
  const res = await eventResponse(async (s) => {
    send = s;
    s({ type: "a" });
    await new Promise<void>((r) => (finish = r));
    s({ type: "b" });
    ended = true;
    return {};
  }, failure);
  await res.body!.cancel();
  send({ type: "late" });
  finish();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(ended, true);
});

test("lines cut anywhere, even inside a letter, read the same", async () => {
  const bytes = new TextEncoder().encode('{"type":"a","text":"é😀"}\n{"type":"done","body":{"x":"ü"}}\n');
  const { reply, events } = await read(inPieces([...bytes].map((b) => new Uint8Array([b]))));
  assert.deepEqual(events, [{ type: "a", text: "é😀" }]);
  assert.deepEqual(reply, { status: 200, data: { x: "ü" } });
});

test("a stream that stops early or breaks is a lost connection, never a result", async () => {
  const some = new TextEncoder().encode('{"type":"a"}\n{"type":"do');
  await assert.rejects(readReply(inPieces([some]), () => {}), TypeError);
  await assert.rejects(readReply(inPieces([some], new Error("reset")), () => {}), TypeError);
  // The page's own time limit keeps its name, so it can say how long it waited.
  await assert.rejects(readReply(inPieces([], new DOMException("late", "TimeoutError")), () => {}), { name: "TimeoutError" });
});

test("a server that does not stream answers JSON, and a page that did not ask is not sent pieces", async () => {
  assert.deepEqual((await read(Response.json({ error: "No" }, { status: 403 }))).reply, { status: 403, data: { error: "No" } });
  assert.deepEqual((await read(new Response("<html>", { status: 502 }))).reply, { status: 502, data: {} });
  const asks = (accept?: string) => asksForEvents(new Request("https://x.test", { headers: accept ? { accept } : {} }));
  assert.equal(asks(), false);
  assert.equal(asks("*/*"), false);
  assert.equal(asks(`${EVENT_STREAM_TYPE}, application/json`), true);
});
