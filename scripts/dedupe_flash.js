/* Centralise all flash messages in base.njk: remove simple inline duplicates. */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'src', 'views');
// Remove `{% if flash_x %} ... {% endif %}` blocks that contain no nested
// Nunjucks block tags. Base layout is the single toast renderer.
const pattern = /\{%\s*if\s+flash_(?:success|error)\s*%\}(?:(?!\{%\s*(?:if|for|macro|set|block)\b)[\s\S])*?\{%\s*endif\s*%\}/g;

let files = 0;
let blocks = 0;
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(full); continue; }
    if (!full.endsWith('.njk') || full.endsWith(path.join('layouts', 'base.njk'))) continue;
    let text = fs.readFileSync(full, 'utf8');
    const matches = text.match(pattern);
    if (!matches) continue;
    text = text.replace(pattern, '');
    fs.writeFileSync(full, text);
    files++;
    blocks += matches.length;
  }
})(root);
console.log(`Removed ${blocks} inline flash block(s) from ${files} view(s).`);
