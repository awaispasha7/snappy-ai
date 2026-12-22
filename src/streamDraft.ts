// A model that answers one JSON object with a long text inside, shown as it is written: this reads that text out of the part
// that has arrived. What it shows is only a draft: the finished answer still has to be parsed and checked whole. If the text
// must be checked before anyone may see it, don't stream it.

/** A piece of the draft; `restart` empties it (a second try begins again from nothing). */
export type DraftEvent = { type: "text"; text: string } | { type: "restart" };

/** The draft on screen after one more piece; null (nothing being written) stays null, whatever arrives late. */
export function addDraft(draft: string | null, event: { type: string; text?: unknown }): string | null {
  if (draft === null) return null;
  if (event.type === "restart") return "";
  return event.type === "text" && typeof event.text === "string" ? draft + event.text : draft;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };
const isHighSurrogate = (c: string) => c >= "\ud800" && c <= "\udbff";

/**
 * Feed it the JSON as it arrives, cut anywhere; each call gives the new characters of the top-level text `key`. Only that
 * key's own value counts: the same words inside another text, or a key of that name deeper down, don't.
 */
export function jsonTextReader(key: string): (chunk: string) => string {
  let depth = 0;
  let expectKey = false; // the next string at the top level is a key, not a value
  let current = ""; // the last key read
  let inString = false;
  let escape = ""; // an escape still being read: "\", "\u", "\u00e"…
  let held = ""; // half of an emoji, kept until its other half comes
  let finished = false;

  return (chunk) => {
    let out = "";
    const add = (c: string) => {
      if (expectKey) current += c;
      else if (depth === 1 && current === key) out += c;
    };
    for (const c of finished ? "" : chunk.split("")) {
      if (inString) {
        if (escape) {
          escape += c;
          if (escape[1] !== "u") add(ESCAPES[c] ?? c);
          else if (escape.length < 6) continue;
          else add(String.fromCharCode(parseInt(escape.slice(2), 16) || 0xfffd));
          escape = "";
        } else if (c === "\\") escape = c;
        else if (c === '"') {
          inString = false;
          if (!expectKey && depth === 1 && current === key) {
            finished = true;
            break;
          }
        } else add(c);
      } else if (c === '"') {
        inString = true;
        if (expectKey) current = "";
      } else if (c === "{" || c === "[") {
        depth++;
        expectKey = depth === 1 && c === "{";
      } else if (c === "}" || c === "]") {
        depth--;
        expectKey = false;
      } else if (c === ":") expectKey = false;
      else if (c === ",") expectKey = depth === 1;
    }
    out = held + out;
    held = "";
    if (!finished && out && isHighSurrogate(out[out.length - 1])) {
      held = out[out.length - 1];
      out = out.slice(0, -1);
    }
    return out;
  };
}

/** One piece of a chat completion's stream, as far as it is read here. */
export type ChatChunk = { choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[] };

/**
 * How long to wait before the one retry, or null when trying again can't help: much like the retry rules most
 * AI client libraries have, which a stream needs spelled out because a library may stop watching once the first byte is in. No status is a connection that
 * failed, ran out of time or broke off.
 */
export function retryWait(err: unknown): number | null {
  const { status, headers } = (err ?? {}) as { status?: number; headers?: Headers | Record<string, string | null | undefined> | null };
  const header = (name: string) => (headers instanceof Headers ? headers.get(name) : headers?.[name]);
  if (status !== undefined && status !== 408 && status !== 409 && status !== 429 && status < 500) return null;
  const asked = Number(header("retry-after-ms")) || Number(header("retry-after")) * 1000;
  return asked > 0 && asked < 60_000 ? asked : 500;
}

/**
 * The streamed call: the whole raw answer, with the draft handed over on the way. Two tries at most. `timeoutMs` is the
 * longest silence allowed, before the first word or between two: a long text still being written is never cut for being
 * long. `totalMs` holds both tries together inside whatever the caller can wait. `open` starts one try.
 */
export async function streamDraft(opts: {
  key: string;
  timeoutMs: number;
  totalMs: number;
  open: (signal: AbortSignal) => Promise<AsyncIterable<ChatChunk>>;
  onDraft: (event: DraftEvent) => void;
  sleep?: (ms: number) => Promise<unknown>;
}): Promise<string> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const end = Date.now() + opts.totalMs;
  for (let attempt = 1; ; attempt++) {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let giveUp!: () => void;
    const late = new Promise<never>((_, reject) => {
      giveUp = () => {
        reject(new Error("The AI service took too long."));
        stop.abort();
      };
    });
    const heard = () => {
      clearTimeout(timer);
      timer = setTimeout(giveUp, Math.max(0, Math.min(opts.timeoutMs, end - Date.now())));
    };
    heard();
    let shown = false;
    try {
      const read = (async () => {
        const draftOf = jsonTextReader(opts.key);
        let raw = "";
        let complete = false;
        for await (const chunk of await opts.open(stop.signal)) {
          if (stop.signal.aborted) break;
          heard();
          const choice = chunk.choices?.[0];
          const piece = choice?.delta?.content ?? "";
          raw += piece;
          const text = draftOf(piece);
          if (text) {
            shown = true;
            opts.onDraft({ type: "text", text });
          }
          if (choice?.finish_reason === "error") throw new Error("The AI service stopped part way.");
          if (choice?.finish_reason) complete = true;
        }
        // The stream just ends when the connection is cut, so the model has to have said it was done.
        if (!complete) throw new Error("The AI service's answer was cut off.");
        return raw;
      })();
      return await Promise.race([read, late]);
    } catch (err) {
      const wait = attempt < 2 ? retryWait(err) : null;
      if (wait === null || Date.now() + wait >= end) throw err;
      console.error("[draft] streamed answer failed, trying once more", err instanceof Error ? err.message : err);
      if (shown) opts.onDraft({ type: "restart" });
      await sleep(wait);
    } finally {
      clearTimeout(timer);
      stop.abort(); // a try that lost to the clock must not go on writing (or costing)
    }
  }
}
