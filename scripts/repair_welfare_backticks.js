const fs = require('fs');
const p = 'src/routes/welfare.js';
const lines = fs.readFileSync(p, 'utf8').split('\n');
let fixed = 0;
for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  if (!line.includes('res.redirect((req.session.user.role')) continue;
  const ticks = (line.match(/`/g) || []).length;
  if (ticks % 2 === 1) {
    const idx = line.lastIndexOf('));');
    lines[i] = line.slice(0, idx) + '`' + line.slice(idx);
    fixed++;
  }
}
fs.writeFileSync(p, lines.join('\n'));
console.log('repaired', fixed);
