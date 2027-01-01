import test from "node:test";
import assert from "node:assert/strict";
import { Delivery, direct, withoutDirections } from "../delivery.js";

const inPieces = (text, options) => {
  const delivery = new Delivery(options);
  return [...text].map(character => delivery.add(character)).join("") + delivery.end();
};

test("keeps every sentence slow and soft, with pauses inside sentences", () => {
  assert.equal(direct("Oh… that hurts. I'm here."), "[slowly, softly] Oh... that hurts. [slowly, softly] I'm here.");
});

test("a mood lasts one sentence, however the reply is split up", () => {
  const reply = "[excited] Arnold found a dragon! [giggles] Sorry. [shaky] I... can't say.";
  const expected = "[excited, high-pitched, squeaky] Arnold found a dragon! [giggles] [slowly, softly] Sorry. [slowly, voice cracking, holding back tears] I... can't say.";
  assert.equal(direct(reply), expected);
  assert.equal(inPieces(reply), expected);
  assert.equal(direct(expected), expected);
});

test("never says an unknown or unfinished direction's brackets aloud", () => {
  assert.equal(direct("[gunshot] Hi *there*."), "[slowly, softly] Hi there.");
  assert.equal(direct("Hi [you"), "[slowly, softly] Hi you");
});

test("speaks plainly when asked to, and can remove directions", () => {
  assert.equal(inPieces("[shaky] I'm here. [sighs] Are you safe?", { plain: true }), "I'm here. Are you safe?");
  assert.equal(withoutDirections("[slowly, softly] Hi. [giggles] [slowly, softly] Sorry."), "Hi. Sorry.");
});
