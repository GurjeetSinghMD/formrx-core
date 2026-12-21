"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { examples, review } = require("../example/review");
const { validateFieldMapping, validateSourceDocument } = require("../lib/processing-integrity");
const { applyConfidenceGate } = require("../lib/chart-packet");

// name, original proposal, corrected proposal (if any), source text,
// original status, original draft value, original decision flag
const cases = [
  [
    ["Length", "8 hours weekly", "4 hours weekly", "4 hours weekly", "clinician_needed", null, true],
    ["Leave type", "Training leave", null, "Training leave", "supported", "Training leave", false],
    ["Return date", "June 18", null, "June 18", "clinician_needed", null, true],
    ["Room", "Room 12", null, "Room 12", "clinician_needed", null, false],
  ],
  [
    ["Container", "Blue envelope", "Blue crate", "blue crate", "supported", null, false],
    ["Location", "Right loading bay", null, "left loading bay", "clinician_needed", null, true],
    ["Labels", "Extra labels", null, "extra labels", "clinician_needed", null, true],
    ["Weight", "12 kg", null, "12 kg", "supported", "12 kg", false],
  ],
];

for (const [index, fields] of cases.entries()) {
  for (const corrected of [false, true]) {
    const title = examples[index].title;
    test(`${title}, ${corrected ? "corrected" : "original"}: verify every proposal, quote, decision and draft value`, () => {
      const text = examples[index].lines.join("\n");
      const rows = review(index, corrected);
      assert.deepEqual(rows.map(row => row.name), fields.map(([name]) => name));
      const doc = validateSourceDocument({ pages: [{ page: 1, text }] }, 1, "example", "memory");

      for (const [i, [name, initial, fix, quote, status, draft, decision]] of fields.entries()) {
        const changed = corrected && fix !== null;
        const row = rows[i];
        assert.equal(row.proposal, changed ? fix : initial, name);
        assert.equal(row.draft, changed ? fix : draft, name);
        assert.equal(row.originalStatus, changed ? "supported" : status, name);
        assert.ok(row.reason.trim(), name);
        const start = text.indexOf(quote);
        assert.ok(start >= 0, name);
        assert.equal(row.citation.document_id, "example");
        assert.equal(row.citation.page, 1);
        assert.equal(row.citation.start, start, name);
        assert.equal(row.citation.end, start + quote.length, name);
        assert.equal(row.citation.quote, quote, name);
        assert.equal(text.slice(row.citation.start, row.citation.end), quote, name);

        // The view exposes status. Check the underlying flag separately, since
        // a low-confidence blank and a mandatory decision share a status.
        const raw = { [name]: {
          value: row.proposal, confidence: name === "Room" ? 0.46 : 0.96,
          review_status: "supported", evidence: [{ document_id: "example", page: 1, quote }],
        } };
        const { mapping } = validateFieldMapping(raw, [name], [doc]);
        applyConfidenceGate(mapping, [{ name, type: "text" }]);
        assert.equal(mapping[name].review_status, row.originalStatus, name);
        assert.equal(mapping[name].requires_clinician_decision, changed ? false : decision, name);
        if (mapping[name].requires_clinician_decision) assert.equal(row.draft, null, name);
      }
    });
  }
}

test("the extra exact-text check catches the shared-word false positive", () => {
  const [before] = review(1);
  const [after] = review(1, true);
  assert.equal(before.originalStatus, "supported");
  assert.equal(before.draft, null);
  assert.match(before.reason, /shared word/i);
  assert.match(before.reason, /exact-text/i);
  assert.equal(after.draft, "Blue crate");
  assert.equal(after.draft.toLowerCase(), after.citation.quote);
  assert.match(after.reason, /person still needs to check/i);
});

test("each correction changes one field and can be undone without leaking state", () => {
  const initialExamples = structuredClone(examples);
  assert.deepEqual(review(), review(0, false));
  for (const index of [1, 0]) {
    const original = review(index);
    const corrected = review(index, true);
    assert.deepEqual(corrected.slice(1), original.slice(1));
    assert.deepEqual(corrected[0].citation, original[0].citation);
    assert.notEqual(corrected[0].draft, original[0].draft);
    const disposable = review(index, true);
    disposable[0].citation.quote = "Edited copy";
    disposable.pop();
    review(1 - index);
    assert.deepEqual(review(index, false), original);
    assert.deepEqual(review(index, true), corrected);
  }
  assert.deepEqual(examples, initialExamples);
});
