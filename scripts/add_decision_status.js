const fs = require('fs');
const p = 'DECISIONS.md';
const lines = fs.readFileSync(p, 'utf8').split('\n');

const statuses = {
  'DEC-008': 'Active until the official PDF is supplied',
  'DEC-011': 'Owner decision required',
  'DEC-013': 'Owner decision required',
  'DEC-014': 'Owner decision required',
  'DEC-016': 'Owner decision required',
  'DEC-017': 'Superseded by DEC-040',
  'DEC-027': 'Superseded by DEC-040',
  'DEC-034': 'Superseded by DEC-039. The 2,064 items were approved by a script, not a named reviewer, so the approval was not real.',
  'DEC-037': 'Partly superseded by DEC-041',
  'DEC-038': 'Partly superseded by DEC-045, for the Deputy part only. The record_welfare privilege page is still active.'
};

const out = [];
let current = null;
let inserted = 0;
for (const line of lines) {
  const match = line.match(/^## (DEC-\d+):/);
  if (match) current = match[1];
  out.push(line);
  if (current && /^- \*\*Date\*\*:/.test(line)) {
    out.push(`- Status: ${statuses[current] || 'Active'}`);
    inserted++;
    current = null;
  }
}
fs.writeFileSync(p, out.join('\n'));
console.log(`Added ${inserted} status lines.`);
