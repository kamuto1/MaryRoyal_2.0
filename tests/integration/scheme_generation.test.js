/** DEC-056: explicitly configured planning can create three pending schemes. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { authQuery, authQueryOne } from '../../src/db/connection';
import { persistGeneratedSchemes } from '../../src/lib/scheme-generation-service';

const ids = [];
let sourceId;

beforeAll(async () => {
  const subject = await authQueryOne(`SELECT id FROM subjects WHERE name ILIKE '%Agriculture%' LIMIT 1`)
    || await authQueryOne(`SELECT id FROM subjects LIMIT 1`);
  const uploader = await authQueryOne(`SELECT id FROM profiles WHERE username='dev'`);
  const source = await authQueryOne(
    `INSERT INTO curriculum_sources (grade, subject, subject_id, pdf_path, uploaded_by, uploaded_by_role,
       status, file_hash, source_type, lessons_per_week)
     VALUES (9,'Agriculture and Nutrition',$1,'/docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf',$2,'developer',
       'approved','test-hash-generation','official_kicd',4) RETURNING id`,
    [subject.id, uploader.id]
  );
  sourceId = source.id;
});

afterAll(async () => {
  if (sourceId) {
    await authQuery(`DELETE FROM scheme_weeks WHERE scheme_id IN (SELECT id FROM schemes WHERE design_id=$1)`, [sourceId]);
    await authQuery(`DELETE FROM schemes WHERE design_id=$1`, [sourceId]);
    await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [sourceId]);
  }
});

describe('Scheme generation with configured term allocation', () => {
  it('creates three pending schemes using the configured 10 teaching weeks', async () => {
    // Full Grade 9 verified tree: ten sub-strands, 120 lessons (PDF pp.10-29).
    const counts = [12, 11, 12, 14, 10, 14, 9, 12, 13, 13];
    const titles = [
      'Conserving animal feed: Hay', 'Conserving Leftover Foods', 'Integrated Farming',
      'Organic Gardening', 'Storage of Crop Produce', 'Cooking: Using Flour Mixtures',
      'Cleaning Waste Disposal Facilities', 'Disinfecting Clothing and Household Articles',
      'Grafting in Plants', 'Homemade Sun Dryer'
    ];
    const tree = { strands: [{
      number: '1.0', title: 'Conservation of Resources', page_no: 10,
      appendix_resources: ['Digital resources — p.25', 'Print materials — p.25', 'Cooking tools — p.25'],
      appendix_assessments: ['Observation — p.25', 'Written test — p.25', 'Projects — p.25'],
      sub_strands: counts.map((lessons, i) => ({
        number: `1.${i + 1}`, title: titles[i], page_no: 10 + i, recommended_lessons: lessons,
        outcomes: ['Keep the feed dry — p.10'], key_inquiry_questions: ['How do we store feed? — p.10'],
        learning_resources: ['Digital resources — p.25', 'Print materials — p.25', 'Cooking tools — p.25'],
        suggested_assessment: ['Observation — p.25', 'Written test — p.25', 'Projects — p.25'],
        experiences: ['Practise hay making — p.10']
      }))
    }] };
    const created = await persistGeneratedSchemes({
      sourceId, tree, lessonsPerWeek: 4, weeksPerTerm: 10,
      uploaderId: (await authQueryOne(`SELECT id FROM profiles WHERE username='dev'`)).id
    });
    expect(created).toHaveLength(3);
    const rows = (await authQuery(`SELECT term, status FROM schemes WHERE design_id=$1 ORDER BY term`, [sourceId])).rows;
    expect(rows.map(r => r.term)).toEqual([1, 2, 3]);
    expect(rows.every(r => r.status === 'pending_approval')).toBe(true);
    ids.push(...created);

    const weeks = (await authQuery(
      `SELECT columns_json FROM scheme_weeks WHERE scheme_id=$1 ORDER BY week_number, lesson_number`, [created[0]]
    )).rows;
    // Three terms must total exactly the curriculum's 120 lessons.
    const allWeeks = (await authQuery(
      `SELECT sw.id FROM scheme_weeks sw JOIN schemes s ON s.id=sw.scheme_id WHERE s.design_id=$1`, [sourceId]
    )).rows;
    expect(allWeeks).toHaveLength(120);
    expect(weeks.length).toBe(40);
    for (const key of ['Week', 'Lesson', 'Strand', 'Sub-strand', 'Specific learning outcomes',
      'Key inquiry questions', 'Learning experiences', 'Learning resources', 'Assessment methods', 'Reflection']) {
      expect(weeks[0].columns_json).toHaveProperty(key);
    }
    expect(weeks[0].columns_json['Specific learning outcomes']).toContain('p.10');
  });
});
