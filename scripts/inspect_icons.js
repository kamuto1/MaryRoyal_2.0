const fs = require('fs');
const s = fs.readFileSync('src/lib/icons.js', 'utf8');
const i = s.indexOf('"menu"');
console.log(JSON.stringify(s.slice(i - 60, i + 20)));
