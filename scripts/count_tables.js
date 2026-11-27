const fs = require('fs');
const path = require('path');
const dir = 'supabase/migrations';
const names = [];
for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.sql')) continue;
  const s = fs.readFileSync(path.join(dir, f), 'utf8');
  for (const m of s.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z_][\w]*)"?/gi)) names.push(m[1]);
}
const unique = [...new Set(names)].sort();
console.log('tables', unique.length);
console.log(unique.join(', '));
