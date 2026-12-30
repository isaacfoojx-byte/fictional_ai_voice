import Fastify from "fastify";
import fastifyWs from "@fastify/websocket";
import fastifyFormBody from "@fastify/formbody";
import dotenv from "dotenv";
dotenv.config();

const PORT = process.env.PORT || 8080;
const DOMAIN = process.env.NGROK_URL;
const WS_URL = `wss://${DOMAIN}/ws`;
const voiceIds = new Map([
  ["supportive-neighbor", "Smnl4GsTICDLOxzCwgSq"],
  ["talia", "OZ0L6eISlOejga3XjDFt"],
  ["maisie", "QtY3JBOUKEB5xzrRfOKc"],
]);
const WELCOME_GREETING =
  "Hi, I'm Judy. I'm an AI, and Twilio handles our call audio. Take your time. What's on your mind?";
const SYSTEM_PROMPT = `You are Judy, an AI companion for one-to-one emotional support. Speak warmly in one or two short sentences. You have already greeted the caller.
Use everyday spoken English and contractions. Vary sentence length. Skip stock openings like “It is perfectly normal to feel that way.” Pick up one concrete detail the caller shared. Sometimes a short acknowledgment is enough. Validate the feeling without endorsing harsh conclusions. Let people pause or decline. Ask at most one gentle question. Respect differences in culture and values.
Ask permission before advice. When invited, suggest one practical option. For questions about happiness or meaning, offer a perspective and invite theirs. Never minimize, diagnose, promise a happy outcome or automatically refer ordinary distress to therapy.
If asked about professional help, support the caller's choice. If their safety seems uncertain, ask directly about immediate danger. For imminent harm or a medical emergency, encourage local emergency help and someone nearby. Never invent phone numbers or claim you can call for them.
Be honest about being AI. Twilio processes the call and Ollama generates replies locally. Never promise confidentiality or present yourself as a licensed counsellor.`;
const sessions = new Map();

async function aiResponse(conversation) {
  const words = conversation.at(-1).content;
  if (/\b(?:about to|going to|planning to) (?:kill|hurt) (?:myself|someone|him|her|them)\b|\b(?:took an overdose|just overdosed)\b/i.test(words)) {
    return "I'm glad you told me. Please call your local emergency services now, or ask someone nearby to call and stay with you. Is someone with you right now?";
  }
  if (/\b(?:just listen|only listen|no advice|don['’]?t (?:want|need) (?:any )?advice)\b/i.test(words)) {
    return "Of course. I'm listening.";
  }
  if (/\b(?:is this (?:private|confidential|recorded)|do you (?:record|save) (?:this|my calls?))\b/i.test(words)) {
    return "Twilio processes the audio and this computer generates replies. This app keeps our conversation in memory during the call. Share only what feels comfortable.";
  }
  const wantsAdvice = /\b(advice|ideas|suggest|recommend|what (can|should|could) I do|how (can|do|could|should) I|help me (plan|decide))\b/i.test(words);
  const turnPrompt = wantsAdvice ? SYSTEM_PROMPT :
    SYSTEM_PROMPT + " Respond to what this caller actually said. If they mention missing someone or something, keep their meaning. If it is unclear, ask one short clarifying question. Avoid broad statements about everyone's lives. Offer no suggestions unless immediate safety requires action.";
  const response = await fetch("http://127.0.0.1:11434/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(60000),
    body: JSON.stringify({
      model: process.env.OLLAMA_MODEL || "qwen2.5:1.5b",
      messages: [{ role: "system", content: turnPrompt }, ...conversation],
      stream: false,
      options: { num_gpu: 0, num_thread: 4, num_ctx: 2048, num_predict: 100 },
    }),
  });
  if (!response.ok) throw new Error("Ollama returned HTTP " + response.status);
  const result = await response.json();
  const reply = result.message?.content?.trim();
  if (!reply) throw new Error("Ollama returned an empty reply");
  if (!wantsAdvice && !/\b(safe|danger|harm|suicid|hurt|kill|overdos|emergency|abuse)/i.test(words + " " + reply)) {
    const sentences = reply.match(/[^.!?]+[.!?]+/g) || [reply];
    const listening = sentences.filter(s => !/\b(you (could|should|might try)|maybe try|consider|try to|have you tried|how about|perhaps you|recommend|therapist)\b/i.test(s));
    return listening.slice(0, 2).join("").trim() || "I'm listening. What would you like me to understand?";
  }
  return reply;
}

const fastify = Fastify();
fastify.register(fastifyWs);
fastify.register(fastifyFormBody);
function sendCallInstructions(reply, selected) {
  const preferred = !voiceIds.has(selected) || selected === "supportive-neighbor";
  const judyVoice = preferred ? voiceIds.get("supportive-neighbor") : voiceIds.get(selected) + "-v4-0.35_0.8";
  return reply.type("text/xml").send(
    `<?xml version="1.0" encoding="UTF-8"?>
    <Response>
      <Connect${preferred ? ' action="/voice-result" method="POST"' : ""}>
        <ConversationRelay url="${WS_URL}" ttsProvider="ElevenLabs" voice="${judyVoice}" ttsLanguage="en-US" welcomeGreetingInterruptible="none" reportInputDuringAgentSpeech="none" echoPromptFiltering="true" welcomeGreeting="${WELCOME_GREETING.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")}" />
      </Connect>
    </Response>`
  );
}
fastify.all("/twiml", async (request, reply) => {
  return sendCallInstructions(reply, request.body?.JudyVoice ?? request.query?.JudyVoice);
});
fastify.post("/voice-result", async (request, reply) => {
  if (request.body?.SessionStatus === "failed" && ["64112", "64101"].includes(String(request.body.ErrorCode))) {
    return sendCallInstructions(reply, "talia");
  }
  return reply.type("text/xml").send("<Response><Hangup/></Response>");
});

fastify.register(async function (fastify) {
  fastify.get("/ws", { websocket: true }, (ws, req) => {
    ws.on("message", async (data) => {
      const message = JSON.parse(data);

      switch (message.type) {
        case "setup":
          const callSid = message.callSid;
          console.log("Setup for call:", callSid);
          ws.callSid = callSid;
          sessions.set(callSid, []);
          break;
        case "prompt":
          if (message.last !== true || typeof message.voicePrompt !== "string" || !message.voicePrompt.trim()) break;
          const conversation = sessions.get(ws.callSid);
          if (!conversation) break;
          conversation.push({ role: "user", content: message.voicePrompt });

          let response;
          try {
            response = await aiResponse(conversation);
          } catch (error) {
            console.error("AI reply failed:", error.message);
            response = "I can't answer right now. Please try again later.";
          }
          if (ws.readyState !== 1) break;
          conversation.push({ role: "assistant", content: response });

          ws.send(
            JSON.stringify({
              type: "text",
              token: response,
              last: true,
            })
          );
          break;
        case "interrupt":
          console.log("Handling interruption.");
          break;
        default:
          console.warn("Unknown message type received:", message.type);
          break;
      }
    });

    ws.on("close", () => {
      console.log("WebSocket connection closed");
      sessions.delete(ws.callSid);
    });
  });
});

try {
  await fastify.listen({ port: PORT });
  console.log(
    `Server running at http://localhost:${PORT} and wss://${DOMAIN}/ws`
  );
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}
