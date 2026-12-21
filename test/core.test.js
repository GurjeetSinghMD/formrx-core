"use strict";

// All inputs are fictional warehouse, equipment, and training records.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  validateSourceDocument, verifiedEvidence, validateFieldMapping,
  assertMappingCoverage, assertPdfFieldLengths, approvedScanPageMap,
} = require("../lib/processing-integrity");
const {
  validateChartPacket, verifyPacketCitations, applyConfidenceGate,
} = require("../lib/chart-packet");

function source(text) {
  return validateSourceDocument({ pages: [{ page: 1, text }] }, 1, "manifest", "memory");
}

function cite(quote, page = 1) {
  return { document_id: "manifest", page, quote };
}

function proposal(value, quote, overrides = {}) {
  return { value, review_status: "supported", evidence: [cite(quote)], ...overrides };
}

function assess(text, answer) {
  return validateFieldMapping({ item: answer }, ["item"], [source(text)]).mapping.item;
}

test("a marked blank page keeps its place when the input arrives out of order", () => {
  const pages = [{ page: 2, text: "", blank: true }, { page: 1, text: "Dock A" }];
  const doc = validateSourceDocument({ pages }, 2, "manifest", "memory");
  assert.deepEqual(doc.pages.map(p => [p.page, p.blank]), [[1, false], [2, true]]);
});

for (const [problem, lastPage] of [
  ["omitted", null],
  ["duplicated", { page: 1, text: "Dock B" }],
  ["unreadable", { page: 2, text: "Dock B", unreadable: true }],
  ["empty without a blank marker", { page: 2, text: "  " }],
]) {
  test(`an incomplete source is rejected when page two is ${problem}`, () => {
    const pages = [{ page: 1, text: "Dock A" }];
    if (lastPage) pages.push(lastPage);
    assert.throws(() => validateSourceDocument({ pages }, 2, "manifest", "memory"),
      /not every page|missing, duplicate, or unreadable/i);
  });
}

test("quote offsets point into the original text, including whitespace and Unicode", () => {
  const text = "📦  Label:  Box (A+B)\n  blue.  End";
  const [match] = verifiedEvidence([cite("Box (A+B) blue")], [source(text)]);
  assert.equal(match.start, text.indexOf("Box"));
  assert.equal(match.end, text.indexOf("."));
  assert.equal(match.quote, "Box (A+B)\n  blue");
  assert.equal(text.slice(match.start, match.end), match.quote);
});

test("a quote needs a unique document, page, and location", () => {
  const doc = source("Rack 8, rack 9");
  const quote = [cite("Rack 8")];
  assert.deepEqual(verifiedEvidence(quote, [doc, doc]), []);
  assert.deepEqual(verifiedEvidence([cite("Rack 8", 2)], [doc]), []);
  assert.deepEqual(verifiedEvidence(quote, [source("Rack 8 or Rack 8")]), []);
});

test("an embedded code fragment cannot stand in for the full model number", () => {
  const doc = source("Part AX2000B");
  assert.deepEqual(verifiedEvidence([cite("X2000"), cite("AX2000")], [doc]), []);
});

test("a supported proposal retains its source page and quote", () => {
  const result = assess("Gross weight 12 kg.", proposal("12 kg", "Gross weight 12 kg"));
  assert.equal(result.value, "12 kg");
  assert.equal(result.review_status, "supported");
  assert.equal(result.source, "manifest, p.1");
  assert.equal(result.evidence[0].quote, "Gross weight 12 kg");
});

for (const [reason, text, value, quote] of [
  ["a changed unit", "Weight 12 kg.", "12 lb", "Weight 12 kg"],
  ["a changed rate", "Training 4 hours per week.", "4 hours per day", "Training 4 hours per week"],
  ["a changed side", "Left panel open.", "Right panel open", "Left panel open"],
  ["an omitted negation", "No spare cables.", "spare cables", "spare cables"],
  ["an omitted qualifier", "Possible transit delay.", "transit delay", "transit delay"],
  ["a different date", "Pickup 7/2/2030.", "7/3/2030", "Pickup 7/2/2030"],
]) {
  test(`the proposal is withheld for ${reason}`, () => {
    const result = assess(text, proposal(value, quote));
    assert.equal(result.value, null);
    assert.equal(result.review_status, "clinician_needed");
    assert.equal(result.requires_clinician_decision, true);
  });
}

test("one real quote does not rescue an additional nonexistent citation", () => {
  const result = assess("Blue crate", proposal("Blue crate", "Blue crate", {
    evidence: [cite("Blue crate"), cite("Blue crate", 2)],
  }));
  assert.equal(result.value, null);
  assert.equal(result.evidence.length, 1);
});

test("limit: lexical overlap alone can accept a wrong description", () => {
  // This counterexample explains why a person still needs to check the draft.
  const result = assess("Blue crate", proposal("Blue envelope", "Blue crate"));
  assert.equal(result.review_status, "supported");
  assert.equal(result.value, "Blue envelope");
});

test("a missing checkbox answer stays blank even when the proposal says false", () => {
  const result = assess("Packing checklist", { value: false, review_status: "missing", evidence: [] });
  assert.equal(result.value, null);
  assert.equal(result.review_status, "missing");
});

test("a conflicting answer is withheld and marked for a decision", () => {
  const result = assess("Gate A or Gate B", proposal("Gate A", "Gate A", { review_status: "conflicting" }));
  assert.equal(result.value, null);
  assert.equal(result.review_status, "conflicting");
  assert.equal(result.requires_clinician_decision, true);
});

test("unexpected fields are rejected and omitted fields fail the coverage check", () => {
  const raw = { gate: proposal("Gate A", "Gate A") };
  const docs = [source("Gate A")];
  assert.throws(() => validateFieldMapping(raw, ["weight"], docs), /outside the requested page/);
  const names = ["gate", "weight"];
  const { mapping, missing } = validateFieldMapping(raw, names, docs);
  assert.deepEqual(missing, ["weight"]);
  assert.throws(() => assertMappingCoverage(mapping, names), /1 field\(s\)/);
});

test("a typographic alias is usable only when it identifies exactly one field", () => {
  const raw = { "Loader's bay": proposal("Bay C", "Bay C") };
  const docs = [source("Bay C")];
  const canonical = "Loader’s bay";
  const { mapping } = validateFieldMapping(raw, [canonical], docs);
  assert.equal(mapping[canonical].value, "Bay C");
  assert.throws(() => validateFieldMapping(raw, [canonical, "Loader‘s bay"], docs), /outside/);
});

test("length limits count Unicode code points and reject overflow without truncation", () => {
  const mapping = { mark: { value: "📦A" } };
  assert.doesNotThrow(() => assertPdfFieldLengths(mapping, [{ name: "mark", max_len: 2 }]));
  assert.throws(() => assertPdfFieldLengths(mapping, [{ name: "mark", max_len: 1 }]), /maximum 1/);
  assert.equal(mapping.mark.value, "📦A");
});

test("a low-confidence checkbox is cleared in place, even with a verified quote", () => {
  const item = assess("Seal intact", proposal(true, "Seal intact", { confidence: 0.79 }));
  assert.equal(item.value, true);
  applyConfidenceGate({ item }, [{ name: "item", type: "checkbox" }]);
  assert.equal(item.value, null);
  assert.equal(item.review_status, "clinician_needed");
});

test("a proposed return-to-work approval needs a decision even at high confidence", () => {
  const item = assess("Training completed", proposal(true, "Training completed", { confidence: 1 }));
  applyConfidenceGate({ item }, [{ name: "item", label: "Return to work", type: "radio" }]);
  assert.equal(item.requires_clinician_decision, true);
  assert.equal(item.value, null);
});

test("limit: a text draft may still contain a value awaiting human review", () => {
  const item = assess("Gate A", proposal("Gate A", "Gate A", { requires_clinician_decision: true }));
  applyConfidenceGate({ item }, [{ name: "item", type: "text" }]);
  assert.equal(item.value, "Gate A");
  assert.equal(item.review_status, "clinician_needed");
  assert.equal(item.requires_clinician_decision, true);
});

test("packet normalization and source verification are separate steps", () => {
  const packet = validateChartPacket({
    work: { leave: "Training leave", expected_return_date: "2030-06-12" },
    citations: { "work.leave": [cite("Training leave")] },
  });
  assert.equal(packet.work.expected_return_date, "2030-06-12");
  verifyPacketCitations(packet, [source("Training leave")]);
  assert.equal(packet.work.leave, "Training leave");
  assert.equal(packet.work.expected_return_date, null);
  assert.ok(packet.gaps.some(g => g.field === "work.expected_return_date" && g.reason === "not_found"));
});

test("packet conflicts override a matching citation", () => {
  const packet = validateChartPacket({
    work: { leave: "Training leave" },
    citations: { "work.leave": [cite("Training leave")] },
    conflicts: [{ field: "work.leave", statements: ["Training leave", "Shift coverage"] }],
  });
  verifyPacketCitations(packet, [source("Training leave")]);
  assert.equal(packet.work.leave, null);
  assert.ok(packet.gaps.some(g => g.field === "work.leave" && g.reason === "conflicting"));
});

test("a template can replace only a verified empty page for the designated role", () => {
  const template = { form_number: "TRAIN-8", revision: "B" };
  const pages = [
    { scan_page: 1, form_page: 1, has_filled_content: true },
    { scan_page: 2, form_page: 2, has_filled_content: false },
  ];
  const roles = [{ owner: "trainee", pages: [1] }, { owner: "physician", pages: [2] }];
  const map = scan => approvedScanPageMap(scan, template, 2, roles);
  assert.deepEqual(map({ ...template, pages }), [null, { approved: true, page_number: 2 }]);
  assert.throws(() => map({ ...template, pages, revision: "A" }), /version/);
  pages[1].has_filled_content = true;
  assert.throws(() => map({ ...template, pages }), /already contains information/);
});
