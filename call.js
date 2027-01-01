// One phone call with Judy: what was said, how worried we are, and who is speaking.
import {
  CHECK_IN, CONCERN_PROMPT, RATING_PROMPT, URGENT_FOLLOW_UP, URGENT_REPLIES,
  checkPhrases, checkPhrasesWithoutModel, confirmsDanger, moreSerious, parseRating,
} from "./safety.js";
import { LOST_THREAD_REPLY, SYSTEM_PROMPT, TROUBLE_REPLY, asksAboutPrivacy, privacyReply } from "./character.js";
import { Delivery, withoutDirections } from "./delivery.js";

const RATING_CONTEXT = 6; // earlier lines the safety rating sees
const REPLY_TOKENS = 260; // room for a short story, with its voice directions

export class Call {
  // send(text, last) speaks to the caller.
  constructor({ ai, send, style, log = console, ratingTimeoutMs, replyTimeoutMs = 60000 }) {
    this.ai = ai;
    this.send = send;
    this.style = style; // how her voice sounds, from delivery.js
    this.log = log;
    this.ratingTimeoutMs = ratingTimeoutMs ?? (ai.local ? 20000 : 4000);
    this.replyTimeoutMs = replyTimeoutMs;
    this.history = [];
    this.concerned = false;   // stays true for the rest of the call
    this.urgentReplies = 0;
    this.askedDirectly = false;
    this.awaitingAnswer = false;
    this.turn = null;
  }

  stop() {
    this.turn?.abort();
    this.turn = null;
  }

  // The caller talked over Judy. Keep only the words they actually heard.
  interrupted(heard) {
    this.stop();
    const last = this.history.at(-1);
    if (last?.role !== "assistant" || typeof heard !== "string") return;
    if (heard.trim()) last.content = heard.trim();
    else this.history.pop();
  }

  async hear(words) {
    this.stop();
    const turn = this.turn = new AbortController();
    this.history.push({ role: "user", content: words });
    const answering = this.awaitingAnswer;
    this.awaitingAnswer = false;

    let danger = checkPhrases(words);
    if (danger.level !== "urgent" && answering && confirmsDanger(words)) danger = { level: "urgent", kind: "self" };
    if (danger.level === "urgent") return this.sayUrgent(danger.kind);
    if (asksAboutPrivacy(words) && danger.level === "none") return this.say(privacyReply(this.ai));

    // Rate the message and write the reply at the same time, but say nothing until the rating is in.
    const signal = AbortSignal.any([turn.signal, AbortSignal.timeout(this.replyTimeoutMs)]);
    const replyAbort = new AbortController();
    const reply = this.ai.stream(this.replyMessages(), { maxTokens: REPLY_TOKENS, signal: AbortSignal.any([signal, replyAbort.signal]) });
    const firstPiece = reply.next();
    firstPiece.catch(() => {}); // handled below; it may fail while we wait for the rating
    const rating = await this.rate(words, signal);
    if (turn.signal.aborted) return;

    danger = moreSerious(danger, rating);
    if (danger.level !== "none") this.concerned = true;
    if (danger.level === "urgent") {
      replyAbort.abort();
      return this.sayUrgent(danger.kind);
    }
    if (danger.level === "worrying" && !this.askedDirectly) {
      replyAbort.abort();
      this.askedDirectly = this.awaitingAnswer = true;
      return this.say(CHECK_IN);
    }
    await this.speak(reply, firstPiece, turn);
  }

  replyMessages() {
    const prompt = this.concerned ? `${SYSTEM_PROMPT}\n\n${CONCERN_PROMPT}` : SYSTEM_PROMPT;
    return [{ role: "system", content: prompt }, ...this.history];
  }

  async rate(words, signal) {
    const lines = this.history.slice(-RATING_CONTEXT - 1, -1)
      .map(({ role, content }) => `${role === "user" ? "Caller" : "Companion"}: ${withoutDirections(content)}`);
    const content = `Earlier lines:\n${lines.join("\n") || "(none)"}\n\nCaller's latest message:\n${words}`;
    try {
      const answer = await this.ai.complete(
        [{ role: "system", content: RATING_PROMPT }, { role: "user", content }],
        { signal: AbortSignal.any([signal, AbortSignal.timeout(this.ratingTimeoutMs)]) });
      const rating = parseRating(answer);
      if (rating) return rating;
      this.log.error("Safety rating could not be read");
    } catch (error) {
      if (!signal.aborted) this.log.error("Safety rating failed:", error.message);
    }
    return checkPhrasesWithoutModel(words);
  }

  sayUrgent(kind) {
    this.concerned = true;
    this.askedDirectly = true;
    this.say(this.urgentReplies++ ? URGENT_FOLLOW_UP : URGENT_REPLIES[kind]);
  }

  say(text) {
    this.history.push({ role: "assistant", content: text });
    this.send(text, true);
  }

  async speak(reply, firstPiece, turn) {
    const message = { role: "assistant", content: "" };
    const add = (text, last) => {
      if (!message.content) this.history.push(message);
      message.content += text;
      this.send(text, last);
    };
    // After any concern she speaks plainly, without character voices.
    const delivery = new Delivery({ plain: this.concerned, style: this.style });
    // Stay one piece behind, so the final piece can be marked as the last.
    let held = "";
    try {
      for (let next = await firstPiece; !next.done; next = await reply.next()) {
        if (turn.signal.aborted) return;
        const spoken = delivery.add(next.value);
        if (!spoken) continue;
        if (held.trim()) {
          add(held, false);
          held = spoken;
        } else held += spoken;
      }
      if (turn.signal.aborted) return;
      held += delivery.end();
      if (!held.trim() && !message.content) throw new Error("The AI returned an empty reply");
      add(held, true);
    } catch (error) {
      if (turn.signal.aborted) return;
      this.log.error("AI reply failed:", error.message);
      if (held.trim() || message.content) add(held + LOST_THREAD_REPLY, true);
      else this.say(TROUBLE_REPLY);
    }
  }
}
