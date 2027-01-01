// Talks to Google's Gemini API.
const NORMAL_ENDINGS = new Set(["STOP", "MAX_TOKENS"]);
const THINKING_ROOM = 256; // even minimal thinking counts towards the output limit

// Gemini keeps the system prompt separate, and calls the assistant "model".
function toGemini(messages) {
  const contents = [];
  for (const { role, content } of messages) {
    if (role === "system") continue;
    const geminiRole = role === "assistant" ? "model" : "user";
    if (contents.at(-1)?.role === geminiRole) contents.at(-1).parts.push({ text: content });
    else contents.push({ role: geminiRole, parts: [{ text: content }] });
  }
  const system = messages.filter(m => m.role === "system").map(m => m.content).join("\n\n");
  return { contents, ...(system && { systemInstruction: { parts: [{ text: system }] } }) };
}

// Returns the text in one response event, and whether it was the last one.
function read(event) {
  if (event.error) throw new Error(`Gemini error: ${event.error.status}`);
  if (event.promptFeedback?.blockReason) throw new Error(`Gemini blocked the message: ${event.promptFeedback.blockReason}`);
  const candidate = event.candidates?.[0];
  const reason = candidate?.finishReason;
  if (reason && !NORMAL_ENDINGS.has(reason)) throw new Error(`Gemini stopped its reply: ${reason}`);
  const text = (candidate?.content?.parts ?? []).filter(part => !part.thought).map(part => part.text ?? "").join("");
  return { text, finished: Boolean(reason) };
}

export function createGemini(env = process.env, fetchImpl = fetch) {
  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const baseUrl = (env.GEMINI_URL || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
  const freeTier = env.GEMINI_TIER !== "paid";

  async function request(method, messages, { maxTokens, signal }) {
    const response = await fetchImpl(`${baseUrl}/v1beta/models/${model}:${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      signal,
      body: JSON.stringify({
        ...toGemini(messages),
        generationConfig: { maxOutputTokens: maxTokens + THINKING_ROOM, thinkingConfig: { thinkingLevel: "minimal" } },
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const hint = response.status === 429 ? " (usage limit reached)" : [400, 401, 403].includes(response.status) ? " (check GEMINI_API_KEY)" : "";
      throw new Error(`Gemini returned HTTP ${response.status}${hint}`);
    }
    return response;
  }

  return {
    name: "Google Gemini",
    local: false,
    freeTier,
    model,
    async complete(messages, { maxTokens = 20, signal } = {}) {
      const response = await request("generateContent", messages, { maxTokens, signal });
      return read(await response.json()).text;
    },
    // Yields the reply piece by piece as Gemini writes it.
    async *stream(messages, { maxTokens = 160, signal } = {}) {
      const response = await request("streamGenerateContent?alt=sse", messages, { maxTokens, signal });
      const decoder = new TextDecoder();
      let buffered = "";
      let finished = false;
      const readLine = line => {
        if (!line.startsWith("data:")) return "";
        const event = read(JSON.parse(line.slice(5)));
        finished ||= event.finished;
        return event.text;
      };
      for await (const chunk of response.body) {
        buffered += decoder.decode(chunk, { stream: true });
        const lines = buffered.split("\n");
        buffered = lines.pop();
        for (const line of lines) {
          const text = readLine(line);
          if (text) yield text;
        }
      }
      const text = readLine(buffered + decoder.decode());
      if (text) yield text;
      if (!finished) throw new Error("Gemini stopped before finishing its reply");
    },
  };
}
