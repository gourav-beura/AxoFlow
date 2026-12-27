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
  assert.equal(fieldText(field("left_for_you", "no_match"), true), "Left for you: no search result is your city, region and country");
  assert.equal(fieldText(field("left_for_you", "school"), true), "Left for you: no school in the list has exactly your school's name");
  assert.equal(fieldText(field("left_for_you", "no_result_in_time"), true), "Left for you: the search gave no result in time");
});
