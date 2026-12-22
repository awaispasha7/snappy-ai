import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_SPEECH_CALLS, SPEECH_MAX_CHARS, forSpeech, sentenceEnds, speechPlanner } from "../src/speechPieces.ts";

const sentences = (text: string) => {
  const cuts = [0, ...sentenceEnds(text), text.length];
  return cuts.slice(1).map((end, i) => text.slice(cuts[i], end).trim());
};

test("sentences end where a person would pause, not at abbreviations, decimals, initials or list numbers", () => {
  const same = (...parts: string[]) => assert.deepEqual(sentences(parts.join(" ")), parts);
  same("You opened well.", "Now slow down.", "Try it again.");
  same("Really?!", "Wait...", "That works!", "Go on.");
  same("Ask Dr. Smith or Mrs. Jones about it.", "Then call J. K. Rowe in the U.S. Senate office.");
  same("Use props, e.g. a cup, i.e. something real.", "Meet at 5 p.m. Friday vs. Monday.");
  same("It grew 3.5 percent to $4.99.", "See example.com for more.", "Version 2.0 is out.");
  same("Is that No. 5 on the list?", "No.", "Try again.");
  same("1. Breathe before you start.", "2. Look up.");
  same("It was 1999.", "Then it changed.");
  same('He said "Stop right there."', 'Then "Why?" she asked.', "(It worked.)", "“Good.”", "Next one.");
  same("Well... maybe start with the story.", "¿Listo?", "¡Vamos!", "Ist das klar?", "Ja, z.B. so.");
  // Chinese and Japanese: no spaces, their own marks; a quoted sentence inside another isn't cut.
  assert.deepEqual(sentences("你的开头很好。现在慢一点！再试一次？好"), ["你的开头很好。", "现在慢一点！", "再试一次？", "好"]);
  assert.deepEqual(sentences("「行くよ。」と言った。次へ"), ["「行くよ。」と言った。", "次へ"]);
  // The last mark may still grow, so it is never called an end; nor is one whose next letter isn't known.
  for (const open of ["That is 3.", "Really?", "Wait.. ", 'Good. "', "好。", "", "no marks at all"]) assert.deepEqual(sentenceEnds(open), [], open);
});

/** Streams `text` through a planner in bits of `step` letters, as a model would write it. */
function pieces(text: string, step: number) {
  const plan = speechPlanner();
  const early: string[] = [];
  for (let i = step; i < text.length + step; i += step) early.push(...plan.push(text.slice(0, i)));
  return { early, all: [...early, ...plan.end(text.trim())] };
}

test("the first sentence goes at once, a very short one waits for the next, and later pieces are larger", () => {
  const reply = "Good. That opening was clear and it told me why I should care. Now try the middle again. Slow down on the number, because it is the part people will repeat to somebody else later. Leave a full second after it. Then finish with your one ask. Say it standing up this time, and look at one person. Do not explain the ask twice, once is stronger. Ready when you are.";
  const plan = speechPlanner();
  assert.deepEqual(plan.push("Good. "), []);
  assert.deepEqual(plan.push("Good. That opening was clear and it told me why I should care."), [], "its end isn't sure yet");
  assert.deepEqual(plan.push("Good. That opening was clear and it told me why I should care. N"), ["Good. That opening was clear and it told me why I should care."]);
  const { all } = pieces(reply, 3);
  assert.equal(all.join(" "), forSpeech(reply));
  assert.ok(all.length >= 3 && all.length <= MAX_SPEECH_CALLS, `${all.length} calls`);
  assert.ok(all[1].length >= 120);
  // One short reply is one call; an empty one none; without early pieces it is always the one call it was.
  assert.deepEqual(pieces("Nice work.", 2).all, ["Nice work."]);
  assert.deepEqual(speechPlanner().end(""), []);
  const whole = speechPlanner({ sizes: [] });
  assert.deepEqual([whole.push(reply), whole.end(reply)], [[], [forSpeech(reply)]]);
});

test("the pieces together are exactly the text one call would have had, in at most four calls and within its cap", () => {
  assert.equal(MAX_SPEECH_CALLS, 4);
  // Replies built at random from the awkward parts: markdown, lists, code, quotes, long and short sentences, far past the cap.
  const parts = ["Good.", "Yes!", "**Slow down** on the number.", "\n- Breathe out first.\n", "\n1. Open with the story, then stop.\n", "\n2) Look up.\n", "```\ncode. Here. Now.\n```", "Say `this` out loud.", 'She said "Go on." Then she left.', "Is it 3.5 or 4? Ask Dr. Lee.", "\n\n# A heading\n", "That was a clear point and it landed because you left a little room after it, which most people never do.", "What if they say no?!", "> quoted line.", "word", "…", "Wait... no.", "~~old~~ | new |"];
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let early = 0;
  for (let i = 0; i < 3000; i++) {
    const reply = Array.from({ length: 1 + rand(24) }, () => parts[rand(parts.length)]).join(rand(5) ? " " : "\n").trim();
    const got = pieces(reply, 1 + rand(30));
    early += got.early.length;
    assert.ok(got.all.length <= MAX_SPEECH_CALLS, reply);
    assert.ok(got.all.join("").length <= SPEECH_MAX_CHARS, reply);
    // A last scrap with no letter in it (a lone mark) isn't worth a call.
    const lost = forSpeech(reply).replace(/\s/g, "").slice(got.all.join("").replace(/\s/g, "").length);
    assert.ok(forSpeech(reply).replace(/\s/g, "").startsWith(got.all.join("").replace(/\s/g, "")) && !/[\p{L}\p{N}]/u.test(lost), reply);
  }
  assert.ok(early > 3000, "the check is worth something: pieces did go early");
  // Text with no spaces keeps its characters too.
  const chinese = "你的开头很好，大家马上就知道你要说什么。现在把中间那一段再说一遍，数字前面停一下，让人有时间记住它。然后看着一个人，说出你的请求。不要解释两次，一次更有力。最后停下来，等他们回答，不要急着补充。准备好了就开始吧。";
  const zh = pieces(chinese, 5);
  assert.equal(zh.all.join(""), chinese);
  assert.ok(zh.early.length >= 1);
});
