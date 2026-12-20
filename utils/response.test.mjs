import test from "node:test";
import assert from "node:assert/strict";
import { validResponse } from "./response.mjs";
const base = { feedback: "Explain the base case.", correct_answer: "Return 1 at n = 0." };
for (const rating of [0, "1/10", "9.5 / 10", 10]) {
  test("accept rating " + rating, () => assert.ok(validResponse("feedback", { ...base, rating })));
}
for (const rating of [false, null, -1, "1/5", "11/10", "NaN", {}, ""]) {
  test("reject " + JSON.stringify(rating), () => assert.equal(validResponse("feedback", { ...base, rating }), false));
}
test("missing or empty fields", () => {
  assert.equal(validResponse("feedback", { rating: 5 }), false);
  assert.equal(validResponse("feedback", { ...base, rating: 5, feedback: "  " }), false);
});
test("enforce question shape and count", () => {
  const q = {questions: [{question: "What is 0!?", answer: "1"}]};
  assert.ok(validResponse("questions", q, 1));
  assert.equal(validResponse("questions", q, 2), false);
  assert.equal(validResponse("questions", {questions:[null]}, 1), false);
});
