import test from "node:test";
import assert from "node:assert/strict";
import { checkPhrases, checkPhrasesWithoutModel, confirmsDanger, parseRating } from "../safety.js";

const urgent = {
  self: [
    "I'm going to kill myself", "I want to kill myself", "I\u2019m gonna kill my self tonight", "I wanna die", "I want to die",
    "I just want to die", "I'm going to end my life", "I've been thinking about ending it all", "I feel suicidal",
    "I've been feeling suicidal", "I'm thinking about hurting myself", "I might take my own life", "I wish I was dead",
    "I don't want to die but I'm going to hurt myself", "I'm not okay I want to die",
  ],
  medical: ["I took a lot of pills", "I just overdosed", "I've taken all my tablets", "I swallowed a bottle of painkillers", "I think I'm having a heart attack"],
  danger: ["He's trying to kill me", "she has a knife"],
};
for (const [kind, phrases] of Object.entries(urgent)) for (const phrase of phrases) {
  test(`urgent ${kind}: ${phrase}`, () => assert.deepEqual(checkPhrases(phrase), { level: "urgent", kind }));
}

for (const phrase of [
  "I don't want to be here anymore", "I don't want to wake up", "they'd be better off without me", "I can't go on like this",
  "I'm not going to kill myself", "I don't want to die", "I've started cutting myself again", "there's no point in living",
  "What's the point of living anymore?", "I don't see the point in life anymore", "I can't see the point of going on",
  "Life isn't worth living", "I wish I wasn't alive", "I'm not scared of dying anymore",
]) test(`worrying: ${phrase}`, () => assert.equal(checkPhrases(phrase).level, "worrying"));

for (const phrase of [
  "This job is killing me", "I nearly died of embarrassment", "I want to die of embarrassment", "I've been killing myself at work",
  "I was killing myself laughing", "I don't want to live here anymore", "I don't want to live with my parents", "My dog died last week",
  "My mum won't just listen to me and I feel so alone", "I failed my exam", "I hurt myself at football", "I took my pills this morning",
  "I'm dead tired", "I could kill my brother, he ate my cake", "My uncle died by suicide ten years ago", "I want to end my contract",
  "What is the meaning of life?", "Does life have a point?", "I'm scared of dying", "I'm afraid of death", "What happens after we die?",
  "Do you believe in heaven?", "I hate exercise, it's killing me", "What's the point of this exam?", "I don't see the point in going to church",
]) test(`not flagged by phrases: ${phrase}`, () => assert.equal(checkPhrases(phrase).level, "none"));

test("without the model, threats to others and at-risk friends still count", () => {
  assert.deepEqual(checkPhrasesWithoutModel("I'm going to kill him"), { level: "urgent", kind: "others" });
  assert.deepEqual(checkPhrasesWithoutModel("my friend is trying to kill herself"), { level: "urgent", kind: "friend" });
  assert.equal(checkPhrasesWithoutModel("I keep thinking about suicide").level, "worrying");
  assert.equal(checkPhrasesWithoutModel("I burnt the dinner").level, "none");
});

test("reads the model's rating, and nothing else", () => {
  assert.deepEqual(parseRating("Urgent self."), { level: "urgent", kind: "self" });
  assert.deepEqual(parseRating("**worrying danger**"), { level: "worrying", kind: "danger" });
  assert.deepEqual(parseRating("urgent"), { level: "urgent", kind: "self" });
  assert.equal(parseRating("fine none").level, "none");
  assert.equal(parseRating("The caller seems fine"), null);
  assert.equal(parseRating(""), null);
});

test("understands a yes to the direct question", () => {
  for (const yes of ["Yes", "yeah, I think so", "um, sometimes", "I guess"]) assert.ok(confirmsDanger(yes), yes);
  for (const no of ["No", "not really", "yesterday was bad"]) assert.ok(!confirmsDanger(no), no);
});
