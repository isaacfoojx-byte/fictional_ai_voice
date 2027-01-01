import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../server.js";

const quiet = { log() {}, warn() {}, error() {} };
const password = "warm-bread-at-five";
const env = { TWILIO_ACCOUNT_SID: "AC1", TWILIO_API_KEY_SID: "SK1", TWILIO_API_KEY_SECRET: "s", TWILIO_TWIML_APP_SID: "AP1" };
const gemini = { name: "Google Gemini", freeTier: true };
function server(t, { config = {}, ...options } = {}) {
  const app = buildServer({
    config: { host: "judy.example", authToken: "a", callPassword: password, maxCalls: 3, maxCallMinutes: 10, dailyMinutes: 60, ...config },
    ai: gemini, env, log: quiet, ...options,
  });
  t.after(() => app.close());
  return app;
}
const askForToken = (app, given, origin = "https://judy.example") =>
  app.inject({ method: "POST", url: "/token", headers: { origin }, payload: { password: given } });

test("the right password gets a token that outlasts the longest call", async t => {
  const response = await askForToken(server(t), password);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  const claims = JSON.parse(Buffer.from(response.json().token.split(".")[1], "base64url"));
  assert.equal(claims.grants.voice.outgoing.application_sid, "AP1");
  assert.ok(claims.exp - claims.iat >= 20 * 60);
});

test("a wrong or missing password, or another website, gets nothing", async t => {
  const app = server(t);
  for (const wrong of ["nope", "", undefined, { length: 5 }]) assert.equal((await askForToken(app, wrong)).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/token", headers: { origin: "https://judy.example" } })).statusCode, 401);
  assert.equal((await askForToken(app, password, "https://evil.example")).statusCode, 403);
});

test("the page is off without a long enough password", async t => {
  for (const callPassword of [undefined, "", "short"]) {
    const app = server(t, { config: { callPassword } });
    assert.equal((await app.inject("/")).statusCode, 404);
    assert.equal((await askForToken(app, callPassword)).statusCode, 404);
  }
});

test("names missing settings, and says when Judy is busy", async t => {
  const unfinished = await askForToken(server(t, { env: { ...env, TWILIO_TWIML_APP_SID: "" } }), password);
  assert.equal(unfinished.statusCode, 503);
  assert.match(unfinished.json().error, /TWILIO_TWIML_APP_SID/);
  const busy = await askForToken(server(t, { limits: { hasRoom: () => false } }), password);
  assert.match(busy.json().error, /can't take another call/);
});

test("the page gives a privacy notice that fits the AI, and never the password", async t => {
  const free = (await server(t).inject("/")).body;
  assert.match(free, /Google may keep and review/);
  const paid = (await server(t, { ai: { ...gemini, freeTier: false } }).inject("/")).body;
  assert.match(paid, /Google Gemini writes/);
  assert.doesNotMatch(paid, /Google may keep/);
  for (const page of [free, paid]) {
    assert.ok(!page.includes(password) && !page.includes("{{"));
  }
});

test("serves the sound check, and every voice on the page", async t => {
  const app = server(t, { config: { authToken: undefined } });
  assert.match((await app.inject("/sound-check.js")).body, /class SoundCheck/);
  const page = readFileSync(new URL("../browser-call.html", import.meta.url), "utf8");
  const offered = [...page.matchAll(/<option value="([^"]+)"/g)].map(match => match[1]);
  assert.equal(offered.length, 7);
  for (const voice of offered) {
    assert.match((await app.inject("/twiml?JudyVoice=" + voice)).body, /<ConversationRelay /);
  }
  assert.match((await app.inject("/twiml?JudyVoice=aoede")).body, /ttsProvider="Google" voice="en-US-Chirp3-HD-Aoede"/);
  assert.match((await app.inject("/twiml?JudyVoice=lauren-b-v3")).body, /ttsProvider="ElevenLabs" voice="DODLEQrClDo8wCz460ld-v3_conversational"/);
  const unknown = (await app.inject("/twiml?JudyVoice=nobody")).body;
  assert.ok(unknown.includes("doesn't have that voice yet") && !unknown.includes("ConversationRelay"));
});
