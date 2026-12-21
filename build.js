"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const read = name => fs.readFileSync(path.join(__dirname, name), "utf8").replace(/\r\n/g, "\n");
const scripts = [
  ["lib/processing-integrity.js", ["./processing-integrity", "../lib/processing-integrity"]],
  ["lib/chart-packet.js", ["../lib/chart-packet"]],
  ["example/review.js", ["./review"]],
  ["example/view.js", []],
];
const js = [
  '"use strict";',
  'const modules = Object.create(null);',
  'const require = key => modules[key];',
  ...scripts.map(([name, keys]) => [
    '(() => {',
    'const module = { exports: {} };',
    read(name),
    ...keys.map(k => "modules[" + JSON.stringify(k) + "] = module.exports;"),
    '})();'
  ].join("\n")),
].join("\n");
if (/<\/script/i.test(js)) throw new Error("Unexpected closing tag");
const hash = createHash("sha256").update(js).digest("base64");
const html = read("example/view.html").replace("DIGEST", hash).replace("/*SCRIPT*/", () => js);
fs.writeFileSync(path.join(__dirname, "formrx-core.html"), html);
