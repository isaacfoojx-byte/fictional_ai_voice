# Voice assistant with Twilio and Ollama

Twilio Conversation Relay handles the call audio. The Node server sends conversation text to Ollama on this computer and returns the local model's reply.

## Windows setup

1. Install Node.js, ngrok, and [Ollama for Windows](https://ollama.com/download/windows). Launch Ollama and open PowerShell.
2. Download the default model with `ollama pull qwen2.5:1.5b`. Test it with `ollama run qwen2.5:1.5b "Say hello in one sentence."`
3. From the project folder, run `npm.cmd ci`. For a new setup, copy `.env.example` to `.env`. Keep existing settings when upgrading.
4. Run `ngrok http 8080`. Put the forwarding hostname in `NGROK_URL` and configure the Twilio voice webhook to use the HTTPS forwarding URL ending in `/twiml`.
5. Run `node server.js` in a separate project terminal. Keep Ollama, ngrok and the server running while testing.

To use a different local model, download it and set `OLLAMA_MODEL` in `.env`, then restart the Node server. Customize the greeting and system prompt in `server.js`.

## Browser test

Set your TwiML application's Voice Request URL to the same webhook. Save TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET and TWILIO_TWIML_APP_SID in the local .env file. Run `node browser-call.js` in another project terminal, then open http://127.0.0.1:8081 and select **Call Judy**. Allow microphone access and speak after the greeting. Twilio voice usage charges apply.
