# Snappy AI

Eight small TypeScript helpers that cut the wait in AI chat and voice features. None of them makes a model faster. They
stop people waiting for work that could be shown early, run together, or finish in the background.

No dependencies. Copy the file you need. The tests run on Node 22.18 or newer with `npm test`.

## What each one does

| File | The wait it removes |
|---|---|
| `src/eventStream.ts` | A slow request shows its work as it goes, one JSON object a line, and still ends with its usual answer or error. `asksForEvents` tells you whether the page asked for it, so older pages can still get plain JSON. |
| `src/streamDraft.ts` | A model that answers in JSON can still be read live: the long text inside is picked out of the half-arrived JSON. One retry, and a limit on silence instead of on length. |
| `src/speechPieces.ts` | Finds the first complete sentence of a reply still being written, so the voice can start on it. Knows abbreviations, decimals, list numbers, and Chinese and Japanese marks. |
| `src/speechLine.ts` | Makes two pieces of speech at a time and sends them in the right order. |
| `src/audioQueue.ts` | Browser: plays those pieces one after another on a single `<audio>` element, which is meant to need only one tap on an iPhone. |
| `src/toolCalls.ts` | Tool calls that don't depend on each other run together. Ones that change something still run one by one. |
| `src/inOrder.ts` | Runs independent jobs a few at a time and keeps their order. |
| `src/oneAtATime.ts` | Lets a chat reply end as soon as it is written, with the follow-up work done after it, without two follow-ups writing over each other. |

## Speaking a reply while it is written

`askModel`, `textToSpeech` and `plainAnswer` stand for your own code.

```ts
import { asksForEvents, eventResponse } from "./src/eventStream.ts";
import { speechLine } from "./src/speechLine.ts";
import { speechPlanner } from "./src/speechPieces.ts";

export async function POST(req: Request) {
  if (!asksForEvents(req)) return plainAnswer(req); // your usual one-piece answer
  return eventResponse(
    async (send) => {
      const planner = speechPlanner();
      const line = speechLine({
        speak: textToSpeech, // (text, signal) => audio bytes, or null when it fails
        send: (audio) => send({ type: "audio", audio: Buffer.from(audio).toString("base64") }),
        signal: req.signal,
      });
      let reply = "";
      try {
        for await (const text of askModel(req)) {
          reply += text;
          send({ type: "text", text });
          planner.push(reply).forEach(line.add);
        }
        planner.end(reply).forEach(line.add);
        await line.done();
      } catch (err) {
        line.stop(); // or audio still being made would be sent after the answer has ended
        throw err;
      }
      return { reply };
    },
    () => ({ status: 502, body: { error: "The reply could not be finished." } }),
  );
}
```

In the browser, send `Accept: application/x-ndjson`, read the answer with `readReply`, and hand each audio piece to
`createAudioQueue`.

The 502 answer is for an error after the first piece. An error before it is thrown to your route, which answers it as
usual. By default only about the first 1,000 letters of a reply are spoken; pass `maxChars` to `speechPlanner` to change
that.

## Ideas that need no helper

- Load a speech detector when the server starts, not when the caller joins.
- Skip a health check on a provider when there is no other provider to switch to. The real call finds out just as well.
- Keep the fixed part of a prompt in its own block, first, so the provider can cache it.

## What to know before using it

- **There are no measured results here.** How much time each helper saves depends on your model, voice service and
  network. Time it yourself.
- `oneAtATime` keeps its state in one server process. With several servers or serverless functions, use a queue or a
  database lock.
- These files check no sign-in, limit or payment. Do that before any work starts.
- Text that must be checked before anyone sees it should not be streamed.

## Licence

MIT. See [LICENSE](LICENSE).
