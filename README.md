# Judy

Judy is a shy, fictional character you can phone when you want someone to talk to. She has her own life story, but she mostly listens. She's voiced by AI and says so. The line is for adults.

**Judy isn't a counsellor or a crisis service.** If you or someone else is in danger, call your local emergency number.

Twilio Conversation Relay handles the call audio. A small Node server sends the conversation to an AI model (Google Gemini or Ollama) and streams the reply back as speech.

| File | What it does |
|---|---|
| `judy.md` | Who Judy is and how she talks, in plain text. Edit this to change her |
| `character.js` | Her greeting, and the rules that come before her character |
| `delivery.js` | How her voice sounds: soft, excited, or shaky |
| `safety.js` | Crisis phrases, the safety rating, and the fixed wording for urgent moments |
| `call.js` | One call: safety check, reply, interruptions |
| `ai.js` | Picks Gemini when `GEMINI_API_KEY` is set, otherwise Ollama |
| `gemini.js`, `ollama.js` | The connection to each AI service |
| `web-call.js`, `browser-call.html` | The page for calling from a browser |
| `clear-voice.js`, `clear-sound.js` | A test option that plays her voice straight from ElevenLabs |
| `sound-check.js` | Shows on the page which audio format a call uses and how full the sound is |
| `limits.js`, `server.js` | Call limits and the Twilio connection |

## How the safety check works

1. Clear phrases such as "I want to die" get a fixed reply at once.
2. The model rates every other message as fine, worrying or urgent before Judy speaks, to catch indirect wording.
3. A worrying message makes Judy ask directly. After any concern, she stays out of character for the rest of the call.

If the rating fails, a wider phrase list is used. No check catches everything.

## Run it in the cloud

1. Create a Gemini key at https://aistudio.google.com/apikey, or an Ollama Cloud key at https://ollama.com/settings/keys.
2. In [Render](https://render.com), choose **New > Blueprint** and pick this repository. `render.yaml` sets up a free server.
3. Enter `TWILIO_AUTH_TOKEN` and your AI key when asked. Leave the other AI key empty. To add a key to a server that's already running, use its **Environment** page in Render.
4. In the Twilio Console, set your phone number's voice webhook to `https://<your-render-hostname>/twiml` (HTTP POST).
5. Open `https://<your-render-hostname>/health`. When it shows `{"ok":true}`, call the number.

The free server sleeps after 15 minutes without activity, and a call made while it's asleep will probably fail. Repeat step 5 before each test call.

**Gemini's free tier is only for testing.** Google may use those conversations, and people may review them, so keep test calls made up. Before anyone else calls, turn on billing for the key and set `GEMINI_TIER` to `paid`.

**Before judges call:** change `plan` in `render.yaml` to `0.5c-512mb` (about $7 a month), which doesn't sleep. Make the change in the file, because the Blueprint can undo a change made only in Render's dashboard.

`MAX_CALLS`, `MAX_CALL_MINUTES` and `DAILY_CALL_MINUTES` protect your Twilio credit. The daily count starts again if the server restarts. Someone who may be in danger gets twice the usual call length.

### Calls from a browser

The server's own address, `https://<your-render-hostname>/`, shows a page for calling Judy. It sounds fuller than most phone calls. Visitors need a password.

1. In the Twilio Console, create a TwiML App whose Voice Request URL is `https://<your-render-hostname>/twiml`, and a standard API key.
2. On the server's **Environment** page in Render, add `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` and `TWILIO_TWIML_APP_SID`.
3. Add `CALL_PASSWORD`, with at least 10 characters. The page stays off without it. Give it to judges in your Devpost testing instructions, and never put it in this repository or the video.

## Run it on your computer

1. Install Node.js 22 and ngrok, then run `npm ci` (`npm.cmd ci` in PowerShell).
2. Copy `.env.example` to `.env`. Fill in `GEMINI_API_KEY` or `OLLAMA_API_KEY`, or leave both empty and run `ollama pull qwen2.5:1.5b`.
3. Run `ngrok http 8080`, and put its hostname in `PUBLIC_HOST`.
4. Run `node server.js`, and point the Twilio voice webhook to `https://<ngrok-hostname>/twiml`.

For a browser call, also fill in the four Twilio settings at the end of `.env`, run `node browser-call.js`, and open http://127.0.0.1:8081. Twilio charges for these calls.

**Clearer sound (test):** the page on your computer also offers "Callie, clearer sound". Twilio still listens and runs the conversation, but ElevenLabs sends Judy's voice straight to the page. It needs a paid ElevenLabs plan and `ELEVENLABS_API_KEY` on the server. If anything fails, Twilio speaks for the rest of the call.

## Test

`npm test` runs the safety phrases and simulated calls. It needs no accounts and costs nothing.

`npm run check-ratings` asks your real AI model to rate twelve sample messages. Run it before going live and whenever you change the model.
