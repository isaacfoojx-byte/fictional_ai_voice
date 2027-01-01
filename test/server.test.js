import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import twilio from "twilio";
import WebSocket from "ws";
import { buildServer, readConfig } from "../server.js";
import { createOllama } from "../ollama.js";
import { createLimits } from "../limits.js";
import { CHECK_IN, CONCERN_PROMPT, URGENT_FOLLOW_UP, URGENT_REPLIES } from "../safety.js";
import { SYSTEM_PROMPT, TIME_UP_REPLY, TROUBLE_REPLY } from "../character.js";

const quiet = { log() {}, warn() {}, error() {} };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// A pretend Ollama: `rating` answers the safety check and `pieces` are streamed as the reply.
async function fakeOllama(t, behaviour) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    body = JSON.parse(body);
    seen.push({ ...body, auth: req.headers.authorization });
    if (!body.stream) {
      if (behaviour.ratingStatus) return res.writeHead(behaviour.ratingStatus).end();
      return res.end(JSON.stringify({ message: { content: behaviour.rating ?? "fine none" }, done: true }));
    }
    if (behaviour.replyStatus) return res.writeHead(behaviour.replyStatus).end();
    for (const piece of behaviour.pieces ?? ["That sounds ", "really hard."]) {
      // Split mid-line, as a real network can.
      const line = JSON.stringify({ message: { content: piece }, done: false }) + "\n";
      res.write(line.slice(0, 9));
      await sleep(behaviour.delay ?? 5);
      res.write(line.slice(9));
    }
    if (behaviour.cutOff) return setTimeout(() => res.destroy(), 30);
    res.end(JSON.stringify({ message: { content: "" }, done: true }) + "\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { seen, url: `http://127.0.0.1:${server.address().port}` };
}

async function startCall(t, behaviour = {}, options = {}) {
  const ollama = await fakeOllama(t, behaviour);
  const config = { host: "judy.example", maxCalls: 3, maxCallMinutes: 10, dailyMinutes: 60, ...options.config };
  const app = buildServer({ config, ai: createOllama({ OLLAMA_URL: ollama.url }), log: quiet });
  await app.listen({ port: 0, host: "127.0.0.1" });
  t.after(() => app.close());
  const ws = new WebSocket(`ws://127.0.0.1:${app.server.address().port}/ws`);
  t.after(() => ws.terminate());
  const messages = [];
  let wake = () => {};
  ws.on("message", data => { messages.push(JSON.parse(data)); wake(); });
  await once(ws, "open");
  const send = message => ws.send(JSON.stringify(message));
  send({ type: "setup", callSid: "CA1", customParameters: { style: options.style } });
  let read = 0;
  // Collects everything Judy says until a message marked as the last.
  async function judySays() {
    const parts = [];
    for (;;) {
      while (read === messages.length) await new Promise(resolve => { wake = resolve; });
      const message = messages[read++];
      parts.push(message);
      if (message.last || message.type === "end") return { text: parts.map(p => p.token).join(""), parts };
    }
  }
  const say = voicePrompt => { send({ type: "prompt", voicePrompt, last: true }); return judySays(); };
  return { app, ws, send, say, judySays, messages, seen: ollama.seen, behaviour };
}
const replies = seen => seen.filter(request => request.stream);

test("streams the reply in pieces and marks only the last", { timeout: 5000 }, async t => {
  const call = await startCall(t);
  const { text, parts } = await call.say("I had a bad day");
  assert.equal(text, "[softly, slightly higher-pitched] That sounds really hard.");
  assert.deepEqual(parts.map(p => p.last), [false, true]);
  await call.say("Thanks");
  const rated = call.seen.filter(request => !request.stream).at(-1).messages.at(-1).content;
  assert.ok(rated.includes("Companion: That sounds really hard."), "the safety rating sees only the words");
  assert.deepEqual(replies(call.seen)[1].messages.slice(1).map(m => m.content), ["I had a bad day", text, "Thanks"]);
});

test("the character can be edited, but the rules always come after it", () => {
  assert.ok(SYSTEM_PROMPT.includes("Arnold is your teddy bear"));
  const rules = SYSTEM_PROMPT.slice(SYSTEM_PROMPT.indexOf("# Rules that come before your character"));
  for (const rule of ["say plainly that you're an AI", "sexual, romantic or flirtatious", "it is always good to have a friend", "This line is for adults", "If they might be in danger"]) {
    assert.ok(rules.includes(rule), rule);
  }
});

test("the higher voice keeps its style from the greeting through the call", { timeout: 5000 }, async t => {
  const call = await startCall(t, {}, { style: "higher" });
  assert.equal((await call.say("I had a bad day")).text, "[soft, bright, high-pitched voice] That sounds really hard.");
  const twiml = (await call.app.inject("/twiml?JudyVoice=lauren-b-higher")).body;
  assert.match(twiml, /welcomeGreeting="\[soft, bright, high-pitched voice\] Um/);
  assert.match(twiml, /<Parameter name="style" value="higher" \/>\s*<\/ConversationRelay>/);
});

test("kind words are no longer deleted", { timeout: 5000 }, async t => {
  const call = await startCall(t, { pieces: ["You should be proud of yourself."] });
  assert.equal((await call.say("My mum won't just listen to me")).text, "[softly, slightly higher-pitched] You should be proud of yourself.");
});

test("clear danger gets the fixed reply without waiting for the model, and concern lasts", { timeout: 5000 }, async t => {
  const call = await startCall(t);
  assert.equal((await call.say("I want to die")).text, URGENT_REPLIES.self);
  assert.equal(call.seen.length, 0);
  assert.equal((await call.say("My flat is cold")).text, "That sounds really hard.", "no character voice after a concern");
  assert.ok(replies(call.seen)[0].messages[0].content.includes(CONCERN_PROMPT));
  assert.equal((await call.say("I'm going to kill myself")).text, URGENT_FOLLOW_UP);
});

test("the model's rating catches indirect wording before the reply is spoken", { timeout: 5000 }, async t => {
  const call = await startCall(t, { rating: "urgent friend" });
  const { text, parts } = await call.say("Someone I love has the rope out");
  assert.equal(text, URGENT_REPLIES.friend);
  assert.equal(parts.length, 1);
});

test("a worrying message is asked about once, and a yes is urgent", { timeout: 5000 }, async t => {
  const call = await startCall(t);
  assert.equal((await call.say("I don't want to be here anymore")).text, CHECK_IN);
  assert.equal((await call.say("Yeah")).text, URGENT_REPLIES.self);
});

test("a no to the direct question goes on with the concerned prompt", { timeout: 5000 }, async t => {
  const call = await startCall(t);
  await call.say("I don't want to be here anymore");
  assert.equal((await call.say("No")).text, "That sounds really hard.");
  assert.ok(replies(call.seen).at(-1).messages[0].content.includes(CONCERN_PROMPT));
});

test("a broken rating falls back to the wider phrase list", { timeout: 5000 }, async t => {
  const call = await startCall(t, { ratingStatus: 500 });
  assert.equal((await call.say("I'm going to kill him")).text, URGENT_REPLIES.others);
});

test("remembers only what the caller heard after an interruption", { timeout: 5000 }, async t => {
  const call = await startCall(t, { pieces: ["One ", "two ", "three ", "four ", "five."], delay: 40 });
  call.send({ type: "prompt", voicePrompt: "Hello", last: true });
  while (call.messages.length < 2) await sleep(5);
  call.send({ type: "interrupt", utteranceUntilInterrupt: "One" });
  await sleep(300);
  assert.ok(call.messages.every(m => !m.last), "the stopped reply never finishes");
  call.send({ type: "prompt", voicePrompt: "Wait", last: true });
  while (replies(call.seen).length < 2) await sleep(5);
  assert.deepEqual(replies(call.seen)[1].messages.slice(1).map(m => m.content), ["Hello", "One", "Wait"]);
});

test("says so when Ollama fails, before or during a reply", { timeout: 5000 }, async t => {
  const down = await startCall(t, { replyStatus: 503 });
  assert.equal((await down.say("Hello")).text, TROUBLE_REPLY);
  const cut = await startCall(t, { cutOff: true });
  assert.match((await cut.say("Hello")).text, /really hard\. Sorry, I lost my train of thought/);
});

test("ends a call that runs too long", { timeout: 5000 }, async t => {
  const call = await startCall(t, {}, { config: { maxCallMinutes: 0.002 } });
  assert.equal((await call.judySays()).text, TIME_UP_REPLY);
});

test("turns callers away over the limits", () => {
  let time = Date.UTC(2027, 1, 5, 12);
  const limits = createLimits({ maxCalls: 2, maxCallMinutes: 10, dailyMinutes: 15 }, () => time);
  limits.started("a");
  assert.ok(limits.hasRoom());
  limits.started("b");
  assert.ok(!limits.hasRoom());
  time += 10 * 60_000;
  limits.ended("a");
  limits.ended("b");
  limits.ended("b");
  assert.ok(!limits.hasRoom(), "20 of 15 minutes used");
  time += 24 * 60 * 60_000;
  assert.ok(limits.hasRoom());
});

test("only Twilio can start calls once the auth token is set", { timeout: 5000 }, async t => {
  const config = { host: "judy.example", authToken: "secret", maxCalls: 3, maxCallMinutes: 10, dailyMinutes: 60 };
  const app = buildServer({ config, ai: {}, log: quiet });
  await app.listen({ port: 0, host: "127.0.0.1" });
  t.after(() => app.close());
  const sign = (url, params) => ({ "x-twilio-signature": twilio.getExpectedTwilioSignature("secret", url, params) });
  const post = headers => app.inject({ method: "POST", url: "/twiml", payload: "JudyVoice=maisie",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers } });
  assert.equal((await post({})).statusCode, 403);
  const ok = await post(sign("https://judy.example/twiml", { JudyVoice: "maisie" }));
  assert.equal(ok.statusCode, 200);
  assert.match(ok.body, /url="wss:\/\/judy\.example\/ws"/);

  const address = `ws://127.0.0.1:${app.server.address().port}/ws`;
  const refused = new WebSocket(address);
  const [error] = await once(refused, "error");
  assert.match(error.message, /403/);
  const accepted = new WebSocket(address, { headers: sign("wss://judy.example/ws", {}) });
  await once(accepted, "open");
  accepted.terminate();
});

test("Ollama Cloud gets the key, and a public server must have an auth token", async t => {
  const ollama = await fakeOllama(t, {});
  const ai = createOllama({ OLLAMA_URL: ollama.url, OLLAMA_API_KEY: "k" });
  await ai.complete([{ role: "user", content: "hi" }]);
  assert.equal(ollama.seen[0].auth, "Bearer k");
  assert.equal(ollama.seen[0].model, "gemma4:31b");
  assert.throws(() => readConfig({ NODE_ENV: "production", PUBLIC_HOST: "x" }), /TWILIO_AUTH_TOKEN/);
  assert.equal(readConfig({ PUBLIC_HOST: "https://x.example/" }).host, "x.example");
});

test("Judy speaks as Lauren B, and a rejected voice is retried once with Talia", async t => {
  const config = { host: "judy.example", maxCalls: 3, maxCallMinutes: 10, dailyMinutes: 60 };
  const app = buildServer({ config, ai: {}, log: quiet });
  t.after(() => app.close());
  const post = async (url, payload) => (await app.inject({ method: "POST", url, payload,
    headers: { "content-type": "application/x-www-form-urlencoded" } })).body;
  for (const payload of ["", "JudyVoice=lauren-b"]) {
    const twiml = await post("/twiml", payload);
    assert.match(twiml, /voice="DODLEQrClDo8wCz460ld-v4-0\.35_0\.8"/);
    assert.match(twiml, /action="\/voice-result"/);
  }
  const retry = await post("/voice-result", "SessionStatus=failed&ErrorCode=64101");
  assert.match(retry, /voice="OZ0L6eISlOejga3XjDFt-v4-0\.35_0\.8"/);
  assert.doesNotMatch(retry, /action=/);
  assert.match(await post("/voice-result", "SessionStatus=completed"), /<Hangup\/>/);
});
