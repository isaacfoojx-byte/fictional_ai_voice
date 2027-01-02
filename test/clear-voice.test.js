import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { buildServer } from "../server.js";
import { isEcho } from "../clear-voice.js";
import { CHECK_IN, URGENT_REPLIES } from "../safety.js";
import { withoutDirections } from "../delivery.js";

const quiet = { log() {}, warn() {}, error() {} };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await sleep(5);
  }
  assert.fail("timed out waiting for " + check);
}

// A whole call: a pretend ElevenLabs, a pretend Twilio, and a page that plays each clip for `clipMs`.
async function startCall(t, { key = "xi-secret", status = () => 200, reply = ["I'm listening to you. ", "What happened after that, if you want to say?"], clipMs = 20, plays = true } = {}) {
  const made = [];
  const eleven = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    made.push({ url: req.url, key: req.headers["xi-api-key"], ...JSON.parse(body) });
    const code = status(made.length);
    if (code !== 200) return res.writeHead(code).end(JSON.stringify({ detail: { status: "quota_exceeded" } }));
    res.end("sound");
  });
  eleven.listen(0, "127.0.0.1");
  await once(eleven, "listening");
  t.after(() => { eleven.closeAllConnections(); eleven.close(); });

  const asked = [];
  const ai = {
    name: "Test AI", model: "test", freeTier: true,
    complete: async () => "fine none",
    async *stream(messages) { asked.push(messages.slice(1).map(({ role, content }) => `${role}: ${withoutDirections(content)}`)); yield* reply; },
  };
  const app = buildServer({
    config: { host: "judy.example", maxCalls: 3, maxCallMinutes: 10, dailyMinutes: 60, elevenLabsKey: key },
    ai, log: quiet, elevenLabsUrl: `http://127.0.0.1:${eleven.address().port}`,
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  t.after(() => app.close());
  const at = `ws://127.0.0.1:${app.server.address().port}`;

  const id = randomUUID();
  const page = new WebSocket(`${at}/listen`, { origin: "http://127.0.0.1:8081" });
  t.after(() => page.terminate());
  const toPage = [];
  const settings = { clipMs, plays };
  let waiting = [];
  page.on("message", async (data, binary) => {
    if (binary) return;
    const message = JSON.parse(data);
    toPage.push(message);
    if (message.type === "stop") waiting = [];
    if (message.type !== "clip" || !settings.plays) return;
    waiting.push(message.n);
    while (waiting[0] !== message.n && waiting.includes(message.n)) await sleep(2);
    if (!waiting.includes(message.n)) return;
    const ms = settings.clipMs;
    page.send(JSON.stringify({ type: "started", n: message.n, ms }));
    await sleep(ms);
    if (waiting.shift() === message.n) page.send(JSON.stringify({ type: "done", n: message.n }));
  });
  await once(page, "open");
  page.send(JSON.stringify({ type: "hello", id }));
  await until(() => toPage.length);

  const twiml = (await app.inject(`/twiml?JudyVoice=callie-clear&Listener=${id}`)).body;
  const call = new WebSocket(`${at}/ws`);
  t.after(() => call.terminate());
  const toTwilio = [];
  call.on("message", data => toTwilio.push(JSON.parse(data)));
  await once(call, "open");
  const begin = () => call.send(JSON.stringify({ type: "setup", callSid: "CA1", customParameters: { style: "livelier", listener: id } }));
  const say = (voicePrompt, last = true) => call.send(JSON.stringify({ type: "prompt", voicePrompt, last }));
  const spoken = () => made.map(({ text }) => withoutDirections(text));
  const twilioSaid = () => withoutDirections(toTwilio.map(({ token }) => token).join(""));
  const quietNow = () => until(() => toPage.filter(({ type }) => type === "clip").length === made.length && !waiting.length);
  return { app, id, page, toPage, toTwilio, made, asked, settings, twiml, begin, say, spoken, twilioSaid, quietNow };
}

test("the page plays Judy's greeting and replies, and Twilio says nothing", { timeout: 5000 }, async t => {
  const call = await startCall(t);
  assert.match(call.twiml, /partialPrompts="true"/);
  assert.doesNotMatch(call.twiml, /welcomeGreeting="|action=/);
  call.begin();
  await until(() => call.spoken().join(" ").includes("always here to listen"));
  await call.quietNow();
  await sleep(40);
  const greeting = call.made.length;
  call.say("I had a bad day");
  await until(() => call.made.length === greeting + 2);
  assert.deepEqual(call.spoken().slice(greeting), ["I'm listening to you.", "What happened after that, if you want to say?"]);
  assert.equal(call.made[0].key, "xi-secret");
  assert.match(call.made[0].url, /7YaUDeaStRuoYg3FKsmU\/stream\?output_format=mp3_44100_128/);
  assert.equal(call.made[0].model_id, "eleven_v4");
  await until(() => call.toPage.some(({ type }) => type === "delay"));
  assert.equal(call.toTwilio.length, 0);
  assert.ok(!JSON.stringify(call.toPage).includes("xi-secret"));
});

test("talking over Judy stops her, and she remembers only what was heard", { timeout: 5000 }, async t => {
  const call = await startCall(t);
  call.begin();
  await until(() => call.made.length);
  call.say("Hello there Judy");
  await until(() => call.spoken().join(" ").includes("always here"));
  await call.quietNow();
  await sleep(40);
  assert.equal(call.asked.length, 0, "the greeting can't be interrupted");

  call.settings.clipMs = 400;
  const before = call.made.length;
  call.say("I had a bad day");
  await until(() => call.made.length > before);
  await sleep(250);
  const stops = () => call.toPage.filter(({ type }) => type === "stop").length;
  call.say("listening to you", false);
  call.say("um", false);
  await sleep(30);
  assert.equal(stops(), 0, "her own echo and single sounds don't stop her");
  call.say("wait actually", false);
  await until(() => stops() === 1);
  call.say("Wait, actually I'm fine");
  await until(() => call.asked.length === 2);
  assert.equal(call.asked[1].length, 3);
  assert.match(call.asked[1][1], /^assistant: I'm( listening( to)?)?$/);
  assert.equal(call.toTwilio.length, 0);
});

test("her echo is never answered, but real answers are", { timeout: 5000 }, async t => {
  assert.ok(isEcho("what happened after that if you want to stay", "What happened after that, if you want to say?"));
  assert.ok(isEcho("yes", "Yes, I think so."));
  assert.ok(!isEcho("yes", "Yes, I think so.", true));
  assert.ok(!isEcho("I'm thinking about ending my life", "Are you thinking about ending your life?"));
  assert.ok(!isEcho("I want to die", CHECK_IN + URGENT_REPLIES.self));
  const call = await startCall(t, { clipMs: 150 });
  call.begin();
  await until(() => call.toPage.filter(({ type }) => type === "clip").length);
  call.settings.clipMs = 1;
  await until(() => call.spoken().join(" ").includes("always here"));
  await call.quietNow();
  await sleep(30);
  call.say("please don't share real personal details");
  await sleep(50);
  assert.equal(call.asked.length, 0);
  call.say("I want to die");
  await until(() => call.spoken().join(" ").includes(URGENT_REPLIES.self.slice(0, 20)));
});

for (const [name, options, disturb] of [
  ["ElevenLabs refuses", { status: n => n > 1 ? 401 : 200 }],
  ["the page can't play", { plays: false }, call => call.page.send(JSON.stringify({ type: "broken" }))],
  ["the page closes", { plays: false }, call => call.page.close()],
]) {
  test(`Twilio speaks for the rest of the call when ${name}`, { timeout: 5000 }, async t => {
    const call = await startCall(t, options);
    call.begin();
    await until(() => call.toPage.some(({ type }) => type === "clip"));
    disturb?.(call);
    await until(() => call.toTwilio.at(-1)?.last);
    assert.match(call.twilioSaid(), /always here to listen\.$/);
    assert.equal(call.toTwilio.at(-1).interruptible, false);
    if (!disturb) assert.ok(!call.twilioSaid().includes(call.spoken()[0]), "nothing is said twice");
    call.toTwilio.length = 0;
    call.say("I want to die");
    await until(() => call.toTwilio.length);
    assert.equal(call.toTwilio[0].token, URGENT_REPLIES.self);
  });
}

test("says so without a key, and other websites or unknown pages get nothing", { timeout: 5000 }, async t => {
  const call = await startCall(t, { key: "" });
  assert.match(call.toPage[0].reason, /ELEVENLABS_API_KEY/);
  assert.match(call.twiml, /welcomeGreeting="/, "Twilio greets the caller as usual");
  const stranger = new WebSocket(`ws://127.0.0.1:${call.app.server.address().port}/listen`, { origin: "https://evil.example" });
  const [error] = await once(stranger, "error");
  assert.match(error.message, /403/);
  const odd = (await call.app.inject("/twiml?JudyVoice=callie-clear&Listener=%22%3E%3CHangup")).body;
  assert.ok(!odd.includes("<Hangup") && odd.includes("welcomeGreeting="));
});
