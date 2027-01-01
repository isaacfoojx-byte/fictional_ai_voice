// Talks to Ollama. With OLLAMA_API_KEY set it uses Ollama Cloud, otherwise Ollama on this machine.
export function createOllama(env = process.env, fetchImpl = fetch) {
  const apiKey = env.OLLAMA_API_KEY;
  const usesCloud = Boolean(apiKey);
  const baseUrl = (env.OLLAMA_URL || (usesCloud ? "https://ollama.com" : "http://127.0.0.1:11434")).replace(/\/+$/, "");
  const model = env.OLLAMA_MODEL || (usesCloud ? "gemma4:31b" : "qwen2.5:1.5b");

  async function request(messages, { stream, maxTokens, signal }) {
    const response = await fetchImpl(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(apiKey && { Authorization: `Bearer ${apiKey}` }) },
      signal,
      body: JSON.stringify({
        model,
        messages,
        stream,
        think: false,
        ...(!usesCloud && { keep_alive: "30m" }),
        options: { num_predict: maxTokens, ...(!usesCloud && { num_ctx: 4096 }) },
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Ollama returned HTTP ${response.status}${response.status === 402 ? " (the account needs credit)" : ""}`);
    }
    return response;
  }

  return {
    name: usesCloud ? "Ollama Cloud" : "Ollama",
    local: !usesCloud,
    freeTier: false,
    model,
    async complete(messages, { maxTokens = 20, signal } = {}) {
      const response = await request(messages, { stream: false, maxTokens, signal });
      return (await response.json()).message?.content ?? "";
    },
    // Yields the reply piece by piece as Ollama writes it.
    async *stream(messages, { maxTokens = 160, signal } = {}) {
      const response = await request(messages, { stream: true, maxTokens, signal });
      const decoder = new TextDecoder();
      let buffered = "";
      let finished = false;
      const read = line => {
        if (!line.trim()) return "";
        const event = JSON.parse(line);
        if (event.error) throw new Error(`Ollama error: ${event.error}`);
        if (event.done) finished = true;
        return event.message?.content ?? "";
      };
      for await (const chunk of response.body) {
        buffered += decoder.decode(chunk, { stream: true });
        const lines = buffered.split("\n");
        buffered = lines.pop();
        for (const line of lines) {
          const text = read(line);
          if (text) yield text;
        }
      }
      const text = read(buffered + decoder.decode());
      if (text) yield text;
      if (!finished) throw new Error("Ollama stopped before finishing its reply");
    },
  };
}
