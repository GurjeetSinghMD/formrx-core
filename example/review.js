"use strict";

const { validateSourceDocument, validateFieldMapping, assertMappingCoverage, assertPdfFieldLengths } = require("../lib/processing-integrity");
const { applyConfidenceGate } = require("../lib/chart-packet");

// Handwritten proposals stand in for model output. There is no model or upload.
const examples = [
  {
    title: "Training leave",
    sheet: "Leave request",
    lines: ["Training leave starts on June 4.", "Training lasts 4 hours weekly.", "Return to work on June 18.", "Room 12 is reserved."],
    fields: [
      { name: "Length", quote: "4 hours weekly", value: "8 hours weekly", fix: "4 hours weekly", why: "The draft doubles the hours. The number 8 does not appear in the quote." },
      { name: "Leave type", quote: "Training leave", value: "Training leave" },
      { name: "Return date", quote: "June 18", value: "June 18", why: "A return date needs a person’s decision even when the date matches the source." },
      { name: "Room", quote: "Room 12", value: "Room 12", confidence: 0.46, why: "The supplied confidence of 0.46 is below the rule’s 0.80 cutoff. The field stays blank." },
    ],
  },
  {
    title: "Equipment request",
    sheet: "Packing slip",
    lines: ["The packing list specifies a blue crate.", "Use the left loading bay.", "No extra labels requested.", "Total weight is 12 kg."],
    fields: [
      { name: "Container", quote: "blue crate", value: "Blue envelope", fix: "Blue crate", why: "The original rule accepts one shared word, “blue”. The extra exact-text check in this example catches the wrong container." },
      { name: "Location", quote: "left loading bay", value: "Right loading bay", why: "The draft reverses left and right. The side in the answer is absent from the quote." },
      { name: "Labels", quote: "extra labels", value: "Extra labels", why: "The quote leaves out “No”. The check also reads the words next to the quote." },
      { name: "Weight", quote: "12 kg", value: "12 kg" },
    ],
  },
];

function review(index = 0, corrected = false) {
  const sample = examples[index];
  const text = sample.lines.join("\n");
  const source = validateSourceDocument({ pages: [{ page: 1, text }] }, 1, "example", "memory");
  const fields = sample.fields.map(({ name }) => ({ name, type: "text", max_len: 24 }));
  const names = fields.map(field => field.name);
  const proposals = Object.fromEntries(sample.fields.map(field => [field.name, {
    value: corrected && field.fix ? field.fix : field.value,
    confidence: field.confidence ?? 0.96,
    review_status: "supported",
    evidence: [{ document_id: source.document_id, page: 1, quote: field.quote }],
  }]));
  const { mapping } = validateFieldMapping(proposals, names, [source]);
  assertMappingCoverage(mapping, names);
  applyConfidenceGate(mapping, fields);
  assertPdfFieldLengths(mapping, fields);
  return sample.fields.map(field => {
    const item = mapping[field.name];
    const citation = item.evidence[0];
    const supported = item.review_status === "supported" && !item.requires_clinician_decision && item.value != null;
    // Added for this example only. A partial word match cannot pass as an exact quote.
    const exact = supported && item.evidence.length === 1 &&
      citation.quote.toLowerCase() === String(item.value).toLowerCase();
    return {
      name: field.name, proposal: proposals[field.name].value,
      draft: exact ? item.value : null, citation,
      reason: exact ? "The draft matches the quoted words. A person still needs to check that they answer the right question." : field.why,
      originalStatus: item.review_status,
    };
  });
}

module.exports = { review, examples };
