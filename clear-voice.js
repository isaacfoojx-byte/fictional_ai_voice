// A test option for the call page. ElevenLabs makes Judy's voice and the page plays it, so the
// sound skips Twilio. Twilio still listens, and speaks for Judy if anything here fails.
import { withoutDirections } from "./delivery.js";

const MODEL = "eleven_v4";
const VOICE_SETTINGS = { stability: 0.35, similarity_boost: 0.8 };
const FORMAT = "mp3_44100_128";
const CLIP_TIMEOUT_MS = 8000;
const PAGE_TIMEOUT_MS = 5000;
const JUST_FINISHED_MS = 1500;
const FIRST_CLIP_LETTERS = 15; // short, so that she starts soon
const NEXT_CLIP_LETTERS = 60;

// Pages that are ready to play Judy's voice, waiting for their call to arrive.
export function createListeners({ most = 20, waitMs = 120_000 } = {}) {
  const waiting = new Map();
  return {
    has: id => waiting.has(id),
    add(id, page) {
      if (waiting.size >= most || waiting.has(id)) return false;
      const timer = setTimeout(() => page.close(), waitMs);
      waiting.set(id, { page, timer });
      page.on("close", () => {
        clearTimeout(timer);
        if (waiting.get(id)?.page === page) waiting.delete(id);
      });
      return true;
    },
    take(id) {
      const found = waiting.get(id);
      if (!found) return null;
      clearTimeout(found.timer);
      waiting.delete(id);
      return found.page;
    },
  };
}

const wordsOf = text => withoutDirections(text).toLowerCase().replace(/[’']/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];

// Whether the microphone probably picked up Judy. Transcripts of an echo are slightly wrong, so
// this allows one different word in five. `careful` keeps short answers such as "yes".
export function isEcho(heard, spoken, careful = false) {
  const a = wordsOf(heard);
  const b = wordsOf(spoken);
  if (!a.length || (careful && a.length < 3)) return false;
  // The fewest changes that turn `a` into any run of words in `b`.
  let row = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), row[j] + 1, next[j - 1] + 1);
    }
    row = next;
  }
  return Math.min(...row) <= a.length * 0.2;
}

// Takes whole sentences off the front of the text. "..." is a pause, not an ending.
function takeClip(text, fewestLetters) {
  for (const { index, 0: ending } of text.matchAll(/(?<!\.)[.!?]["'”’)]*\s+/g)) {
    const end = index + ending.length;
    if (withoutDirections(text.slice(0, end)).length >= fewestLetters) return [text.slice(0, end), text.slice(end)];
  }
  return null;
}

export class ClearVoice {
  // speakWithTwilio(text, last, interruptible) is the backup. onInterrupt(heard) is told which words were played.
  constructor({ page, apiKey, voiceId, speakWithTwilio, onInterrupt, log = console, url = "https://api.elevenlabs.io", clipTimeoutMs = CLIP_TIMEOUT_MS, pageTimeoutMs = PAGE_TIMEOUT_MS }) {
    Object.assign(this, { page, apiKey, voiceId, speakWithTwilio, onInterrupt, log, url, clipTimeoutMs, pageTimeoutMs });
    this.clips = [];          // this reply, including what has been played
    this.unsent = "";         // text that isn't a whole sentence yet
    this.ended = true;        // whether the reply's last piece has arrived
    this.count = 0;
    this.cancel = new AbortController();
    this.making = Promise.resolve();
    this.overlapped = false;  // the caller started talking while she was
    this.finishedAt = -Infinity;
    this.failed = false;
    this.handover = Promise.resolve();
    if (!page) return void this.fail("the page isn't connected", true);
    page.on("message", data => this.fromPage(data));
    page.on("close", () => this.fail("the page disconnected", true));
  }

  get active() {
    return this.clips.some(clip => clip.state !== "done");
  }

  // Works like sending text to Twilio: pieces arrive in order and the final one is marked.
  say(text, last, interruptible = true) {
    if (this.failed) {
      const cancel = this.cancel;
      this.handover = this.handover.then(() => {
        if (!cancel.signal.aborted) this.speakWithTwilio(text, last, interruptible);
      });
      return;
    }
    if (this.ended) {
      this.clips = this.clips.filter(clip => clip.state !== "done");
      this.ended = false;
    }
    this.unsent += text;
    for (;;) {
      const found = takeClip(this.unsent, this.clips.length ? NEXT_CLIP_LETTERS : FIRST_CLIP_LETTERS);
      if (!found || (last && !found[1].trim())) break;
      this.unsent = found[1];
      this.make(found[0], false, interruptible);
    }
    if (!last) return;
    this.make(this.unsent, true, interruptible);
    this.unsent = "";
    this.ended = true;
  }

  make(text, last, interruptible) {
    if (!withoutDirections(text).trim()) {
      if (last && this.clips.length) this.clips.at(-1).last = true;
      return;
    }
    const clip = { n: ++this.count, text, last, interruptible, state: "waiting" };
    this.clips.push(clip);
    const { signal } = this.cancel;
    // One at a time keeps them in order and within the plan's limit.
    this.making = this.making.then(async () => {
      if (signal.aborted || this.failed) return;
      try {
        const audio = await this.fetchClip(text, signal);
        if (signal.aborted || this.failed) return;
        this.toPage({ type: "clip", n: clip.n });
        this.page.send(audio);
        clip.state = "sent";
        this.watchPage();
      } catch (error) {
        if (!signal.aborted) this.fail(error.message);
      }
    });
  }

  async fetchClip(text, signal) {
    const response = await fetch(`${this.url}/v1/text-to-speech/${this.voiceId}/stream?output_format=${FORMAT}`, {
      method: "POST",
      headers: { "xi-api-key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ text: text.trim(), model_id: MODEL, voice_settings: VOICE_SETTINGS }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(this.clipTimeoutMs)]),
    });
    if (!response.ok) {
      const { detail } = await response.json().catch(() => ({}));
      const reason = typeof detail?.status === "string" ? detail.status : detail?.code;
      throw new Error(`ElevenLabs answered ${response.status}${reason ? ` (${reason})` : ""}`);
    }
    const audio = Buffer.from(await response.arrayBuffer());
    if (!audio.length) throw new Error("ElevenLabs sent no sound");
    return audio;
  }

  toPage(message) {
    if (this.page?.readyState === 1) this.page.send(JSON.stringify(message));
  }

  fromPage(data) {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message?.type === "broken") return this.fail("the page couldn't play the sound", true);
    const clip = this.clips.find(({ n }) => n === message?.n);
    if (!clip) return;
    if (message.type === "started" && clip.state === "sent") {
      clip.state = "playing";
      clip.startedAt = Date.now();
      clip.ms = Math.min(Math.max(Number(message.ms) || 0, 1), 120_000);
      if (this.askedAt) {
        this.toPage({ type: "delay", ms: Date.now() - this.askedAt });
        this.askedAt = null;
      }
    } else if (message.type === "done") {
      clip.state = "done";
      this.finishedAt = Date.now();
      if (!this.clips.some(({ state }) => state === "sent" || state === "playing")) this.onIdle?.();
    }
    this.watchPage();
  }

  // If the page stops answering, the caller may be hearing nothing.
  watchPage() {
    clearTimeout(this.watchdog);
    if (this.failed) return;
    const playing = this.clips.find(clip => clip.state === "playing");
    if (!playing && !this.clips.some(clip => clip.state === "sent")) return;
    this.watchdog = setTimeout(() => this.fail("the page stopped playing the sound", true), (playing?.ms ?? 0) + this.pageTimeoutMs);
  }

  // Twilio speaks for the rest of the call, starting with whatever the caller hasn't heard.
  fail(reason, pageLost = false) {
    if (this.failed) {
      if (pageLost) this.onIdle?.();
      return;
    }
    this.failed = true;
    clearTimeout(this.watchdog);
    this.log.error("Clear voice stopped, so Twilio is speaking:", reason);
    this.toPage({ type: "fallback", reason, stop: pageLost });
    const unheard = this.clips.filter(clip => clip.state === "waiting" || (pageLost && clip.state !== "done"));
    const rest = this.unsent;
    this.unsent = "";
    const { signal } = this.cancel;
    // Let a sentence that's already playing finish first.
    const quiet = pageLost || !this.clips.some(clip => clip.state === "sent" || clip.state === "playing")
      ? Promise.resolve()
      : new Promise(resolve => {
        const timer = setTimeout(resolve, 15_000);
        this.onIdle = () => { clearTimeout(timer); resolve(); };
      });
    for (const clip of unheard) clip.state = "handed over";
    this.handover = quiet.then(() => {
      this.onIdle = null;
      this.clips = [];
      if (signal.aborted) return;
      for (const { text, last, interruptible } of unheard) this.speakWithTwilio(text, last, interruptible);
      if (rest) this.speakWithTwilio(rest, false, true);
    });
  }

  // The words played so far in this reply.
  heard() {
    return this.clips.map(clip => {
      const words = withoutDirections(clip.text).trim().split(/\s+/);
      if (clip.state === "done") return words.join(" ");
      if (clip.state !== "playing") return "";
      return words.slice(0, Math.floor(words.length * Math.min(1, (Date.now() - clip.startedAt) / clip.ms))).join(" ");
    }).filter(Boolean).join(" ");
  }

  stop() {
    this.cancel.abort();
    this.cancel = new AbortController();
    clearTimeout(this.watchdog);
    this.toPage({ type: "stop" });
    this.clips = [];
    this.unsent = "";
    this.ended = true;
    this.finishedAt = Date.now();
    this.onIdle?.();
  }

  // Takes what Twilio heard, and returns whether Judy should answer it. Twilio doesn't know that
  // she's speaking, so interruptions and echoes are handled here. `careful`: see isEcho.
  listen(words, final, careful) {
    if (this.failed && !this.active) return final;
    const active = this.active;
    if (active) this.overlapped = true;
    const spoken = this.clips.map(clip => clip.text).join(" ");
    const mayBeEcho = this.overlapped || (Date.now() - this.finishedAt < JUST_FINISHED_MS && wordsOf(words).length >= 4);
    const echo = mayBeEcho && isEcho(words, spoken, careful);
    if (final) this.overlapped = false;
    const greeting = active && this.clips.some(clip => clip.state !== "done" && !clip.interruptible);
    if (echo || greeting) return false;
    if (active && (final || wordsOf(words).length >= 2)) {
      const heard = this.heard();
      this.stop();
      this.onInterrupt(heard);
    }
    if (final) this.askedAt = Date.now();
    return final;
  }

  close() {
    this.failed = true;
    this.cancel.abort();
    clearTimeout(this.watchdog);
    this.page?.close();
  }
}
