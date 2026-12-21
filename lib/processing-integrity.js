"use strict";

// Pure validation helpers. Keep these independent of AWS so synthetic fixtures
// can exercise failure modes without creating a job or reading patient data.
const REVIEW_STATUSES = new Set(["supported", "missing", "conflicting", "clinician_needed"]);
const normalizedText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

function validateSourceDocument(parsed, pageCount, documentId, path) {
  if (parsed?.multiple_patients === true) throw new Error(`Source ${documentId} contains more than one patient. Separate the records before processing.`);
  if (!parsed || !Array.isArray(parsed.pages) || !Number.isInteger(pageCount) || pageCount < 1) {
    throw new Error(`Source ${documentId}: page extraction did not return a verifiable page list.`);
  }
  if (parsed.pages.length !== pageCount) {
    throw new Error(`Source ${documentId}: not every page was extracted. Please retry or upload a clearer PDF.`);
  }
  const pages = [];
  for (let page = 1; page <= pageCount; page++) {
    const matches = parsed.pages.filter((item) => item && item.page === page);
    if (matches.length !== 1 || typeof matches[0].text !== "string" ||
        (!normalizedText(matches[0].text) && matches[0].blank !== true) || matches[0].unreadable === true) {
      throw new Error(`Source ${documentId}, page ${page}: missing, duplicate, or unreadable text. Please upload a clearer PDF.`);
    }
    pages.push({ page, text: matches[0].text, blank: matches[0].blank === true });
  }
  if (!pages.some((item) => normalizedText(item.text))) {
    throw new Error(`Source ${documentId}: no readable clinical text was found.`);
  }
  return {
    document_id: documentId,
    path,
    page_count: pageCount,
    pages,
    patient: {
      name: typeof parsed.patient?.name === "string" ? parsed.patient.name : null,
      dob: typeof parsed.patient?.dob === "string" ? parsed.patient.dob :
        typeof parsed.patient?.date_of_birth === "string" ? parsed.patient.date_of_birth : null,
    },
    document_date: typeof parsed.document_date === "string" ? parsed.document_date : null,
  };
}

function sourceContext(documents) {
  return documents.map((document) => document.pages.map((page) =>
    `[DOCUMENT ${document.document_id}; PAGE ${page.page}; DOCUMENT DATE ${document.document_date || "not documented"}]\n${page.text}`
  ).join("\n\n")).join("\n\n");
}

function assertPatientIdentity(documents, entered, nameMatches, dobMatches) {
  const warnings = [];
  let referenceName = entered.name || null;
  let referenceDob = entered.dob || null;
  for (const document of documents) {
    const patient = document.patient || {};
    if (referenceName && patient.name && !nameMatches(referenceName, patient.name)) {
      throw new Error(`Patient identity mismatch in ${document.document_id}. Check that every uploaded record belongs to this patient before retrying.`);
    }
    if (referenceDob && patient.dob && !dobMatches(referenceDob, patient.dob)) {
      throw new Error(`Patient date of birth mismatch in ${document.document_id}. Check that every uploaded record belongs to this patient before retrying.`);
    }
    if (!patient.name || !patient.dob) warnings.push(`${document.document_id}: patient ${!patient.name ? "name" : "date of birth"} was not found; verify this source belongs to the patient.`);
    referenceName ||= patient.name;
    referenceDob ||= patient.dob;
  }
  return warnings;
}

// Public offsets are UTF-16 indices in the original page text. Match whitespace
// differences without accepting fragments inside another word, code or number.
function verifiedEvidence(references, documents) {
  if (!Array.isArray(references) || !Array.isArray(documents)) return [];
  const evidence = [];
  for (const reference of references) {
    if (!reference || typeof reference.document_id !== "string" || !Number.isInteger(reference.page) ||
        reference.page < 1 || typeof reference.quote !== "string" || normalizedText(reference.quote).length < 3) continue;
    const matches = documents.filter((item) => item?.document_id === reference.document_id);
    if (matches.length !== 1 || !Array.isArray(matches[0].pages)) continue;
    const document = matches[0];
    const pages = document.pages.filter((item) => item?.page === reference.page);
    if (pages.length !== 1 || pages[0].blank || typeof pages[0].text !== "string") continue;
    const text = pages[0].text;
    const quote = normalizedText(reference.quote);
    const normalized = normalizedText(text);
    const index = normalized.indexOf(quote);
    if (index < 0 || normalized.indexOf(quote, index + 1) >= 0) continue; // ambiguous location
    if ((/\w/.test(quote[0]) && /\w/.test(normalized[index - 1] || "")) ||
        (/\w/.test(quote.at(-1)) && /\w/.test(normalized[index + quote.length] || ""))) continue;
    // Compute offsets only after matching. Never interpret model text as a regex.
    let start = -1, end = -1, pos = 0;
    for (const token of text.matchAll(/\S+/g)) {
      const next = pos + token[0].length;
      if (start < 0 && index < next) start = token.index + index - pos;
      if (index + quote.length <= next) {
        end = token.index + index + quote.length - pos;
        break;
      }
      pos = next + 1;
    }
    if (start < 0 || end <= start || normalizedText(text.slice(start, end)) !== quote) continue;
    evidence.push({ document_id: reference.document_id, page: reference.page, quote: text.slice(start, end),
      start, end, document_sha256: document.sha256 || null });
  }
  return evidence;
}

const negation = /\b(?:no|never|not|without|denies|denied|deny|denying|negative for|absence of|absent|ruled out|cannot|unable to|(?:isn|wasn|doesn|didn|can|couldn|hasn|hadn|haven|won)[’']t)\b/i;
const qualifier = /\b(?:rule out|possible|possibly|suspect(?:ed)?|question of|family history of|uncertain|unconfirmed|unlikely)\b/i;
const contextBreak = /[.;!?]|\b(?:but|however|except)\b/i;
const trivialWord = /^(?:patient|the|with|has|that|and|for|from|its|clinical|documented|reports?|been|was|diagnosis|primary|secondary|course|due|during|now)$/;
function isEvidenceConsistent(value, evidence, documents) {
  if (!Array.isArray(evidence) || !evidence.length || value == null || !Array.isArray(documents)) return false;
  const answer = normalizedText(value);
  const negativeAnswer = value === false || /^(?:false|off|unchecked)$/i.test(answer) || negation.test(answer);
  for (const ref of evidence) {
    const page = documents.find((doc) => doc.document_id === ref.document_id)?.pages?.find((p) => p.page === ref.page);
    if (!page || !Number.isInteger(ref.start) || !Number.isInteger(ref.end) ||
        normalizedText(page.text.slice(ref.start, ref.end)) !== normalizedText(ref.quote)) return false;
    // Inspect adjacent words too, so a short quote cannot omit "denies" in
    // "patient denies pain". Ambiguity is a review item, never an inferred Yes.
    const before = page.text.slice(Math.max(0,ref.start - 150),ref.start).split(contextBreak).at(-1);
    const after = /[.;!?]\s*$/.test(ref.quote) ? "" : page.text.slice(ref.end, ref.end + 70).split(contextBreak)[0];
    const context = normalizedText(before + ref.quote + after);
    if (negation.test(context) !== negativeAnswer || negation.test(ref.quote) !== negativeAnswer) return false;
    if (qualifier.test(context) && (!qualifier.test(ref.quote) || !qualifier.test(answer))) return false;
  }
  const cited = evidence.map((r) => r.quote).join(" ").toLowerCase();
  const facts = (text) => normalizedText(text).toLowerCase()
    .replace(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, "$2/$3/$1")
    .replace(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/g, (_,m,d,y) => Number(m)+"/"+Number(d)+"/"+y)
    .match(/\b[a-z]\d{4}\b|\b[a-z]\d[0-9a-z](?:\.[\da-z]+)?\b|\b\d+(?:[./-]\d+)*\b/g) || [];
  const observed = new Set(facts(cited));
  if (facts(answer).some((token) => !observed.has(token))) return false;
  // A matching number alone does not support a different unit, rate, side,
  // or level of functional impairment. Keep these qualifiers paired.
  const qualifiers = text => (text.toLowerCase().match(/\b(?:left|right|bilateral|unilateral|partial|total|intermittent|continuous|permanent|temporary|unrestricted|restricted|increased|decreased|mild|moderate|severe|daily|weekly|monthly|annually|january|february|march|april|may|june|july|august|september|october|november|december)\b/g) || []);
  const observedQualifiers = new Set(qualifiers(cited));
  if (qualifiers(answer).some(word => !observedQualifiers.has(word))) return false;
  const measures = text => {
    const normalized = text.toLowerCase()
      .replace(/\b(?:minutes?|mins?)\b/g,"min").replace(/\b(?:hours?|hrs?)\b/g,"hr")
      .replace(/\b(?:pounds?|lbs?)\b/g,"lb").replace(/\b(days?|weeks?|months?|years?)\b/g,unit=>unit.replace(/s$/,""))
      .replace(/\bper\b/g,"/");
    return Array.from(normalized.matchAll(/\b(\d+(?:\.\d+)?)\s*(min|hr|day|week|month|year|lb|kg|g|mcg|mg|ml|cm|mm)\b|\/\s*(min|hr|day|week|month|year)\b|\b(\d+(?:\.\d+)?)\s*%/g),
      m => m[3] ? "/"+m[3] : m[4] ? m[4]+"%" : m[1]+m[2]);
  };
  const observedMeasures = new Set(measures(cited));
  if (measures(answer).some(unit => !observedMeasures.has(unit))) return false;
  // These lexical checks do not establish clinical entailment.
  const words = (answer.toLowerCase().match(/[a-z]{3,}/g) || []).filter((word) => !trivialWord.test(word));
  const sourceWords = new Set(cited.match(/[a-z]{3,}/g) || []);
  if (typeof value === "string" && words.length && !/^(yes|no|true|false|off|checked|unchecked)$/i.test(answer)
      && !words.some((word) => sourceWords.has(word))) return false;
  return true;
}

function typographicFieldKey(name) {
  return String(name)
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, " ");
}

function validateFieldMapping(raw, expectedNames, documents, profileFields = new Set()) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Field mapping must be a JSON object.");
  const expected = new Set(expectedNames);
  // Official PDFs (e.g. US DOL FMLA WH-380-E) embed smart apostrophes/dashes in /T
  // field names ("employee’s"), which models normalize to ASCII ("employee's") in JSON keys.
  // Remap uniquely matching typographic keys back to the PDF's canonical /T name.
  const byTypoKey = new Map();
  for (const exp of expected) {
    const tk = typographicFieldKey(exp);
    byTypoKey.set(tk, byTypoKey.has(tk) ? null : exp);
  }
  const normalizedRaw = Object.create(null);
  const unknown = [];
  for (const [key, val] of Object.entries(raw)) {
    if (expected.has(key)) {
      normalizedRaw[key] = val;
      continue;
    }
    const canonical = byTypoKey.get(typographicFieldKey(key));
    if (canonical && !Object.prototype.hasOwnProperty.call(raw, canonical) && !Object.prototype.hasOwnProperty.call(normalizedRaw, canonical)) {
      normalizedRaw[canonical] = val;
    } else {
      unknown.push(key);
    }
  }
  if (unknown.length) throw new Error("Field mapping included fields outside the requested page.");
  const mapping = Object.create(null);
  const missing = [];
  for (const name of expected) {
    if (!Object.prototype.hasOwnProperty.call(normalizedRaw, name)) { missing.push(name); continue; }
    const answer = normalizedRaw[name];
    if (!answer || typeof answer !== "object" || Array.isArray(answer) ||
        !Object.prototype.hasOwnProperty.call(answer, "value") || !REVIEW_STATUSES.has(answer.review_status)) {
      throw new Error("Each mapped field must include a value, review_status, and evidence list.");
    }
    if (answer.value !== null && !["string", "boolean", "number"].includes(typeof answer.value)) {
      throw new Error("Field mapping returned a non-scalar value.");
    }
    const evidence = verifiedEvidence(answer.evidence, documents);
    let value = answer.value === null || normalizedText(answer.value) === "" ? null : answer.value;
    if (typeof value === "number") value = String(value);
    let reviewStatus = answer.review_status;
    if (reviewStatus === "conflicting" || reviewStatus === "missing") value = null;
    // Keep profile exceptions strictly server-supplied. A model cannot opt a
    // field out of source validation by calling it a clinician decision.
    const rejected = value !== null && !profileFields.has(name) &&
      (!Array.isArray(answer.evidence) || evidence.length !== answer.evidence.length || !isEvidenceConsistent(value, evidence, documents));
    if (rejected) {
      value = null;
      reviewStatus = "clinician_needed";
    } else if (reviewStatus === "supported" && value === null) reviewStatus = "missing";
    if (answer.requires_clinician_decision === true && reviewStatus !== "conflicting") reviewStatus = "clinician_needed";
    mapping[name] = {
      value,
      // Legacy storage compatibility only; never a probability of correctness.
      confidence: 0,
      model_confidence: typeof answer.confidence === "number" ? answer.confidence : undefined,
      source: evidence.map((item) => `${item.document_id}, p.${item.page}`).join("; "),
      reasoning: rejected ? "Answer withheld. Check the original page and enter a clinician decision." : typeof answer.reasoning === "string" ? answer.reasoning : "Review against the original records.",
      review_status: reviewStatus,
      evidence,
      requires_clinician_decision: rejected || reviewStatus === "conflicting" || answer.requires_clinician_decision === true,
    };
  }
  return { mapping, missing };
}

function assertMappingCoverage(mapping, allFieldNames) {
  const missing = [...new Set(allFieldNames)].filter((name) => !Object.prototype.hasOwnProperty.call(mapping, name));
  if (missing.length) throw new Error(`Form processing incomplete: ${missing.length} field(s) were not processed. Retry the job; no completed form was produced.`);
}

function assertPdfFieldLengths(mapping, fields) {
  const exceeded = [];
  for (const field of fields) {
    const value = mapping[field.name]?.value;
    if (value === null || value === undefined || !Number.isInteger(field.max_len) || field.max_len < 0) continue;
    if (Array.from(String(value)).length > field.max_len) exceeded.push(`${field.name}: maximum ${field.max_len} characters`);
  }
  if (exceeded.length) {
    throw new Error(`PDF field length limits exceeded (${exceeded.join("; ")}). Return shorter factual answers preserving the supported meaning; never truncate or invent details.`);
  }
}

function assertPdfFill(result) {
  if (!result || result.success !== true || result.verified !== true || !result.pdf_base64 || result.skipped > 0 ||
      (Array.isArray(result.errors) && result.errors.length > 0)) {
    throw new Error("PDF field verification failed. No completed form was produced; retry or use a supported fillable form.");
  }
  const bytes = Buffer.from(result.pdf_base64, "base64");
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("PDF fill returned an invalid document.");
  return bytes;
}

function approvedScanPageMap(scan, template, templatePages, ownership) {
  const identity = (value) => typeof value === "string" ? value.replace(/\s+/g, "").toUpperCase() : "";
  if (!scan || !identity(scan.form_number) || !identity(scan.revision) ||
      identity(scan.form_number) !== identity(template?.form_number) || identity(scan.revision) !== identity(template?.revision)) {
    throw new Error("The scanned form version could not be matched to an approved template. Upload the matching fillable PDF.");
  }
  if (!Array.isArray(ownership) || !Array.isArray(scan.pages) || !scan.pages.length) {
    throw new Error("This scanned form needs a reviewed page ownership map. Upload a fillable PDF.");
  }
  let replaced = 0;
  const map = scan.pages.map((entry, index) => {
    if (!entry || entry.scan_page !== index + 1) throw new Error("Scanned page order could not be verified.");
    if (entry.blank === true) return null;
    if (!Number.isInteger(entry.form_page) || entry.form_page < 1 || entry.form_page > templatePages) {
      throw new Error("A scanned page has no readable printed page number. Upload a clearer scan or fillable PDF.");
    }
    const owners = new Set(ownership.filter((section) => Array.isArray(section.pages) && section.pages.map(Number).includes(entry.form_page)).map((section) => section.owner));
    if (owners.size !== 1) throw new Error("A scanned page has unknown or conflicting ownership. Upload a fillable PDF.");
    if (!owners.has("physician")) return null; // preserve the original page and any signatures
    if (entry.has_filled_content !== false) throw new Error("A physician page already contains information. Use the original fillable PDF so existing answers can be preserved.");
    replaced++;
    return { approved: true, page_number: entry.form_page };
  });
  if (!replaced) throw new Error("No blank physician pages were available to fill in this scan.");
  return map;
}

module.exports = { validateSourceDocument, sourceContext, assertPatientIdentity, verifiedEvidence, isEvidenceConsistent, validateFieldMapping, assertMappingCoverage, assertPdfFieldLengths, assertPdfFill, approvedScanPageMap };
