"use strict";

/** Chart packet schema + fail-closed gates. Shared by the worker and unit tests. */

const PACKET_VERSION = 1;
const LOW_CONFIDENCE = 0.8;
const REQUIRED_GAP_FIELDS = [
  "diagnosis.condition",
  "diagnosis.onset_date",
  "diagnosis.care_start_date",
  "treatments",
  "medications",
  "work.restrictions",
  "work.leave",
];

function asText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, " ").trim();
  return text || null;
}

function asBool(value) {
  if (value === true || value === false) return value;
  return null;
}

function citationsFor(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const citations = Object.create(null);
  for (const [path, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const cleaned = list.filter((item) => item && typeof item.document_id === "string" && Number.isInteger(item.page)
      && typeof item.quote === "string" && item.quote.replace(/\s+/g, " ").trim().length >= 3)
      .map((item) => ({ document_id: item.document_id, page: item.page, quote: String(item.quote).trim() }));
    if (cleaned.length) citations[path] = cleaned;
  }
  return citations;
}

function emptyPacket() {
  return {
    version: PACKET_VERSION,
    patient: { name: null, dob: null, mrn: null },
    diagnosis: { condition: null, icd10: null, onset_date: null, care_start_date: null },
    treatments: [],
    medications: [],
    work: { restrictions: [], leave: null, can_work: null, expected_return_date: null },
    gaps: [],
    conflicts: [],
    citations: {},
  };
}

function ensureGap(gaps, field, reason, detail) {
  if (gaps.some((gap) => gap.field === field)) return;
  gaps.push({ field, reason, detail: detail || null });
}

function factPresent(packet, field) {
  if (field === "diagnosis.condition") return Boolean(asText(packet.diagnosis.condition));
  if (field === "diagnosis.onset_date") return Boolean(asText(packet.diagnosis.onset_date));
  if (field === "diagnosis.care_start_date") return Boolean(asText(packet.diagnosis.care_start_date));
  if (field === "treatments") return packet.treatments.length > 0;
  if (field === "medications") return packet.medications.length > 0;
  if (field === "work.restrictions") return packet.work.restrictions.length > 0;
  if (field === "work.leave") return Boolean(asText(packet.work.leave));
  return false;
}

/** Normalize model JSON into a chart packet. Missing facts become explicit gaps. Never invents dates. */
function validateChartPacket(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Chart packet extraction returned invalid data.");
  }
  const packet = emptyPacket();
  const patient = raw.patient && typeof raw.patient === "object" ? raw.patient : {};
  packet.patient = {
    name: asText(patient.name),
    dob: asText(patient.dob || patient.date_of_birth),
    mrn: asText(patient.mrn),
  };
  const diagnosis = raw.diagnosis && typeof raw.diagnosis === "object" ? raw.diagnosis : {};
  packet.diagnosis = {
    condition: asText(diagnosis.condition || diagnosis.name),
    icd10: asText(diagnosis.icd10),
    onset_date: asText(diagnosis.onset_date),
    care_start_date: asText(diagnosis.care_start_date),
  };
  packet.treatments = Array.isArray(raw.treatments) ? raw.treatments.filter((item) => item && asText(item.name)).map((item) => ({
    name: asText(item.name), date: asText(item.date), details: asText(item.details),
  })) : [];
  packet.medications = Array.isArray(raw.medications) ? raw.medications.filter((item) => item && asText(item.name)).map((item) => ({
    name: asText(item.name), dose: asText(item.dose), frequency: asText(item.frequency),
  })) : [];
  const work = raw.work && typeof raw.work === "object" ? raw.work : {};
  packet.work = {
    restrictions: Array.isArray(work.restrictions) ? work.restrictions.map(asText).filter(Boolean) : [],
    leave: asText(work.leave),
    can_work: asBool(work.can_work),
    expected_return_date: asText(work.expected_return_date),
  };
  packet.conflicts = Array.isArray(raw.conflicts) ? raw.conflicts.filter((item) => item && typeof item.field === "string").map((item) => ({
    field: item.field, statements: Array.isArray(item.statements) ? item.statements.map(asText).filter(Boolean) : [],
  })) : [];
  packet.citations = citationsFor(raw.citations);
  packet.gaps = Array.isArray(raw.gaps) ? raw.gaps.filter((item) => item && typeof item.field === "string").map((item) => ({
    field: item.field,
    reason: ["not_found", "illegible", "conflicting"].includes(item.reason) ? item.reason : "not_found",
    detail: asText(item.detail),
  })) : [];
  packet.gaps = packet.gaps.filter((gap) => !(gap.reason === "not_found" && factPresent(packet, gap.field)));
  for (const field of REQUIRED_GAP_FIELDS) {
    if (!factPresent(packet, field)) ensureGap(packet.gaps, field, "not_found", "Not found in the uploaded chart note.");
  }
  if (packet.conflicts.length) {
    for (const conflict of packet.conflicts) ensureGap(packet.gaps, conflict.field, "conflicting", "Conflicting statements were retained.");
  }
  return packet;
}

function packetValueAt(packet, path) {
  const parts = String(path || "").split(".");
  let current = packet;
  for (const part of parts) {
    if (current == null || typeof current !== "object") return null;
    current = current[part];
  }
  if (Array.isArray(current)) return current.map((item) => (item && typeof item === "object" ? item.name || JSON.stringify(item) : item)).filter(Boolean).join("; ");
  return current == null ? null : current;
}

// Keep the page text separate from the model's packet. A packet is an
// assertion to validate, never a document from which to reconstruct evidence.
function verifyPacketCitations(packet, documents) {
  const { verifiedEvidence, isEvidenceConsistent } = require("./processing-integrity");
  const verified = Object.create(null);
  for (const [path, references] of Object.entries(packet.citations)) {
    const found = verifiedEvidence(references, documents);
    if (found.length && found.length === references.length) verified[path] = found;
  }
  packet.citations = verified;
  const check = (field, value, aliases = []) => {
    if (value == null) return null;
    const refs = [field, ...aliases].flatMap((key) => verified[key] || []);
    const conflict = packet.conflicts.some((item) => item.field === field || aliases.includes(item.field));
    if (!conflict && isEvidenceConsistent(value, refs, documents)) return value;
    ensureGap(packet.gaps, field, conflict ? "conflicting" : "not_found",
      "Fact withheld. Confirm it against the original chart.");
    return null;
  };
  for (const key of Object.keys(packet.diagnosis)) {
    packet.diagnosis[key] = check("diagnosis." + key, packet.diagnosis[key]);
  }
  for (const key of ["leave", "can_work", "expected_return_date"]) {
    packet.work[key] = check("work." + key, packet.work[key]);
  }
  packet.work.restrictions = packet.work.restrictions.map((value, i) =>
    check("work.restrictions[" + i + "]", value, ["work.restrictions"])).filter(Boolean);
  for (const group of ["treatments", "medications"]) {
    packet[group] = packet[group].map((item, i) => {
      const key = group + "[" + i + "]";
      const checked = {};
      for (const field of Object.keys(item)) {
        checked[field] = check(key + "." + field, item[field], [group + "." + i + "." + field, key, group]);
      }
      return checked;
    }).filter((item) => item.name);
  }
  return packet;
}

function isDecisionField(name, label) {
  const text = (String(name || "") + " " + String(label || "")).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^a-z0-9]+/gi, " ");
  return /return.{0,25}work|work.{0,20}(?:capacity|clearance|restrictions?)|expected.{0,20}(?:duration|recovery)|leave.{0,20}(?:frequency|duration)/i.test(text) ||
    /\b(?:prognosis|restrictions?|work (?:capacity|clearance|limitations?)|(?:can|able to|unable to|return to|cleared to) work|fitness for duty|return date|permanent|total disability|expected (?:recovery|duration)|(?:duration|frequency) of (?:the )?(?:leave|episodes?|absences?|incapacity)|(?:leave|episode|absence|incapacity) (?:duration|frequency)|intermittent leave|estimate)\b/i.test(text);
}

function looksLikeDateField(name, label) {
  return /date|onset|as\s*of|mm\/dd|dob|return/i.test(`${name || ""} ${label || ""}`);
}

function isAffirmativeCheckbox(value) {
  if (value === true) return true;
  const text = String(value ?? "").replace(/^\//, "").toLowerCase().trim();
  return ["true", "yes", "on", "checked", "1", "x"].includes(text);
}

/**
 * Fail closed: low confidence, missing evidence, or invented dates become blank review flags.
 * A checkbox is never silently checked.
 */
function applyConfidenceGate(mapping, fields = []) {
  const byName = new Map(fields.map((field) => [field.name, field]));
  for (const [name, answer] of Object.entries(mapping)) {
    const field = byName.get(name) || {};
    const confidence = typeof answer.model_confidence === "number" ? answer.model_confidence : null;
    const low = confidence != null ? confidence < LOW_CONFIDENCE : false;
    const checkbox = ["checkbox", "radio"].includes(field.type) || ["checkbox", "radio"].includes(answer.fieldType);
    const dateField = looksLikeDateField(name, field.label || answer.label);
    if (isDecisionField(name, field.label || answer.label) || answer.review_status === "conflicting") {
      answer.requires_clinician_decision = true;
      if (answer.review_status === "supported") answer.review_status = "clinician_needed";
    }
    if (low || answer.review_status === "missing" || answer.review_status === "conflicting") {
      if (checkbox && answer.value != null) {
        answer.reasoning = `${answer.reasoning || ""} Low confidence: left unchecked for clinician review.`.trim();
      }
      answer.value = null;
      if (answer.review_status === "supported") answer.review_status = "clinician_needed";
    }
    if (checkbox && answer.review_status !== "supported" && answer.value != null) {
      answer.value = null;
      answer.review_status = answer.review_status === "missing" ? "missing" : "clinician_needed";
      answer.reasoning = `${answer.reasoning || ""} Checkbox left unchecked until a clinician confirms.`.trim();
    }
    if (dateField && answer.value != null && answer.review_status !== "supported") {
      answer.value = null;
      answer.review_status = answer.review_status === "conflicting" ? "conflicting" : "clinician_needed";
      answer.reasoning = `${answer.reasoning || ""} Date left blank; it was not an explicit packet fact.`.trim();
    }
    if (low && answer.review_status === "supported") answer.review_status = "clinician_needed";
  }
  return mapping;
}

function isPacketDraft(clinical) {
  return Boolean(clinical?.chart_packet) && clinical.packet_status !== "confirmed";
}

module.exports = {
  PACKET_VERSION, LOW_CONFIDENCE, REQUIRED_GAP_FIELDS, emptyPacket, validateChartPacket,
  verifyPacketCitations, isDecisionField, packetValueAt, applyConfidenceGate, isPacketDraft, isAffirmativeCheckbox,
};
