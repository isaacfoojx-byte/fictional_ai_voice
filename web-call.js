// The page for calling Judy from a browser. server.js puts it online behind a
// password, and browser-call.js runs it on this computer without one.
import { readFile } from "node:fs/promises";
import { createHash, timingSafeEqual } from "node:crypto";
import twilio from "twilio";

const SETTINGS = ["TWILIO_ACCOUNT_SID", "TWILIO_API_KEY_SID", "TWILIO_API_KEY_SECRET", "TWILIO_TWIML_APP_SID"];
const WRONG_PASSWORD_DELAY_MS = 1000;
export const SHORTEST_PASSWORD = 10;
export const LOCAL_PAGE = "http://127.0.0.1:8081";
// Offered only on this computer while it's being tested, so judges don't see it.
const TEST_VOICE = '<option value="callie-clear">Callie, clearer sound (test)</option>';

const digest = text => createHash("sha256").update(text).digest();
const samePassword = (given, expected) => typeof given === "string" && timingSafeEqual(digest(given), digest(expected));

// `ai` is left out on this computer, where the page can't tell which AI the server uses.
function privacyNotice(ai) {
  const service = ai ? ai.name : "an online AI service";
  const keeping = !ai || ai.freeTier
    ? " While Judy is being tested, Google may keep and review what you say, so please don't share real personal details."
    : "";
  return `Twilio handles the audio and ${service} writes Judy's replies. This app keeps the conversation only until the call ends.${keeping}`;
}

// findServer: finds the address of Judy's server, for the clearer sound.
// origin: the address people open the page at. hasRoom: whether Judy can take another call.
export function addCallPage(app, { origin, password, ai, env = process.env, maxCallMinutes = 10, hasRoom = () => true, wrongPasswordDelayMs = WRONG_PASSWORD_DELAY_MS, findServer }) {
  const file = path => readFile(new URL(path, import.meta.url));

  app.get("/", async (_, reply) => {
    const page = (await file("./browser-call.html")).toString()
      .replace("{{PASSWORD_ATTRIBUTES}}", password ? "" : "hidden")
      .replace("{{TEST_VOICE}}", findServer ? TEST_VOICE : "")
      .replace("{{PRIVACY_NOTICE}}", privacyNotice(ai));
    return reply.type("text/html; charset=utf-8")
      .headers({ "Cache-Control": "no-cache", "X-Frame-Options": "DENY", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" })
      .send(page);
  });
  app.get("/sdk.js", async (_, reply) => reply.type("application/javascript")
    .send(await file("./node_modules/@twilio/voice-sdk/dist/twilio.min.js")));

  app.get("/sound-check.js", async (_, reply) => reply.type("application/javascript").header("Cache-Control", "no-cache")
    .send(await file("./sound-check.js")));
  app.get("/clear-sound.js", async (_, reply) => reply.type("application/javascript").header("Cache-Control", "no-cache")
    .send(await file("./clear-sound.js")));

  app.post("/token", { bodyLimit: 2048 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.headers.origin !== origin) return reply.code(403).send({ error: "Please open this page at its own address." });
    if (password && !samePassword(request.body?.password, password)) {
      await new Promise(resolve => setTimeout(resolve, wrongPasswordDelayMs)); // slows down guessing
      return reply.code(401).send({ error: "That password isn't right. Please try again." });
    }
    const missing = SETTINGS.filter(name => !env[name]);
    if (missing.length) return reply.code(503).send({ error: `This page isn't finished yet. Missing settings: ${missing.join(", ")}.` });
    if (!hasRoom()) return reply.code(503).send({ error: "Judy can't take another call right now. Please try again later." });

    const { AccessToken } = twilio.jwt;
    const token = new AccessToken(env.TWILIO_ACCOUNT_SID, env.TWILIO_API_KEY_SID, env.TWILIO_API_KEY_SECRET, {
      identity: "web-caller",
      ttl: Math.ceil((maxCallMinutes * 2 + 5) * 60), // outlasts the longest call, or the page would hang up
    });
    token.addGrant(new AccessToken.VoiceGrant({ outgoingApplicationSid: env.TWILIO_TWIML_APP_SID }));
    let listenUrl;
    if (findServer && request.body?.clear) {
      try {
        listenUrl = `wss://${await findServer()}/listen`;
      } catch (error) {
        return reply.code(503).send({ error: `Couldn't find Judy's server: ${error.message}` });
      }
    }
    return { token: token.toJwt(), listenUrl };
  });
}
