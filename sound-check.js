// Runs in the browser during a call, and works out why Judy sounds the way she does.
// It measures the sound but never records it.
const SPEECH = [300, 3400]; // what an old phone line carries
const FULL = [4500, 7500];  // heard only when the sound is fuller than that
const TOP = [9000, 12000];  // missing when a voice was made or carried at 16 kHz
const QUIETEST_SPEECH_DB = -100;
const SPEECH_FRAMES_NEEDED = 40;
const WIDEST_GAP_DB = 45;
const DETAILED_FRAMES_NEEDED = 10;

function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

// Whether the fullest moments hold any sound in the higher band.
function reaches(gaps) {
  const sorted = [...gaps].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length * 0.1)] < WIDEST_GAP_DB;
}

// Soft speech has little fine detail, so count the moments that had some. Once there are
// enough, the answer stays the same for the rest of the call.
function hasDetail(gaps) {
  return gaps.filter(gap => gap < WIDEST_GAP_DB).length >= DETAILED_FRAMES_NEEDED;
}

export class SoundCheck {
  // Create this before the call starts, then call listen() once there is sound.
  constructor() {
    // The output's own rate drops when a Bluetooth headset switches to its call mode.
    const output = new AudioContext();
    this.outputRate = output.sampleRate;
    output.close();
    this.context = new AudioContext({ sampleRate: 48000, sinkId: { type: "none" } });
    this.context.resume();
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;
    this.analyser.minDecibels = -140;
    this.bins = new Float32Array(this.analyser.frequencyBinCount);
    this.gaps = [];
    this.topGaps = [];
    this.samples = [];
  }

  listen(stream) {
    if (this.source) return;
    this.source = this.context.createMediaStreamSource(stream);
    this.source.connect(this.analyser);
    this.timer = setInterval(() => this.measure(), 50);
  }

  band([from, to]) {
    const width = this.context.sampleRate / this.analyser.fftSize;
    return Math.max(-140, average(this.bins.subarray(Math.round(from / width), Math.round(to / width))));
  }

  measure() {
    this.analyser.getFloatFrequencyData(this.bins);
    const all = Math.max(this.band(SPEECH), this.band(FULL));
    if (all < QUIETEST_SPEECH_DB) return; // nobody is talking
    this.gaps.push(this.band(SPEECH) - this.band(FULL));
    this.topGaps.push(this.band(SPEECH) - this.band(TOP));
  }

  // Twilio's own once-a-second report on the connection.
  addSample({ codecName, mos, jitter, packetsLostFraction, bytesReceived }) {
    this.samples.push({ codecName, mos, jitter, lost: packetsLostFraction, kbps: bytesReceived * 8 / 1000 });
  }

  // "full", "phone", or null until there has been enough speech. "s" and "sh" sounds
  // carry the high part, so look at the fullest moments rather than the average.
  range() {
    if (this.gaps.length < SPEECH_FRAMES_NEEDED) return null;
    return reaches(this.gaps) ? "full" : "phone";
  }

  report() {
    const format = this.samples.at(-1)?.codecName?.toLowerCase();
    const range = this.range();
    const scores = this.samples.map(sample => sample.mos).filter(Number.isFinite);
    const mos = scores.length ? average(scores) : null;
    // Little is sent while Judy is silent, so look at the busiest seconds.
    const rates = this.samples.map(sample => sample.kbps).filter(Number.isFinite).sort((a, b) => b - a);
    const rate = rates.length ? rates[Math.floor(rates.length * 0.1)] : null;
    const poorConnection = mos !== null && mos < 3.5;
    const headset = this.outputRate <= 24000;
    let advice = "Let Judy talk for a few seconds to finish this check.";
    if (headset) advice = "Your headset seems to be in its lower-quality call mode. Try wired headphones or your computer's speakers.";
    else if (poorConnection) advice = "Your internet connection is making the sound rough. Try another network.";
    else if (format === "pcmu") advice = "This call is using the basic phone format. Refresh the page and call again.";
    else if (range === "phone") advice = "The sound reaching your browser is already limited to phone quality, so the limit is before this page.";
    else if (range === "full") advice = "Full sound is reaching your browser. Any roughness left is in the voice itself.";
    const lines = [
      `Format: ${format ? { opus: "Opus (fuller)", pcmu: "PCMU (basic phone)" }[format] ?? format : "not known yet"}`,
      `Range: ${{ full: "full", phone: "phone quality only" }[range] ?? "not measured yet"}`,
      `Finest detail: ${range === null ? "not measured yet" : hasDetail(this.topGaps) ? "present" : "missing so far"}`,
      `Data rate: ${rate === null ? "not measured yet" : `${Math.round(rate)} kbps`}`,
      `Connection: ${mos === null ? "not measured yet" : `${poorConnection ? "poor" : "good"} (${mos.toFixed(1)} out of 4.5)`}`,
      `Your sound output: ${this.outputRate / 1000} kHz`,
    ];
    return { format, range, mos, outputRate: this.outputRate, advice, lines };
  }

  stop() {
    clearInterval(this.timer);
    if (this.context.state !== "closed") this.context.close();
  }
}
