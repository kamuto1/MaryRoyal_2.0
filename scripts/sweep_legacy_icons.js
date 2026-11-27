/* One-off sweep: replace legacy text glyphs with Remix inline SVG icons. */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'src', 'views');
const pairs = [
  ['&larr; ', "{{ icon('arrow-left', 'b-icon', 13) }} "],
  ['&rarr;', "{{ icon('arrow-right', 'b-icon', 13) }}"],
  ['&times; ', "{{ icon('close', 'b-icon', 13) }} "],
  ["{{ '▲' if sortDir == 'ASC' else '▼' }}", "{{ icon('sort-asc' if sortDir == 'ASC' else 'sort-desc', 'b-icon', 11) }}"],
];

let changed = 0;
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(file); continue; }
    if (!file.endsWith('.njk')) continue;
    let text = fs.readFileSync(file, 'utf8');
    const before = text;
    for (const [find, replace] of pairs) text = text.split(find).join(replace);
    if (text !== before) { fs.writeFileSync(file, text); changed++; console.log(path.relative(root, file)); }
  }
})(root);
console.log(`Updated ${changed} view(s).`);
