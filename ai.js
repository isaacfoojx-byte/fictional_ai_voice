import { createGemini } from "./gemini.js";
import { createOllama } from "./ollama.js";

// Gemini writes Judy's replies when GEMINI_API_KEY is set. Otherwise Ollama does.
export function createAi(env = process.env, fetchImpl = fetch) {
  return env.GEMINI_API_KEY ? createGemini(env, fetchImpl) : createOllama(env, fetchImpl);
}
