// Runs in the browser. Plays Judy's voice as it arrives from her server, without going through Twilio.
const WAKE_UP_MS = 75_000; // a free Render server can take a minute to wake

export class ClearSound {
  // Create this while handling a click, or the browser may refuse to play sound.
  constructor({ onChange = () => {} } = {}) {
    this.context = new AudioContext();
    this.context.resume();
    this.onChange = onChange;
    this.id = crypto.randomUUID();
    this.playing = new Set();
    this.freeAt = 0;
    this.round = 0;
    this.decoding = Promise.resolve();
    this.delays = [];
    this.problem = null;
  }

  // Resolves once Judy's server is ready to send sound here.
  open(url) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Judy's server isn't answering. Please try again in a minute.")), WAKE_UP_MS);
      this.socket = new WebSocket(url);
      this.socket.binaryType = "arraybuffer";
      this.socket.onopen = () => this.send({ type: "hello", id: this.id });
      this.socket.onclose = () => {
        clearTimeout(timer);
        reject(new Error("Judy's server doesn't have the clearer sound yet. Check that the latest version is live on Render."));
      };
      this.socket.onmessage = ({ data }) => {
        if (typeof data !== "string") return this.play(this.next, data);
        const message = JSON.parse(data);
        if (message.type === "ready") {
          clearTimeout(timer);
          resolve();
        } else if (message.type === "unavailable") {
          clearTimeout(timer);
          reject(new Error(message.reason));
        } else if (message.type === "clip") this.next = message.n;
        else if (message.type === "stop") this.stop();
        else if (message.type === "delay") this.delays.push(message.ms);
        else if (message.type === "fallback") {
          this.problem = message.reason;
          if (message.stop) this.stop();
        }
        this.onChange();
      };
    });
  }

  send(message) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  play(n, data) {
    const round = this.round;
    this.decoding = this.decoding.then(async () => {
      if (round !== this.round) return;
      try {
        const sound = await this.context.decodeAudioData(data);
        if (round !== this.round) return;
        const source = this.context.createBufferSource();
        source.buffer = sound;
        source.connect(this.context.destination);
        const at = Math.max(this.context.currentTime + 0.02, this.freeAt);
        this.freeAt = at + sound.duration;
        source.timer = setTimeout(() => this.send({ type: "started", n, ms: sound.duration * 1000 }), (at - this.context.currentTime) * 1000);
        source.onended = () => {
          this.playing.delete(source);
          if (round === this.round) this.send({ type: "done", n });
        };
        this.playing.add(source);
        source.start(at);
      } catch (error) {
        console.warn("Couldn't play Judy's voice:", error);
        this.send({ type: "broken" });
      }
    });
  }

  stop() {
    this.round++;
    this.freeAt = 0;
    for (const source of this.playing) {
      clearTimeout(source.timer);
      source.stop();
    }
    this.playing.clear();
  }

  lines() {
    const sorted = [...this.delays].sort((a, b) => a - b);
    const usual = sorted[Math.floor(sorted.length / 2)];
    return [
      `Judy's voice: ${this.problem ? `switched to Twilio, because ${this.problem}` : "straight from ElevenLabs"}`,
      `Usual wait before she replies: ${usual === undefined ? "not measured yet" : `${(usual / 1000).toFixed(1)} seconds`}`,
      `Your sound output: ${this.context.sampleRate / 1000} kHz`,
    ];
  }

  close() {
    this.stop();
    this.socket?.close();
    if (this.context.state !== "closed") this.context.close();
  }
}
