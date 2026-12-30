import "dotenv/config";
import Fastify from "fastify";
import { readFile } from "node:fs/promises";
import twilio from "twilio";

const app = Fastify();
const origin = "http://127.0.0.1:8081";
app.addHook("onRequest", async (request, reply) => {
  if (request.headers.host !== "127.0.0.1:8081") {
    return reply.code(403).send();
  }
});
app.get("/", async (_, reply) => reply.type("text/html").send(
  await readFile(new URL("./browser-call.html", import.meta.url))
));
app.get("/sdk.js", async (_, reply) => reply.type("application/javascript").send(
  await readFile(new URL("./node_modules/@twilio/voice-sdk/dist/twilio.min.js", import.meta.url))
));
app.post("/token", async (request, reply) => {
  if (request.headers.origin !== origin) return reply.code(403).send();
  const { TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET, TWILIO_TWIML_APP_SID } = process.env;
  if (![TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET, TWILIO_TWIML_APP_SID].every(Boolean)) {
    return reply.code(503).send({ error: "Add the four Twilio settings to .env and restart browser-call.js." });
  }
  const { AccessToken } = twilio.jwt;
  const token = new AccessToken(TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET, {
    identity: "local-tester", ttl: 600
  });
  token.addGrant(new AccessToken.VoiceGrant({ outgoingApplicationSid: TWILIO_TWIML_APP_SID }));
  return reply.header("Cache-Control", "no-store").send({ token: token.toJwt() });
});
await app.listen({ host: "127.0.0.1", port: 8081 });
console.log("Open " + origin + " to test your voice agent.");
