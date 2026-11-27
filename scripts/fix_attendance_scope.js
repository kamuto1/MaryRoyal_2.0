const fs = require('fs');
const p = 'src/routes/attendance.js';
let s = fs.readFileSync(p, 'utf8');
const from = 'WHERE c.class_teacher_id = $1 OR cs.teacher_id = $1';
if (!s.includes(from)) throw new Error('anchor not found');
s = s.replace(from, 'WHERE c.class_teacher_id = $1');
fs.writeFileSync(p, s);
console.log('scope updated');
