import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { HEADERS, parseCurriculumCsv, serializeCurriculumCsv } = require('../../src/lib/curriculum-csv.js');
const { lessonSourceText } = require('../../src/lib/curriculum-import.js');

const headers = 'lesson_id,term,year,week,lesson_no,type,strand,sub_strand,outcomes,key_questions,competencies,values,learning_experiences,resources,assessment,source';
const validRow = 'G1-CRE-T1-W01-L1,1,2026,1,1,teaching,CREATION,God creates the world,"Learners identify, name and appreciate creation","What did God create?",Communication,Responsibility,"Discuss the story, then draw a scene","Bible, crayons","Learner explains one part","Grade 1 CRE scheme"';

describe('curriculum CSV parser', () => {
  it('parses the scheme shape and retains quoted commas', () => {
    const result = parseCurriculumCsv(`${headers}\r\n${validRow}\r\n`);
    expect(result).toMatchObject({ grade: 1, subjectCode: 'CRE', year: 2026 });
    expect(result.lessons).toHaveLength(1);
    expect(Object.keys(result.lessons[0])).toEqual(HEADERS);
    expect(result.lessons[0].outcomes).toBe('Learners identify, name and appreciate creation');
    expect(result.lessons[0].resources).toBe('Bible, crayons');
  });

  it('creates a blank template and round-trips complete grade CSV rows', () => {
    expect(serializeCurriculumCsv()).toContain('Lesson ID,Subject / learning area,Term,Academic year');
    expect(serializeCurriculumCsv().endsWith('\r\n')).toBe(true);
    const original = parseCurriculumCsv(`${headers}\n${validRow}`).lessons;
    const exported = parseCurriculumCsv(serializeCurriculumCsv(original));
    expect(exported.lessons).toHaveLength(1);
    expect(exported.lessons[0]).toMatchObject({
      lesson_id: original[0].lesson_id,
      strand: original[0].strand,
      outcomes: original[0].outcomes,
      resources: original[0].resources
    });
  });

  it('preserves every Week 1 lesson ID exactly as supplied', () => {
    const rows = [validRow];
    for (const lessonNo of [2, 3]) {
      rows.push(validRow
        .replace('W01-L1,1,2026,1,1,', `W01-L${lessonNo},1,2026,1,${lessonNo},`));
    }

    const result = parseCurriculumCsv(`${headers}\n${rows.join('\n')}`);
    expect(result.lessons.map(lesson => lesson.lesson_id)).toEqual([
      'G1-CRE-T1-W01-L1',
      'G1-CRE-T1-W01-L2',
      'G1-CRE-T1-W01-L3'
    ]);
  });

  it('groups a grade-wide file by subject and rejects a selected-grade mismatch', () => {
    const multiHeaders = 'lesson_id,subject,term,year,week,lesson_no,type,strand,sub_strand,outcomes,key_questions,competencies,values,learning_experiences,resources,assessment,source';
    const english = 'G1-ELA-T1-W01-L1,English Language Activities,1,2026,1,1,teaching,Communication,Listening,"Listen, respond and share",Question,Communication,Respect,Pair discussion,Picture cards,Oral response,Grade 1 curriculum';
    const math = 'G1-MATH-T1-W01-L1,Mathematics,1,2026,1,1,teaching,Numbers,Counting,"Count objects",Question,Problem solving,Patience,Count classroom objects,Counters,Teacher check,Grade 1 curriculum';
    const result = parseCurriculumCsv(`${multiHeaders}\n${english}\n${math}`, 1);

    expect(result.groups.map(group => group.subject)).toEqual([
      'English Language Activities',
      'Mathematics'
    ]);
    expect(result.groups.map(group => group.lessons.length)).toEqual([1, 1]);
    expect(result.groups[0].lessons[0].outcomes).toBe('Listen, respond and share');
    expect(() => parseCurriculumCsv(`${multiHeaders}\n${english}`, 2)).toThrow(/selected Grade 2/);
  });

  it('detects the grade and imports every subject group from a complete grade file', () => {
    const multiHeaders = 'lesson_id,subject,term,year,week,lesson_no,type,strand,sub_strand,outcomes,key_questions,competencies,values,learning_experiences,resources,assessment,source';
    const subjects = [
      ['ENGL', 'English Language Activities'],
      ['KISW', 'Kiswahili Language Activities'],
      ['IND', 'Indigenous Languages'],
      ['MATH', 'Mathematical Activities'],
      ['ENV', 'Environmental Activities'],
      ['CREA', 'Creative Activities'],
      ['CRE', 'Christian Religious Education Activities']
    ];
    const rows = subjects.map(([code, subject], index) =>
      `G2-${code}-T1-W01-L1,${subject},1,2026,1,1,teaching,Strand,Sub-strand,Outcome ${index + 1},Question,Competency,Value,Experience,Resource,Assessment,Source`
    );

    const result = parseCurriculumCsv(`${multiHeaders}\n${rows.join('\n')}`);

    expect(result.grade).toBe(2);
    expect(result.groups.map(group => group.subject)).toEqual(subjects.map(([, subject]) => subject));
    expect(result.groups.map(group => group.lessons.length)).toEqual(Array(7).fill(1));
  });

  it('supports escaped quotes and embedded line breaks', () => {
    const row = validRow.replace(
      '"Learners identify, name and appreciate creation"',
      '"Learners say ""God created""\n and reflect"'
    );
    const result = parseCurriculumCsv(`${headers}\n${row}`);
    expect(result.lessons[0].outcomes).toBe('Learners say "God created"\n and reflect');
  });

  it('includes every lesson field in the searchable source passage', () => {
    const lesson = parseCurriculumCsv(`${headers}\n${validRow}`).lessons[0];
    const passage = lessonSourceText(lesson);
    for (const value of [
      lesson.lesson_id, lesson.strand, lesson.sub_strand, lesson.outcomes,
      lesson.key_questions, lesson.competencies, lesson.values,
      lesson.learning_experiences, lesson.resources, lesson.assessment, lesson.source
    ]) {
      expect(passage).toContain(value);
    }
  });

  it('rejects duplicate IDs, malformed metadata, and missing columns', () => {
    expect(() => parseCurriculumCsv(`${headers}\n${validRow}\n${validRow}`)).toThrow(/Duplicate lesson_id/);
    expect(() => parseCurriculumCsv(`${headers}\n${validRow.replace(',1,2026,1,1,', ',2,2026,1,1,')}`)).toThrow(/does not match/);
    expect(() => parseCurriculumCsv(`${headers.replace(',source', '')}\n${validRow}`)).toThrow(/must contain these columns/);
  });
});
