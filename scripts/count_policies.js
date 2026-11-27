const fs = require('fs');
const path = require('path');
const dir = 'supabase/migrations';
let all = [];
for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.sql')) continue;
  const s = fs.readFileSync(path.join(dir, f), 'utf8');
  for (const m of s.matchAll(/CREATE\s+POLICY\s+"?([a-zA-Z_][\w]*)"?/gi)) all.push(m[1]);
}
console.log('policies total', all.length, 'unique', new Set(all).size);
