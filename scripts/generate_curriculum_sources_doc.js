const fs = require('fs');
const path = require('path');

const dir = path.resolve('docs/kicd');
const files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.pdf')).sort();

const gradeOf = (name) => {
  const m = name.match(/\b(?:GRADE|GD|FG)\s*[\s._-]*(\d+)\b/i);
  if (m) return Number(m[1]);
  if (/PP1/i.test(name)) return 0;
  if (/Volume-1/i.test(name)) return 0;
  return 0;
};

const areaOf = (name) => name
  .replace(/\.pdf$/i, '')
  .replace(/[._]+/g, ' ')
  .replace(/\b(?:GRADE|GD|FG)\s*[\s._-]*\d+\b/gi, '')
  .replace(/\bTERM\s*\d+\b/gi, '')
  .replace(/\bDesign(?:\s+Formatted)?\b/gi, '')
  .replace(/\bFormatted\b/gi, '')
  .replace(/\bApril\s*2024\b/gi, '')
  .replace(/\b26\s*6\s*2024\b/g, '')
  .replace(/\bSeptember\s*2017\b/gi, '')
  .replace(/\d{1,2}-\d{1,2}-\d{4}/g, '')
  .replace(/[-]+/g, ' ')
  .replace(/\s+/g, ' ')
  .replace(/^[\s-]+|[\s-]+$/g, '')
  .trim() || name;

const subjectMap = [
  [/AGRICULTURE|NUTRITION/i, 'Agriculture'],
  [/CREATIVE|ART|CREATIVE ACTIVITIES/i, 'Creative Arts'],
  [/^CRE\b|\bCRE\b|CHRISTIAN RELIGIOUS/i, 'CRE'],
  [/ENGLISH/i, 'English'],
  [/KISWAHILI/i, 'Kiswahili'],
  [/MATH|MAT\b/i, 'Mathematics'],
  [/INTEGRATED SCIENCE/i, 'Science'],
  [/SOCIAL STUDIES/i, 'Social Studies']
];
const mapped = (area) => {
  for (const [re, subject] of subjectMap) if (re.test(area)) return subject;
  return null;
};

const rows = files.map(file => {
  const grade = gradeOf(file);
  const area = areaOf(file);
  const subject = mapped(area);
  return { file, grade, area, subject };
});

const grades = ['PP1 (0)', 1, 2, 3, 4, 5, 6, 7, 8, 9];
const lines = [];
lines.push('# Curriculum Sources — local KICD PDFs only');
lines.push('');
lines.push('Generated from `docs/kicd/`. No external source was contacted. A script never approves an item (DEC-039); all populated items start Pending and are verified by the Head Teacher.');
lines.push('');
lines.push(`## Every local PDF (${files.length} files)`);
lines.push('');
lines.push('| File | Grade | Learning area (from filename) | Mapped school subject |');
lines.push('|---|---|---|---|');
for (const r of rows) lines.push(`| \`${r.file}\` | ${r.grade === 0 ? 'PP1/reference' : r.grade} | ${r.area} | ${r.subject || '**unmapped**'} |`);
lines.push('');
lines.push('## Subject register mapping');
lines.push('');
lines.push('| Learning area | School subject register |');
lines.push('|---|---|');
lines.push('| Agriculture and Nutrition | Agriculture |');
lines.push('| Creative Arts & Sports / Creative Activities | Creative Arts |');
lines.push('| Christian Religious Education (CRE) | CRE |');
lines.push('| English | English |');
lines.push('| Kiswahili | Kiswahili |');
lines.push('| Mathematics | Mathematics |');
lines.push('| Integrated Science | Science |');
lines.push('| Social Studies | Social Studies |');
lines.push('');
lines.push('Unmapped learning areas (recorded, never invented): Environmental Activities, Pre-Technical Studies, PP1 general curriculum design, Volume 1 reference designs, and Art (Grade 6 term 3). No matching subject exists in `subjects`; these stay Pending and unverified.');
lines.push('');
lines.push('## Coverage by grade');
lines.push('');
lines.push('| Grade | Learning areas with a local PDF | Learning areas with no local PDF |');
lines.push('|---|---|---|');
for (const g of grades) {
  const key = typeof g === 'string' ? 0 : g;
  const have = rows.filter(r => r.grade === key).map(r => r.subject || r.area);
  const expected = ['Agriculture', 'Creative Arts', 'CRE', 'English', 'Kiswahili', 'Mathematics', 'Science', 'Social Studies'];
  const missing = expected.filter(s => !have.includes(s));
  lines.push(`| ${g} | ${[...new Set(have)].join(', ') || 'none'} | ${missing.join(', ') || 'none'} |`);
}
lines.push('');
lines.push('## Rules');
lines.push('');
lines.push('- Ingestion uses the DEC-044 page-aware parser; every item keeps the exact source text and its source page.');
lines.push('- Running headers, page numbers and table-of-contents lines never become strands or sub-strands.');
lines.push('- Every populated item is Pending. Approval requires a named Head Teacher or Developer with `approval_origin=\'human\'`.');
lines.push('- Missing official PDFs are recorded above and are **owner to supply**; nothing is fetched.');

fs.writeFileSync(path.resolve('docs/CURRICULUM_SOURCES.md'), lines.join('\n') + '\n');
console.log(`Wrote docs/CURRICULUM_SOURCES.md for ${files.length} PDFs.`);
