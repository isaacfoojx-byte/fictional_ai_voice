# Judy

Judy is a fictional neighbour you can phone when you want someone to talk to. She has her own life story, but she mostly listens. She's voiced by AI and says so.

**Judy isn't a counsellor or a crisis service.** If you or someone else is in danger, call your local emergency number.

Twilio Conversation Relay handles the call audio. A small Node server sends the conversation to Ollama and streams the reply back as speech.

| File | What it does |
|---|---|
| `character.js` | Judy's story, manner and greeting |
| `safety.js` | Crisis phrases, the safety rating, and the fixed wording for urgent moments |
| `call.js` | One call: safety check, reply, interruptions |
| `ollama.js` | Ollama Cloud, or Ollama on your computer |
| `limits.js`, `server.js` | Call limits and the Twilio connection |

## How the safety check works

1. Clear phrases such as "I want to die" get a fixed reply at once.
2. The model rates every other message as fine, worrying or urgent before Judy speaks, to catch indirect wording.
3. A worrying message makes Judy ask directly. After any concern, she stays out of character for the rest of the call.

If the rating fails, a wider phrase list is used. No check catches everything.

## Run it in the cloud

1. Create an Ollama Cloud key at https://ollama.com/settings/keys.
2. In [Render](https://render.com), choose **New > Blueprint** and pick this repository. `render.yaml` sets up a free server.
3. Enter `OLLAMA_API_KEY` and `TWILIO_AUTH_TOKEN` when asked.
4. In the Twilio Console, set your phone number's voice webhook to `https://<your-render-hostname>/twiml` (HTTP POST).
5. Open `https://<your-render-hostname>/health`. When it shows `{"ok":true}`, call the number.

The free server sleeps after 15 minutes without activity, and a call made while it's asleep will probably fail. Repeat step 5 before each test call.

**Before judges call:** change `plan` in `render.yaml` to `0.5c-512mb` (about $7 a month), which doesn't sleep. Make the change in the file, because the Blueprint can undo a change made only in Render's dashboard.

`MAX_CALLS`, `MAX_CALL_MINUTES` and `DAILY_CALL_MINUTES` protect your Twilio credit. The daily count starts again if the server restarts. Someone who may be in danger gets twice the usual call length.

## Run it on your computer

1. Install Node.js 22 and ngrok, then run `npm ci` (`npm.cmd ci` in PowerShell).
2. Copy `.env.example` to `.env`. Fill in `OLLAMA_API_KEY`, or leave it empty and run `ollama pull qwen2.5:1.5b`.
3. Run `ngrok http 8080`, and put its hostname in `PUBLIC_HOST`.
4. Run `node server.js`, and point the Twilio voice webhook to `https://<ngrok-hostname>/twiml`.

For a browser call, also fill in the four Twilio settings at the end of `.env`, run `node browser-call.js`, and open http://127.0.0.1:8081. Twilio charges for these calls.

## Test

`npm test` runs the safety phrases and simulated calls. It needs no accounts and costs nothing.

`npm run check-ratings` asks your real Ollama model to rate twelve sample messages. Run it before going live and whenever you change the model.
