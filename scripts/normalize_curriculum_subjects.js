#!/usr/bin/env node
/** Map locally extracted subject labels onto the school's subject register. */
require('dotenv').config({ path: '.env.local' });
const { authQuery } = require('../src/db/connection');

const ALIASES = [
  [/AGRICULTURE.*NUTRITION/i, 'Agriculture and Nutrition'],
  [/CREATIVE|ART(?:S)?(?:\s|$)|CREATIVE ACTIVITIES/i, 'Creative Arts & Sports'],
  [/^CRE\b|CRE DESIGN/i, 'CRE'],
  [/^ENGLISH|ENGLISH DESIGN/i, 'English'],
  [/INTEGRATED SCIENCE/i, 'Integrated Science'],
  [/^MATH|^MAT\b|MATHEMATICS/i, 'Mathematics'],
  [/KISWAHILI/i, 'Kiswahili'],
  [/SOCIAL STUDIES/i, 'Social Studies']
];

function canonical(subject) {
  for (const [pattern, name] of ALIASES) if (pattern.test(subject)) return name;
  return subject;
}

async function main() {
  const distinct = await authQuery('SELECT DISTINCT subject FROM curriculum_items');
  for (const row of distinct.rows) {
    const target = canonical(row.subject);
    if (target === row.subject) continue;
    await authQuery('UPDATE curriculum_items SET subject=$1 WHERE subject=$2', [target, row.subject]);
    await authQuery('UPDATE curriculum_chunks SET subject=$1 WHERE subject=$2', [target, row.subject]);
    await authQuery('UPDATE curriculum_sources SET subject=$1 WHERE subject=$2', [target, row.subject]);
    await authQuery('DELETE FROM curriculum_approvals WHERE subject=$1', [row.subject]);
    await authQuery(`
      INSERT INTO curriculum_approvals (grade, subject, approved_by, approved_at)
      SELECT DISTINCT grade, $1, approved_by, NOW() FROM curriculum_items
      WHERE subject=$1 AND approved_at IS NOT NULL
      ON CONFLICT (grade, subject) DO NOTHING`, [target]);
    console.log(`${row.subject} -> ${target}`);
  }
}

main().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
