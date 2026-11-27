import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseCurriculumMarkdown } = require('../../src/lib/curriculum-markdown.js');

const source = `# Grade 1 Curriculum

## Subject Register

### English Language Activities

#### G1-ENGL-T1-W01-L1

- **Subject ID:** \`ENGL\`
- **Subject:** English Language Activities
- **Term:** 1
- **Year:** 2026
- **Week:** 1
- **Lesson number:** 1
- **Lesson type:** teaching
- **Strand:** Listening and Speaking
- **Sub-strand:** Greetings

**Specific Learning Outcomes**
- **a.** use greetings in daily conversations

**Key Inquiry Questions**
- How do we greet people?

**Core Competencies**
Communication and collaboration.

**Values and Pertinent and Contemporary Issues**
Respect.

**Learning Experiences**
- greet peers in pairs,
- • practise greetings in different situations.

**Learning Resources**
Picture cards.

**Suggested Assessment**
Observation.

**Source:** Grade 1 English Curriculum, page 4
`;

describe('curriculum Markdown parser', () => {
  it('parses lessons and preserves each subject code and lesson content', () => {
    const result = parseCurriculumMarkdown(source, 1);
    expect(result.grade).toBe(1);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      subject: 'English Language Activities',
      subjectCode: 'ENGL',
      year: 2026
    });
    expect(result.groups[0].lessons[0]).toMatchObject({
      lesson_id: 'G1-ENGL-T1-W01-L1',
      subject_id: 'ENGL',
      outcomes: 'a. use greetings in daily conversations',
      learning_experiences: 'greet peers in pairs,\npractise greetings in different situations.',
      source: 'Grade 1 English Curriculum, page 4'
    });
  });

  it('rejects a subject ID that disagrees with the lesson ID', () => {
    expect(() => parseCurriculumMarkdown(
      source.replace('Subject ID:** `ENGL`', 'Subject ID:** `CRE`')
    )).toThrow(/inconsistent grade or subject identifiers/);
  });

  it('rejects an incorrect selected grade', () => {
    expect(() => parseCurriculumMarkdown(source, 2)).toThrow(/selected Grade 2/);
  });
});
