// What the Live tab says of a follow-up box that does not apply, and of the searches that chose nothing. A box that
// does not apply is in neither count.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fieldText, filledCount, leftCount } from "../src/features/application/liveText.ts";

const field = (status, note = null, reason = null) => ({
  label: "Field", required: false, status, note, source: null, answer: null, round: null, reason,
});

test("a follow-up box that does not apply is in neither count, and reads Not needed", () => {
  const fields = [
    field("filled"),
    field("left_for_you", "not_needed"),
    field("left_for_you", "choice"),
  ];
  assert.equal(filledCount(fields), "1 of 2 filled");
  assert.equal(leftCount(fields), 1);
  assert.equal(fieldText(fields[1], true), "Not needed");
});

test("the searches that chose nothing say why", () => {
  // The reason line under the field says the sentence, so the state does not repeat it.
  for (const note of ["no_match", "several_matches", "no_result_in_time", "school", "school_several"]) {
    const reason = "The reason line.";
    assert.equal(fieldText(field("left_for_you", note, reason), true), "Left for you", note);
  }
});

test("a search that chose nothing says why in its state when no reason line is sent", () => {
  // Before the check, in a second round, or in a fill that ends without a check, the API sends no reason line.
  assert.equal(
    fieldText(field("left_for_you", "school"), true),
    "Left for you: no school in the list has exactly your school's name",
  );
  assert.equal(
    fieldText(field("left_for_you", "no_match"), false),
    "Left for you: no search result is your city, region and country",
  );
});
