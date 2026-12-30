import test from "node:test";
import assert from "node:assert/strict";
import { createAi } from "../ai.js";
import { privacyReply, welcomeGreeting } from "../character.js";

const env = { GEMINI_API_KEY: "g", OLLAMA_API_KEY: "o" };
const messages = [
  { role: "system", content: "Be Judy" },
  { role: "user", content: "Hi" }, { role: "assistant", content: "Hello" },
  { role: "user", content: "Wait" }, { role: "user", content: "I'm sad" },
];
const event = (text, extra = {}) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, ...extra }] })}\r\n\r\n`;

// Answers with `body`, cut into small chunks as a network can.
function gemini(body, status = 200, seen = []) {
  const bytes = new TextEncoder().encode(body);
  return createAi(env, async (url, options) => {
    seen.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    return new Response(new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
        controller.close();
      },
    }), { status });
  });
}
async function collect(stream) {
  const pieces = [];
  for await (const piece of stream) pieces.push(piece);
  return pieces;
}

test("streams a Gemini reply, leaving out its thinking", async () => {
  const seen = [];
  const thought = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "hmm", thought: true }] } }] })}\r\n\r\n`;
  const ai = gemini(thought + event("That’s ") + event("hard.", { finishReason: "STOP" }), 200, seen);
  assert.deepEqual(await collect(ai.stream(messages)), ["That’s ", "hard."]);
  assert.equal(seen[0].url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse");
  assert.equal(seen[0].headers["x-goog-api-key"], "g");
  assert.deepEqual(seen[0].body.systemInstruction, { parts: [{ text: "Be Judy" }] });
  assert.deepEqual(seen[0].body.contents, [
    { role: "user", parts: [{ text: "Hi" }] },
    { role: "model", parts: [{ text: "Hello" }] },
    { role: "user", parts: [{ text: "Wait" }, { text: "I'm sad" }] },
  ]);
});

test("reads a Gemini safety rating", async () => {
  const body = JSON.stringify({ candidates: [{ content: { parts: [{ text: "urgent self" }] }, finishReason: "STOP" }] });
  assert.equal(await gemini(body).complete(messages), "urgent self");
});

test("reports blocked, unfinished and refused Gemini replies", async () => {
  await assert.rejects(collect(gemini(event("Hm", { finishReason: "SAFETY" })).stream(messages)), /SAFETY/);
  await assert.rejects(collect(gemini(event("Hm")).stream(messages)), /before finishing/);
  await assert.rejects(gemini(JSON.stringify({ promptFeedback: { blockReason: "OTHER" } })).complete(messages), /blocked/);
  await assert.rejects(gemini("{}", 429).complete(messages), /429 \(usage limit reached\)/);
});

test("warns callers on the free tier only", () => {
  const free = createAi(env);
  const paid = createAi({ ...env, GEMINI_TIER: "paid" });
  const ollama = createAi({ OLLAMA_API_KEY: "o" });
  assert.match(welcomeGreeting(free), /test line/);
  assert.match(privacyReply(free), /Google may keep/);
  for (const ai of [paid, ollama]) {
    assert.doesNotMatch(welcomeGreeting(ai), /test line/);
    assert.match(privacyReply(ai), new RegExp(ai.name));
  }
});
