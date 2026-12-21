"use strict";
const { review, examples } = require("./review");
const el = id => document.getElementById(id);
let index = 0;
let corrected = false;
function render() {
  const example = examples[index];
  const fields = review(index, corrected);
  const buttons = fields.map((item, i) => {
    const row = document.createElement("button");
    row.className = "row";
    [item.name, item.proposal, item.draft ?? "Blank"].forEach((value, column) => {
      const part = document.createElement(column === 0 ? "b" : "span");
      if (column === 2 && !item.draft) part.className = "hold";
      part.textContent = value;
      row.append(part);
    });
    row.onclick = () => inspect(i);
    return row;
  });
  function inspect(i) {
    buttons.forEach((row, j) => row.setAttribute("aria-pressed", String(i === j)));
    const item = fields[i];
    const { start, end } = item.citation;
    let offset = 0;
    el("lines").replaceChildren(...example.lines.map(line => {
      const p = document.createElement("p");
      if (start >= offset && end <= offset + line.length) {
        const mark = document.createElement("mark");
        mark.textContent = line.slice(start - offset, end - offset);
        p.append(line.slice(0, start - offset), mark, line.slice(end - offset));
      } else p.textContent = line;
      offset += line.length + 1;
      return p;
    }));
    el("label").textContent = item.name + (item.draft ? " · In draft" : " · Left blank");
    el("reason").textContent = item.reason;
  }
  el("sheet").textContent = example.sheet;
  el("count").textContent = fields.filter(item => !item.draft).length + " of " + fields.length + " left blank";
  el("rows").replaceChildren(...buttons);
  el("fix").textContent = corrected ? "Reset example" : "Try “" + example.fields[0].fix + "”";
  el("mode").textContent = corrected ? "Rechecked with correction" : "Original proposal";
  examples.forEach((_, j) => el("case" + j).setAttribute("aria-pressed", String(index === j)));
  inspect(0);
}
examples.forEach((_, j) => { el("case" + j).onclick = () => { index = j; corrected = false; render(); }; });
el("fix").onclick = () => { corrected = !corrected; render(); };
render();
