const fs = require('fs');
const p = 'tests/integration/marks_import.test.js';
let s = fs.readFileSync(p, 'utf8');
const start = s.indexOf("    const other = await authQueryOne(");
const endMarker = "expect(res.status).toBe(403);";
const end = s.indexOf(endMarker, start);
if (start < 0 || end < 0) throw new Error('anchor not found');
const replacement = `    const other = await authQueryOne(
      \`INSERT INTO classes (name, grade) VALUES ('Import Boundary Fixture', 9) RETURNING id\`
    );
    const res = await agent.post(\`/exams/\${exam.id}/import\`)
      .field('class_id', other.id).field('subject_id', assignment.subject_id);
    `;
s = s.slice(0, start) + replacement + s.slice(end);
fs.writeFileSync(p, s);
console.log('updated');
