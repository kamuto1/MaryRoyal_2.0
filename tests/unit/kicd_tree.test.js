import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractPagesFromPdf,
  extractPagesWithPdfParse,
  extractKicdTree,
  pageFromText,
  normalize
} from '../../src/lib/kicd-extractor.js';

const fixture = JSON.parse(
  fs.readFileSync(path.resolve('tests/fixtures/kicd/grade4-agriculture.json'), 'utf8')
);
const pdfPath = path.resolve(fixture.source);

let pages;
let rawPages;
let tree;
beforeAll(async () => {
  const buffer = fs.readFileSync(pdfPath);
  pages = await extractPagesFromPdf(buffer);
  rawPages = await extractPagesWithPdfParse(buffer);
  tree = await extractKicdTree(pages, { grade: fixture.grade, subject: fixture.subject });
}, 60000);

describe('KICD tree — page header suppression', () => {
  it('never turns running headers, page titles or page numbers into strands/sub-strands', async () => {
    const header = 'KENYA INSTITUTE OF CURRICULUM DEVELOPMENT';
    const running = 'Strand Sub strand Specific learning outcomes';
    const synthetic = [10, 11, 12, 13].map((num, i) => ({
      num,
      text: [
        String(i + 1),
        header,
        running,
        '1.0: CONSERVATION OF RESOURCES',
        `${i + 1}.${i + 1} Real Sub Strand (7 lessons)`,
        'By the end of the sub strand, the learner should be able to:',
        'a) A genuine outcome'
      ].join('\n')
    }));

    const result = await extractKicdTree(synthetic, { useAI: false });
    const titles = result.strands.flatMap(strand => [
      strand.title,
      ...strand.sub_strands.map(sub => sub.title)
    ]);
    expect(titles).not.toContain(header);
    expect(titles).not.toContain(running);
    expect(titles.every(title => normalize(title) !== normalize(header))).toBe(true);
    expect(result.headers).toContain(normalize(header));
    expect(result.headers).toContain(normalize(running));
    // A bare capitalised line without a number is never a node.
    expect(await extractKicdTree([pageFromText(header + '\nAnother Capitalised Line\n1', 2)], { useAI: false }))
      .toMatchObject({ strands: [] });
  });
});

describe('KICD tree — Grade 4 Agriculture golden fixture', () => {
  it('extracts 4 strands and 12 sub-strands in source order with page numbers', () => {
    expect(tree.strands).toHaveLength(fixture.expected_strands);
    const subStrands = tree.strands.flatMap(strand => strand.sub_strands);
    expect(subStrands).toHaveLength(fixture.expected_sub_strands);

    fixture.strands.forEach((expected, index) => {
      const actual = tree.strands[index];
      expect(actual.number).toBe(expected.number);
      expect(actual.title).toBe(expected.title);
      expect(actual.page_no).toBe(expected.page_no);
      expect(actual.printed_page).toBe(expected.printed_page);
      expect(actual.page_range.printed_start).toBe(expected.printed_page);
      expected.sub_strands.forEach((expectedSub, subIndex) => {
        expect(actual.sub_strands[subIndex].number).toBe(expectedSub.number);
        expect(actual.sub_strands[subIndex].title).toBe(expectedSub.title);
        expect(actual.sub_strands[subIndex].page_no).toBe(expectedSub.page_no);
      });
    });
  });

  it('stores only source text that appears exactly on its recorded page', () => {
    const nodes = tree.strands.flatMap(strand => [
      strand,
      ...strand.sub_strands.flatMap(sub => [sub, ...sub.outcomes])
    ]);
    expect(nodes.length).toBeGreaterThan(40);
    for (const node of nodes) {
      expect(node.source_text).toBeTruthy();
      expect(pages[node.page_no - 1].text).toContain(node.source_text);
      // The same guarantee holds against the independent pdf-parse read.
      expect(rawPages[node.page_no - 1].text).toContain(node.source_text);
    }
  });

  it('DEC-044: extra fields are exact source lines in order on their stated page', () => {
    const fields = ['key_inquiry_questions', 'suggested_assessment', 'learning_resources'];
    const subStrands = tree.strands.flatMap(strand => strand.sub_strands);
    let checked = 0;
    for (const sub of subStrands) {
      for (const field of fields) {
        const lines = sub[field];
        expect(Array.isArray(lines)).toBe(true);
        if (!lines.length) continue;
        const pageNo = sub.extra_field_pages[field];
        const source = pages[pageNo - 1].text;
        let from = -1;
        for (const line of lines) {
          const at = source.indexOf(line, from + 1);
          expect(at, `${field} line "${line}" must appear on page ${pageNo}`).toBeGreaterThan(from);
          from = at;
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('KICD tree — AI label validation', () => {
  it('rejects and logs an AI label whose text is not present in the source block', async () => {
    const logs = [];
    let call = 0;
    const fakeAi = {
      isConfigured: () => true,
      extractCurriculum: async () => {
        call += 1;
        if (call !== 1) return null;
        return [{
          proposed_type: 'strand',
          proposed_text: 'Invented Strand',
          source_text: 'This sentence is not in any KICD document.',
          page_no: 10
        }];
      }
    };
    const result = await extractKicdTree(
      [{ num: 10, text: '1.0: CONSERVATION OF RESOURCES\n1.1 Soil Conservation (7 lessons)' }],
      { useAI: true, ai: fakeAi, log: (step, detail) => logs.push({ step, detail }) }
    );
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]).toMatchObject({
      reason: 'source_text_mismatch',
      proposed_text: 'Invented Strand',
      page_no: 10
    });
    expect(logs.some(entry => entry.step === 'rejected')).toBe(true);
    expect(result.strands[0].title).toBe('CONSERVATION OF RESOURCES');
  });

  it('flags a numerically disagreeing label for review without changing the text', async () => {
    const fakeAi = {
      isConfigured: () => true,
      extractCurriculum: async () => [{
        proposed_type: 'outcome',
        proposed_text: 'CONSERVATION OF RESOURCES',
        source_text: '1.0: CONSERVATION OF RESOURCES',
        page_no: 10
      }]
    };
    const result = await extractKicdTree(
      [{ num: 10, text: '1.0: CONSERVATION OF RESOURCES\n1.1 Soil Conservation (7 lessons)' }],
      { useAI: true, ai: fakeAi }
    );
    expect(result.strands[0].needs_review).toBe(true);
    expect(result.strands[0].method).toBe('ai');
    expect(result.strands[0].title).toBe('CONSERVATION OF RESOURCES');
  });
});
