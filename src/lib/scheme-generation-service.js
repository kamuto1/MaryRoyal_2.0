'use strict';

const { authQuery, authQueryOne } = require('../db/connection');
const { generateSchemesForDesign } = require('./scheme-generator');
const { getCurrentSchoolYear } = require('./school-year');

/** DEC-056: persist the three generated schemes for an accepted design. */
async function persistGeneratedSchemes(options) {
  const { sourceId, tree, uploaderId, lessonsPerWeek, weeksPerTerm } = options;
  const source = await authQueryOne(`SELECT * FROM curriculum_sources WHERE id=$1`, [sourceId]);
  if (!source) throw new Error('Design not found.');

  const subject = (source.subject_id
    ? await authQueryOne(`SELECT id FROM subjects WHERE id=$1`, [source.subject_id])
    : null)
    || await authQueryOne(`SELECT id FROM subjects WHERE LOWER(name)=LOWER($1) LIMIT 1`, [source.subject])
    || await authQueryOne(`SELECT id FROM subjects WHERE LOWER(name) LIKE LOWER($1) LIMIT 1`, [`%${String(source.subject).split(' ')[0]}%`])
    || await authQueryOne(`SELECT id FROM subjects LIMIT 1`);
  const classRow = await authQueryOne(`SELECT id FROM classes WHERE grade=$1 ORDER BY name LIMIT 1`, [source.grade])
    || await authQueryOne(`SELECT id FROM classes ORDER BY grade, name LIMIT 1`);
  if (!subject || !classRow) throw new Error('No subject or class for the generated scheme.');

  const normalised = {
    strands: (tree.strands || []).map(strand => ({
      number: strand.number,
      title: strand.title,
      page_no: strand.page_no,
      appendix_resources: (strand.sub_strands || []).find(s => s.learning_resources)?.learning_resources || null,
      appendix_assessments: (strand.sub_strands || []).find(s => s.suggested_assessment)?.suggested_assessment || null,
      sub_strands: (strand.sub_strands || []).map(sub => ({
        number: sub.number,
        title: sub.title,
        page_no: sub.page_no,
        recommended_lessons: sub.recommended_lessons || Number(String(sub.title.match(/\((\d+) lessons?\)/)?.[1] || 0)) || 1,
        outcomes: (sub.outcomes || []).map(o => (typeof o === 'string' ? o : (o.text || o.item_text))).filter(Boolean),
        inquiry_questions: sub.key_inquiry_questions || [],
        experiences: sub.experiences || (sub.outcomes || []).map(o => (typeof o === 'string' ? o : (o.text || o.item_text))).filter(Boolean)
      }))
    }))
  };

  const schemes = generateSchemesForDesign({
    tree: normalised,
    lessonsPerWeek: lessonsPerWeek || source.lessons_per_week,
    weeksPerTerm
  });

  const created = [];
  for (const scheme of schemes) {
    const res = await authQueryOne(
      `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status, design_id, version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1) RETURNING id`,
      [uploaderId, subject.id, classRow.id, source.grade, scheme.term, source.year || getCurrentSchoolYear(),
        'pending_approval', sourceId]
    );
    const schemeId = res.id;
    created.push(schemeId);
    for (const week of scheme.weeks) {
      await authQuery(
        `INSERT INTO scheme_weeks
         (scheme_id, week_number, lesson_number, learning_outcomes, suggested_resources,
          activities, assessment, key_inquiry_questions, ai_drafted, columns_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [schemeId, week.Week, week.Lesson, week['Specific learning outcomes'],
          week['Learning resources'], week['Learning experiences'], week['Assessment methods'],
          week['Key inquiry questions'], false, JSON.stringify(week)]
      );
    }
  }
  await authQuery(`UPDATE curriculum_sources SET scheme_generated_at=NOW() WHERE id=$1`, [sourceId]);
  return created;
}

module.exports = { persistGeneratedSchemes };
