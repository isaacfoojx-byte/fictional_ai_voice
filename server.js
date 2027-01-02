import Fastify from "fastify";
import fastifyWs from "@fastify/websocket";
import fastifyFormBody from "@fastify/formbody";
import dotenv from "dotenv";
import twilio from "twilio";
import { pathToFileURL } from "node:url";
import { createAi } from "./ai.js";
import { Call } from "./call.js";
import { ClearVoice, createListeners } from "./clear-voice.js";
import { BUSY_MESSAGE, TIME_UP_REPLY, welcomeGreeting } from "./character.js";
import { direct } from "./delivery.js";
import { createLimits } from "./limits.js";
import { LOCAL_PAGE, SHORTEST_PASSWORD, addCallPage } from "./web-call.js";

// Pick ElevenLabs voices from Twilio's own voice finder:
// https://www.twilio.com/docs/voice/conversationrelay/voice-configuration
const DEFAULT_VOICE = "callie-faster";
const BACKUP_VOICE = "lauren-b";
// The ElevenLabs numbers are stability and similarity.
const voices = new Map([
  ["lauren-b", "DODLEQrClDo8wCz460ld-v4-0.35_0.8"],
  ["callie-faster", "7YaUDeaStRuoYg3FKsmU-v4-0.35_0.8"],
  ["talia", "OZ0L6eISlOejga3XjDFt-v4-0.35_0.8"],
  ["maisie", "QtY3JBOUKEB5xzrRfOKc-v4-0.35_0.8"],
]);
// How each voice is asked to speak, from delivery.js. The others use the gentle style.
const styles = new Map([["lauren-b", "higher"], ["callie-faster", "livelier"]]);
// The same voice, played by the call page straight from ElevenLabs. See clear-voice.js.
const CLEAR_VOICE = "callie-clear";
const LISTENER_ID = /^[0-9a-f-]{36}$/;
const escapeXml = text => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

function positive(env, name, fallback) {
  const value = Number(env[name] || fallback);
  if (!(value > 0)) throw new Error(`${name} must be a number above zero`);
  return value;
}

export function readConfig(env = process.env) {
  const host = (env.PUBLIC_HOST || env.RENDER_EXTERNAL_HOSTNAME || env.NGROK_URL || "").replace(/^\w+:\/\//, "").replace(/\/+$/, "");
  if (!host) throw new Error("Set PUBLIC_HOST (or NGROK_URL) to this server's public hostname");
  if (env.NODE_ENV === "production" && !env.TWILIO_AUTH_TOKEN) {
    throw new Error("Set TWILIO_AUTH_TOKEN so that only Twilio can start calls");
  }
  return {
    host,
    authToken: env.TWILIO_AUTH_TOKEN,
    callPassword: env.CALL_PASSWORD,
    elevenLabsKey: env.ELEVENLABS_API_KEY,
    maxCalls: positive(env, "MAX_CALLS", 3),
    maxCallMinutes: positive(env, "MAX_CALL_MINUTES", 10),
    dailyMinutes: positive(env, "DAILY_CALL_MINUTES", 60),
  };
}

export function buildServer({ config, ai, env = process.env, log = console, limits = createLimits(config), elevenLabsUrl }) {
  const listeners = createListeners();
  const fastify = Fastify();
  fastify.register(fastifyWs);
  fastify.register(fastifyFormBody);

  // Rejects anything that Twilio didn't sign. Twilio signs the wss:// address for the call's WebSocket.
  const onlyTwilio = scheme => async (request, reply) => {
    if (!config.authToken) return;
    const signature = request.headers["x-twilio-signature"];
    const url = `${scheme}://${config.host}${request.url}`;
    if (!signature || !twilio.validateRequest(config.authToken, signature, url, request.body ?? {})) {
      return reply.code(403).send();
    }
  };

  function sendCallInstructions(reply, selected, listener) {
    // If the page isn't ready to play her voice, Twilio plays it as usual.
    const clear = selected === CLEAR_VOICE && LISTENER_ID.test(listener) && listeners.has(listener);
    const voice = !selected || selected === CLEAR_VOICE ? DEFAULT_VOICE : selected;
    if (!voices.has(voice)) {
      return reply.type("text/xml").send("<Response><Say>Sorry, this server doesn't have that voice yet.</Say><Hangup/></Response>");
    }
    const judyVoice = voices.get(voice);
    const style = styles.get(voice) ?? "gentle";
    return reply.type("text/xml").send(
      `<?xml version="1.0" encoding="UTF-8"?>
    <Response>
      <Connect${voice === DEFAULT_VOICE && !clear ? ' action="/voice-result" method="POST"' : ""}>
        <ConversationRelay url="wss://${config.host}/ws" ttsProvider="ElevenLabs" voice="${judyVoice}" ttsLanguage="en-US" welcomeGreetingInterruptible="none" interruptSensitivity="medium" reportInputDuringAgentSpeech="none" echoPromptFiltering="true" ${clear ? 'partialPrompts="true"' : `welcomeGreeting="${escapeXml(direct(welcomeGreeting(ai), style))}"`}>
          <Parameter name="style" value="${style}" />${clear ? `
          <Parameter name="listener" value="${listener}" />` : ""}
        </ConversationRelay>
      </Connect>
    </Response>`
    );
  }

  // The call page is online only with a good password, because anyone can find this address.
  if (config.callPassword?.length >= SHORTEST_PASSWORD) {
    addCallPage(fastify, {
      origin: `https://${config.host}`, password: config.callPassword, ai, env,
      maxCallMinutes: config.maxCallMinutes, hasRoom: limits.hasRoom,
    });
  } else {
    if (config.callPassword) log.warn(`The call page is off: CALL_PASSWORD needs at least ${SHORTEST_PASSWORD} characters`);
    fastify.get("/", async (_, reply) => reply.code(404).send("Judy's call page isn't switched on."));
  }

  fastify.get("/health", async () => ({ ok: true }));

  fastify.all("/twiml", { preHandler: onlyTwilio("https") }, async (request, reply) => {
    if (!limits.hasRoom()) {
      log.warn("Call turned away: limit reached");
      return reply.type("text/xml").send(`<Response><Say>${escapeXml(BUSY_MESSAGE)}</Say><Hangup/></Response>`);
    }
    return sendCallInstructions(reply, request.body?.JudyVoice ?? request.query?.JudyVoice, request.body?.Listener ?? request.query?.Listener);
  });

  fastify.post("/voice-result", { preHandler: onlyTwilio("https") }, async (request, reply) => {
    if (request.body?.SessionStatus === "failed" && ["64112", "64101"].includes(String(request.body.ErrorCode))) {
      return sendCallInstructions(reply, BACKUP_VOICE);
    }
    return reply.type("text/xml").send("<Response><Hangup/></Response>");
  });

  fastify.register(async function (fastify) {
    // The call page waits here for Judy's voice. Its id reaches us again through Twilio, which
    // is how we know which call it belongs to.
    const fromCallPage = async (request, reply) => {
      if (![`https://${config.host}`, LOCAL_PAGE].includes(request.headers.origin)) return reply.code(403).send();
    };
    fastify.get("/listen", { websocket: true, preHandler: fromCallPage }, page => {
      const noHello = setTimeout(() => page.close(), 10_000);
      page.on("error", () => page.close());
      page.once("message", data => {
        clearTimeout(noHello);
        let id;
        try {
          ({ id } = JSON.parse(data));
        } catch {}
        const reason = !config.elevenLabsKey ? "The clearer sound isn't switched on yet. Add ELEVENLABS_API_KEY on Render."
          : !LISTENER_ID.test(id) || !listeners.add(id, page) ? "The clearer sound is busy. Please try again in a minute." : null;
        page.send(JSON.stringify(reason ? { type: "unavailable", reason } : { type: "ready" }));
        if (reason) page.close();
      });
    });

    fastify.get("/ws", { websocket: true, preHandler: onlyTwilio("wss") }, ws => {
      let call;
      let clearVoice;
      let callSid;
      let timeUp;
      const sendJson = message => {
        if (ws.readyState === 1) ws.send(JSON.stringify(message));
      };

      function endWhenTimeIsUp() {
        // Someone who may be in danger gets twice as long.
        if (call.concerned && !call.extended) {
          call.extended = true;
          timeUp = setTimeout(endWhenTimeIsUp, limits.maxCallMs);
          return;
        }
        call.stop();
        clearVoice?.stop();
        call.ended = true;
        call.say(TIME_UP_REPLY);
        timeUp = setTimeout(() => sendJson({ type: "end" }), 12_000); // time to say goodbye
      }

      ws.on("message", async data => {
        let message;
        try {
          message = JSON.parse(data);
        } catch {
          return log.warn("Ignored a message that wasn't JSON");
        }
        switch (message.type) {
          case "setup":
            if (call) break;
            callSid = message.callSid;
            log.log("Setup for call:", callSid);
            limits.started(callSid);
            {
              const { style, listener } = message.customParameters ?? {};
              const speakWithTwilio = (token, last, interruptible = true) =>
                sendJson({ type: "text", token, last, ...(interruptible ? {} : { interruptible: false }) });
              if (listener) {
                clearVoice = new ClearVoice({
                  page: listeners.take(listener), apiKey: config.elevenLabsKey, voiceId: voices.get(DEFAULT_VOICE).slice(0, 20),
                  speakWithTwilio, onInterrupt: heard => call.interrupted(heard), log, url: elevenLabsUrl,
                });
              }
              call = new Call({ ai, log, style, send: (text, last) => clearVoice ? clearVoice.say(text, last) : speakWithTwilio(text, last) });
              clearVoice?.say(direct(welcomeGreeting(ai), style), true, false);
            }
            timeUp = setTimeout(endWhenTimeIsUp, limits.maxCallMs);
            break;
          case "prompt":
            if (!call || call.ended) break;
            if (typeof message.voicePrompt !== "string" || !message.voicePrompt.trim()) break;
            if (clearVoice && !clearVoice.listen(message.voicePrompt, message.last === true, call.concerned || call.awaitingAnswer)) break;
            if (message.last !== true) break;
            await call.hear(message.voicePrompt.trim()).catch(error => log.error("Turn failed:", error.message));
            break;
          case "interrupt":
            call?.interrupted(message.utteranceUntilInterrupt);
            break;
          case "error":
            log.error("Twilio reported:", message.description);
            break;
          default:
            log.warn("Unknown message type received:", message.type);
        }
      });

      ws.on("close", () => {
        clearTimeout(timeUp);
        call?.stop();
        clearVoice?.close();
        limits.ended(callSid);
        log.log("Call ended:", callSid);
      });
    });
  });
  return fastify;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  dotenv.config();
  try {
    const config = readConfig();
    const ai = createAi();
    if (!config.authToken) console.warn("TWILIO_AUTH_TOKEN is not set, so anyone who finds this address can use it.");
    const port = Number(process.env.PORT || 8080);
    await buildServer({ config, ai }).listen({ port, host: process.env.HOST || "127.0.0.1" });
    console.log(`Judy is ready on port ${port} at https://${config.host}/twiml, using ${ai.model} on ${ai.name}${ai.freeTier ? " (free tier, for testing only)" : ""}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
