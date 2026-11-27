const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', 'src', 'views');
let changed = 0;
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(full); continue; }
    if (!full.endsWith('.njk')) continue;
    let s = fs.readFileSync(full, 'utf8');
    const before = s;
    s = s.replace(/<button([^>]*?)onclick="window\.print\(\)"([^>]*)>/g,
      '<button$1data-print onclick="window.print(); return false;"$2>');
    // A button that already has data-print does not need the inline handler.
    s = s.replace(/<button([^>]*?)data-print onclick="window\.print\(\); return false;"([^>]*)>/g,
      '<button$1data-print$2>');
    if (s !== before) { fs.writeFileSync(full, s); changed++; console.log(path.relative(root, full)); }
  }
})(root);
console.log('updated', changed, 'view(s)');
