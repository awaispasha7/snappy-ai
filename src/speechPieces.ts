// The spoken reply in pieces: which part of a reply can go to the voice while the rest is still being written. The first
// complete sentence goes at once, so the talking starts early; what follows goes in larger pieces, since each piece is its
// own call and every join can shift the voice's tone a little. Put together, the pieces are exactly the text one call would
// have had (forSpeech, its cap included). Pure: no network, nothing kept.

/** How much of a reply is spoken, in letters, unless you say otherwise. */
export const SPEECH_MAX_CHARS = 1000;

/** A reply as a voice should read it: no markdown marks or list bullets, one paragraph. */
export const speechText = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#>~|]/g, "")
    .replace(/^\s*(?:[-+•]|\d+[.)])\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();

/** A reply cleaned for speech (speechText), cut at a sentence end under the cap. */
export function forSpeech(text: string, maxChars = SPEECH_MAX_CHARS): string {
  const plain = speechText(text);
  if (plain.length <= maxChars) return plain;
  const cut = plain.slice(0, maxChars);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return end > maxChars / 2 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "");
}

/** How long each early piece must be (in letters, about) before it goes; what is left when the reply ends is one last piece. */
export const PIECE_SIZES: readonly number[] = [40, 120, 200];
/** So a reply makes at most this many speech calls. */
export const MAX_SPEECH_CALLS = PIECE_SIZES.length + 1;

// Titles, short forms and months whose full stop doesn't end a sentence. Missing one only splits a little early; listing a
// real word only joins two sentences, so the list leans towards joining.
const SHORT_FORMS = new Set(
  "mr mrs ms mx dr prof sr jr st vs etc eg ie approx dept est fig inc ltd co corp gen col sgt capt rev hon gov sen rep mt ave blvd jan feb mar apr jun jul aug sep sept oct nov dec sra srta ud uds dra mme mlle bzw usw bspw ca".split(" "),
);
// Short for "number", "page" and so on only in front of a figure: "No. 5", but "No. Try again."
const BEFORE_FIGURES = new Set("no nos nr vol p pp art ch sec".split(" "));

// A run of sentence marks ("?!", "...") and the quotes or brackets that close with it. Chinese and Japanese marks end a
// sentence with no space after them; the others need one, which is also why "3.5" and "example.com" never split.
const MARKS = /([.!?…؟۔।॥。！？｡]+)(["'”’»)\]」』）】]*)/gu;
const WIDE = /[。！？｡]/u;

/**
 * Where each complete sentence of `text` ends (the index just past it). Only sentences with something after them count: a
 * mark at the very end may still grow ("3." into "3.5", "?" into "?!"), so the last one is never listed.
 */
export function sentenceEnds(text: string): number[] {
  const ends: number[] = [];
  let from = 0;
  for (const m of text.matchAll(MARKS)) {
    const at = m.index;
    const end = at + m[0].length;
    const after = text.slice(end);
    if (!after.trim()) break;
    if (!/^\s/.test(after)) {
      // No space: an end only for the wide marks, and not when a closing quote says the sentence goes on around it.
      if (!WIDE.test(m[1]) || m[2]) continue;
    } else {
      // The next real character, past an opening quote. Not here yet: decided when it is. A small letter: the sentence goes on.
      const next = after.replace(/^[\s"'“‘«(\[¿¡「『（【]+/u, "")[0];
      if (!next) break;
      if (/\p{Ll}/u.test(next)) continue;
      if (m[1] === "." && !endsSentence(text.slice(from, at), next)) continue;
    }
    ends.push(end);
    from = end;
  }
  return ends;
}

/** Whether a single full stop after `sentence` (its text so far) really ends it. */
function endsSentence(sentence: string, next: string): boolean {
  if (/^\s*\(?\d{1,2}$/.test(sentence)) return false; // "1." alone: a list's number
  const word = sentence.match(/[\p{L}\p{N}.]+$/u)?.[0].toLowerCase() ?? "";
  if (/^\p{L}(\.\p{L})*$/u.test(word)) return false; // initials and dotted short forms: "J.", "U.S.", "e.g.", "p.m."
  if (BEFORE_FIGURES.has(word)) return !/\p{N}/u.test(next);
  return !SHORT_FORMS.has(word);
}

/** How long a piece sounds, in letters: a Chinese, Japanese or Korean character is about three. */
const size = (text: string) => text.length + 2 * (text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g)?.length ?? 0);

/** The part of a reply still being written whose spoken form can't change any more: nothing from an open code block on. */
function settled(raw: string): string {
  const text = raw.replace(/```[\s\S]*?```/g, " ");
  const open = text.indexOf("```");
  return speechText(open >= 0 ? text.slice(0, open) : text.replace(/`{1,2}$/, ""));
}

/** How far a piece may reach now and still be inside what forSpeech keeps, however long the reply gets. */
function safeEnd(text: string, maxChars: number): number {
  const cut = text.slice(0, maxChars);
  const last = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return last > maxChars / 2 ? last + 1 : Math.floor(maxChars / 2) + 1;
}

/**
 * Follows one reply. `push(whole reply so far)` gives the pieces that became ready, `end(whole reply)` the last one. With
 * an empty `sizes` nothing goes early and the reply is one piece.
 */
export function speechPlanner(o: { sizes?: readonly number[]; maxChars?: number } = {}) {
  const sizes = o.sizes ?? PIECE_SIZES;
  const maxChars = o.maxChars ?? SPEECH_MAX_CHARS;
  let sent = ""; // everything given out so far, as one text
  let count = 0;
  return {
    push(raw: string): string[] {
      const out: string[] = [];
      if (count >= sizes.length) return out;
      const text = settled(raw);
      if (!text.startsWith(sent)) return out;
      const limit = safeEnd(text, maxChars);
      const ends = sentenceEnds(text);
      while (count < sizes.length) {
        const end = ends.find((e) => e <= limit && size(text.slice(sent.length, e).trim()) >= sizes[count]);
        if (end === undefined || end <= sent.length) break;
        out.push(text.slice(sent.length, end).trim());
        sent = text.slice(0, end);
        count++;
      }
      return out;
    },
    end(raw: string): string[] {
      const text = forSpeech(raw, maxChars);
      // What was given out always starts the final text; if it ever didn't, silence is better than saying things twice.
      if (!text.startsWith(sent)) return [];
      const rest = text.slice(sent.length).trim();
      sent = text;
      return /[\p{L}\p{N}]/u.test(rest) || (rest && !count) ? [rest] : [];
    },
  };
}
