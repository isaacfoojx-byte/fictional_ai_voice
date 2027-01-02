// Runs the call page on this computer only, without a password.
import "dotenv/config";
import Fastify from "fastify";
import twilio from "twilio";
import { LOCAL_PAGE, addCallPage } from "./web-call.js";

const origin = LOCAL_PAGE;

// Twilio already knows where Judy's server is, because it sends her calls there.
async function findServer(env = process.env) {
  const client = twilio(env.TWILIO_API_KEY_SID, env.TWILIO_API_KEY_SECRET, { accountSid: env.TWILIO_ACCOUNT_SID });
  const { voiceUrl } = await client.applications(env.TWILIO_TWIML_APP_SID).fetch();
  return new URL(voiceUrl).host;
}
const app = Fastify();
app.addHook("onRequest", async (request, reply) => {
  if (request.headers.host !== "127.0.0.1:8081") {
    return reply.code(403).send();
  }
});
addCallPage(app, { origin, findServer });
await app.listen({ host: "127.0.0.1", port: 8081 });
console.log("Open " + origin + " to test your voice agent.");
