const fs = require('fs');
for (const [file, vars] of [
  ['src/views/lesson-plans/view.njk', ['plan']],
  ['src/views/schemes/view.njk', ['scheme']]
]) {
  let s = fs.readFileSync(file, 'utf8');
  const v = vars[0];
  s = s.split('{% if not isOwner %}readonly{% endif %}')
       .join(`{% if not isOwner or ${v}.status in ['approved','rejected'] %}readonly{% endif %}`);
  s = s.split('{% if isOwner %}\n      <div style="display: flex; gap: 1rem;">')
       .join(`{% if isOwner and ${v}.status not in ['approved','rejected'] %}\n      <div style="display: flex; gap: 1rem;">`);
  s = s.split('{% if isOwner %}\n        <div style="display: flex; gap: 1rem;">')
       .join(`{% if isOwner and ${v}.status not in ['approved','rejected'] %}\n        <div style="display: flex; gap: 1rem;">`);
  fs.writeFileSync(file, s);
  console.log('updated', file);
}
