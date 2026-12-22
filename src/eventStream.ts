// A slow route shows its work as it goes: one JSON object a line, ending with exactly the answer it would have given in one
// piece.
//   { type: <your own>, ... }            any number, as the work goes
//   { type: "done", body }               the usual answer; the only thing that counts as the result
//   { type: "error", status, body }      the usual error, when it comes after the first piece
// A page asks for it with the Accept header; without it, answer with plain JSON as before.
// The first piece opens the response: a refusal before it is still an ordinary error with its own status.

export const EVENT_STREAM_TYPE = "application/x-ndjson";

export type StreamEvent = { type: string } & Record<string, unknown>;
export type SendEvent = (event: StreamEvent) => void;

export const asksForEvents = (req: Request) => (req.headers.get("accept") ?? "").includes(EVENT_STREAM_TYPE);

/**
 * Runs `work` and answers with its pieces. `failure` turns an error into the status and body the route would have sent.
 * A reader who leaves changes nothing: the work goes on to its end.
 */
export function eventResponse(work: (send: SendEvent) => Promise<unknown>, failure: (err: unknown) => { status: number; body: unknown }): Promise<Response> {
  return new Promise((resolve, reject) => {
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let gone = false;
    const send: SendEvent = (event) => {
      if (!controller) {
        const stream = new ReadableStream<Uint8Array>({
          start: (c) => {
            controller = c;
          },
          cancel: () => {
            gone = true;
          },
        });
        // no-transform and X-Accel-Buffering: nothing on the way may hold the pieces back to compress or collect them.
        resolve(new Response(stream, { headers: { "Content-Type": `${EVENT_STREAM_TYPE}; charset=utf-8`, "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" } }));
      }
      if (!gone) controller!.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
    };
    const end = (last: StreamEvent) => {
      send(last);
      if (!gone) controller!.close();
    };
    work(send).then(
      (body) => (controller ? end({ type: "done", body }) : resolve(Response.json(body))),
      (err) => (controller ? end({ type: "error", ...failure(err) }) : reject(err)),
    ).catch(reject);
  });
}

/**
 * The browser's side: hands each piece to `onEvent` and gives back the usual status and body. A plain JSON answer (an
 * error before the first piece, or a server that doesn't stream) reads the same. A stream that stops without its last line is
 * a lost connection, thrown as the TypeError fetch itself throws, so a page treats both the same way.
 */
export async function readReply(res: Response, onEvent: (event: StreamEvent) => void): Promise<{ status: number; data: Record<string, unknown> }> {
  if (!res.body || !(res.headers.get("content-type") ?? "").includes(EVENT_STREAM_TYPE)) {
    return { status: res.status, data: ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read().catch((err: unknown) => {
      // Our own time limit keeps its name; anything else is the connection.
      if (err instanceof DOMException) throw err;
      throw new TypeError("The connection was lost.");
    });
    if (done) throw new TypeError("The connection closed before the answer was finished.");
    const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line) continue;
      const event = JSON.parse(line) as StreamEvent;
      if (event.type === "done") return { status: 200, data: event.body as Record<string, unknown> };
      if (event.type === "error") return { status: Number(event.status) || 500, data: (event.body ?? {}) as Record<string, unknown> };
      onEvent(event);
    }
  }
}
