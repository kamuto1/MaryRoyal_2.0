const fs = require('fs');
const p = 'DECISIONS.md';
const lines = fs.readFileSync(p, 'utf8').split('\n');
const start = 190; // index of line 191
const end = 205;   // index after line 205 (blank before 035)
const block = lines.slice(start, end);
const rest = lines.slice(0, start).concat(lines.slice(end));
const anchor = rest.findIndex(l => l.startsWith('## DEC-035:'));
if (anchor < 0) throw new Error('anchor missing');
// Find end of DEC-035 block (Reason line + following blank).
let insert = rest.length;
for (let i = anchor; i < rest.length; i++) {
  if (rest[i].startsWith('- **Reason**:') && i > anchor) { insert = i + 1; break; }
}
const out = rest.slice(0, insert).concat([''], block).concat(rest.slice(insert));
fs.writeFileSync(p, out.join('\n'));
console.log('reordered');
