const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'src/public/css/style.css'), 'utf8');
const defined = new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));

const files = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (full.endsWith('.njk')) files.push(full);
  }
})(path.join(root, 'src/views'));

const used = new Map();
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(/class="([^"]+)"/g)) {
    for (const cls of match[1].split(/\s+/)) {
      if (!cls || /[{}%<>]/.test(cls)) continue;
      if (!used.has(cls)) used.set(cls, new Set());
      used.get(cls).add(path.relative(root, file));
    }
  }
}

const missing = [...used.keys()].filter((cls) => !defined.has(cls)).sort();
console.log(`CSS bytes: ${css.length}`);
console.log(`Classes used: ${used.size}, defined in CSS: ${defined.size}, missing: ${missing.length}`);
for (const cls of missing) {
  console.log(`  ${cls}  <- ${[...used.get(cls)].join(', ')}`);
}
