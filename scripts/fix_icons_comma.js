const fs = require('fs');
const p = 'src/lib/icons.js';
let s = fs.readFileSync(p, 'utf8');
const from = "Z\"/>'\n  \"menu\":";
const to = "Z\"/>',\n  \"menu\":";
if (!s.includes(from)) throw new Error('anchor not found');
s = s.replace(from, to);
fs.writeFileSync(p, s);
console.log('fixed');
