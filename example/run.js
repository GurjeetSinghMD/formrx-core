"use strict";
const { examples, review } = require("./review");

for (const [index, sample] of examples.entries()) {
  console.log("\n" + sample.title + " · synthetic example");
  for (const field of review(index)) {
    console.log(field.name + " | proposed " + field.proposal + " | draft " + (field.draft ?? "[blank]"));
    console.log("  p. " + field.citation.page + " “" + field.citation.quote + "” — " + field.reason);
  }
}
