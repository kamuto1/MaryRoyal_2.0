const fs = require('fs');
const p = 'src/routes/welfare.js';
const lines = fs.readFileSync(p, 'utf8').split('\n');
const marker = "res.redirect(`(req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?";
let fixed = 0;
for (let i = 0; i < lines.length; i++) {
  if (!lines[i].includes(marker)) continue;
  let line = lines[i].replace(marker, "res.redirect((req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?");
  const tail = '));';
  const idx = line.lastIndexOf('`));');
  if (idx >= 0) line = line.slice(0, idx) + '));' + line.slice(idx + 4);
  lines[i] = line;
  fixed++;
}
fs.writeFileSync(p, lines.join('\n'));
console.log('repaired', fixed);
