import test from "node:test";
import assert from "node:assert/strict";
import { Delivery, direct, withoutDirections } from "../delivery.js";

const inPieces = (text, options) => {
  const delivery = new Delivery(options);
  return [...text].map(character => delivery.add(character)).join("") + delivery.end();
};

test("keeps every sentence soft, with pauses inside sentences", () => {
  assert.equal(direct("Oh… that hurts. I'm here."), "[softly, slightly higher-pitched] Oh... that hurts. [softly, slightly higher-pitched] I'm here.");
});

test("a mood lasts one sentence, however the reply is split up", () => {
  const reply = "[excited] Arnold found a dragon! [giggles] Sorry. [shaky] I... can't say.";
  const expected = "[excited, high-pitched, squeaky] Arnold found a dragon! [giggles] [softly, slightly higher-pitched] Sorry. [voice cracking, holding back tears] I... can't say.";
  assert.equal(direct(reply), expected);
  assert.equal(inPieces(reply), expected);
  assert.equal(direct(expected), expected);
});

test("never says an unknown or unfinished direction's brackets aloud", () => {
  assert.equal(direct("[gunshot] Hi *there*."), "[softly, slightly higher-pitched] Hi there.");
  assert.equal(direct("Hi [you"), "[softly, slightly higher-pitched] Hi you");
});

test("speaks plainly when asked to, and can remove directions", () => {
  assert.equal(inPieces("[shaky] I'm here. [sighs] Are you safe?", { plain: true }), "I'm here. Are you safe?");
  assert.equal(withoutDirections("[softly, slightly higher-pitched] Hi. [giggles] [softly, slightly higher-pitched] Sorry."), "Hi. Sorry.");
});
