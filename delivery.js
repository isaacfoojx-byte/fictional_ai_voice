// Turns the directions in Judy's replies, such as [excited], into ones that ElevenLabs v4 follows.
// Its voices have no pitch or speed setting, so a direction starts every sentence. To change how
// Judy sounds all the time, change these words. "softly" makes a voice slower as well as quieter.
export const STYLES = {
  gentle: "softly, slightly higher-pitched",
  higher: "soft, bright, high-pitched voice",
  lively: "warm, clear voice, briskly",
  livelier: "warm, bright voice, fast",
};
const MOODS = {
  excited: "excited, high-pitched, squeaky",
  shaky: "voice cracking, holding back tears",
};
const SOUNDS = { giggles: "giggles", sighs: "sighs" };
const LONGEST_DIRECTION = 60;

// Her earlier replies hold the full direction, so recognise that as well as the short name.
function find(directions, name) {
  return Object.entries(directions).find(([short, full]) => name === short || name === full)?.[1];
}

export class Delivery {
  constructor({ plain = false, style = "gentle" } = {}) {
    this.plain = plain;
    this.normal = STYLES[style] ?? STYLES.gentle;
    this.waiting = "";          // a direction that hasn't finished arriving
    this.startsSentence = true;
    this.mood = null;
    this.before = " ";          // the last two characters spoken
  }

  // Takes the next piece of the reply and returns what to say now.
  add(piece) {
    let spoken = "";
    for (const character of piece.replaceAll("\u2026", "...").replaceAll("*", "")) {
      if (this.waiting) {
        this.waiting += character;
        if (character === "]") spoken += this.direction();
        else if (this.waiting.length > LONGEST_DIRECTION) spoken += this.end();
      } else if (character === "[") this.waiting = character;
      else spoken += this.speak(character);
    }
    return spoken;
  }

  // A direction that never closed was probably meant as words.
  end() {
    const words = this.waiting.slice(1);
    this.waiting = "";
    return [...words].map(character => this.speak(character)).join("");
  }

  direction() {
    const name = this.waiting.slice(1, -1).trim().toLowerCase();
    this.waiting = "";
    if (this.plain) return "";
    const sound = find(SOUNDS, name);
    if (sound) return `[${sound}] `;
    this.mood = find(MOODS, name) ?? this.mood;
    return "";
  }

  speak(character) {
    if (/\s/.test(character)) {
      // "..." is a pause inside a sentence, not the end of one.
      if (/[^.][.!?]$/.test(this.before)) this.startsSentence = true;
      const repeated = /\s$/.test(this.before);
      this.before = (this.before + character).slice(-2);
      return repeated ? "" : character;
    }
    this.before = (this.before + character).slice(-2);
    if (!this.startsSentence || this.plain) return character;
    const direction = this.mood ?? this.normal;
    this.startsSentence = false;
    this.mood = null;
    return `[${direction}] ${character}`;
  }
}

export function direct(text, style) {
  const delivery = new Delivery({ style });
  return delivery.add(text) + delivery.end();
}

export const withoutDirections = text => text.replace(/\[[^\]]*\]\s*/g, "");
