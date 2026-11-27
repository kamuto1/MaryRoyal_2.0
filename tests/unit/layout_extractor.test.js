/** DEC-061 stages 1-6 against hand-built golden fixtures from local PDFs. */
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractPagesFromPdf } from '../../src/lib/kicd-extractor';
import {
  joinLinesAndCells, removeRunningHeadersAndToc, recogniseSubStrands,
  reconcileNames, structuralChecks, extractLayoutTree
} from '../../src/lib/layout-extractor';

const G9 = path.resolve('docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf');
const G4 = path.resolve('docs/kicd/GRADE-4-AGRICULTURE-NUTRITION.pdf');
const G8 = path.resolve('docs/kicd/GRADE 8 CREATIVE ARTS _ SPORTS.pdf');
const g9Fixture = JSON.parse(fs.readFileSync(path.resolve('tests/fixtures/kicd/grade9-agriculture.json'), 'utf8'));
const g8Fixture = JSON.parse(fs.readFileSync(path.resolve('tests/fixtures/kicd/grade8-creative-arts.json'), 'utf8'));

let g9Pages, g4Pages, g8Pages, g9Tree;

beforeAll(async () => {
  g9Pages = await extractPagesFromPdf(fs.readFileSync(G9));
  g4Pages = await extractPagesFromPdf(fs.readFileSync(G4));
  g8Pages = await extractPagesFromPdf(fs.readFileSync(G8));
  g9Tree = await extractLayoutTree(g9Pages, {
    grade: 9, subject: 'Agriculture and Nutrition',
    ...g9Fixture, lessons: g9Fixture.expected_lessons,
    strands: g9Fixture.expected_strands,
    sub_strands: g9Fixture.expected_sub_strands,
    outcomes: g9Fixture.expected_outcomes
  });
});

describe('DEC-061 layout extraction', () => {
  it('stage 1: pdfjs-dist supplies positioned text with font, size and ruled cells', () => {
    for (const pages of [g9Pages, g4Pages, g8Pages]) {
      expect(pages.length).toBeGreaterThan(0);
      const line = pages.find(p => p.lines.length)?.lines[0];
      expect(line.fontName).toBeTruthy();
      expect(line.fontSize).toBeGreaterThan(0);
      expect(pages.some(p => p.cells.length > 0)).toBe(true);
    }
  });

  it('stage 2: lines and cells join with continuation across pages', () => {
    const joined = joinLinesAndCells(g9Pages);
    expect(joined).toHaveLength(g9Pages.length);
    expect(joined[0].cells).toEqual(g9Pages[0].cells);
    expect(joined.some(p => p.continuation)).toBe(true);
  });

  it('stage 3: running headers and TOC entries are removed from recognition', () => {
    const stripped = removeRunningHeadersAndToc(g9Pages);
    expect(stripped.toc.length).toBeGreaterThan(0);
    const allText = stripped.pages.map(p => p.text).join('\n');
    expect(allText.toLowerCase()).not.toContain('summary of strands and sub strands');
  });

  it('stage 4: Grade 9 fixture matches field by field, with pages and 120 lessons', () => {
    const subs = g9Tree.strands.flatMap(s => s.sub_strands);
    expect(g9Tree.strands).toHaveLength(g9Fixture.expected_strands);
    expect(subs).toHaveLength(g9Fixture.expected_sub_strands);
    expect(subs.reduce((n, s) => n + s.recommended_lessons, 0)).toBe(g9Fixture.expected_lessons);
    expect(subs.reduce((n, s) => n + s.outcomes.length, 0)).toBe(g9Fixture.expected_outcomes);
    g9Fixture.strands.forEach((strand, i) => {
      expect(g9Tree.strands[i].number).toBe(strand.number);
      expect(g9Tree.strands[i].page_no).toBe(strand.page_no);
      strand.sub_strands.forEach((expected, j) => {
        const actual = g9Tree.strands[i].sub_strands[j];
        expect(actual.number).toBe(expected.number);
        expect(actual.title).toBe(expected.title);
        expect(actual.page_no).toBe(expected.page_no);
        expect(actual.printed_page).toBe(expected.printed_page);
        expect(actual.recommended_lessons).toBe(expected.lessons);
        expect(actual.outcomes).toHaveLength(expected.outcomes);
      });
    });
    expect(g9Tree.appendix2.pages).toEqual(g9Fixture.appendix_pages);
  });

  it('stage 4: Grade 4 fixture keeps 4 strands, 12 sub-strands and 36 outcomes', async () => {
    const tree = await extractLayoutTree(g4Pages, { grade: 4, subject: 'Agriculture' });
    const subs = tree.strands.flatMap(s => s.sub_strands);
    expect(tree.strands).toHaveLength(4);
    expect(subs).toHaveLength(12);
    expect(subs.reduce((n, s) => n + s.outcomes.length, 0)).toBe(36);
  });

  it('stage 4: Grade 8 fixture records the named defects and still flags review', async () => {
    const tree = await extractLayoutTree(g8Pages, { grade: 8, subject: 'Creative Arts' });
    const subs = tree.strands.flatMap(s => s.sub_strands);
    expect(tree.strands).toHaveLength(g8Fixture.expected_strands);
    expect(subs).toHaveLength(g8Fixture.expected_sub_strands);
    expect(subs.reduce((n, s) => n + s.recommended_lessons, 0)).toBe(g8Fixture.expected_lessons);
    expect(subs.reduce((n, s) => n + s.outcomes.length, 0)).toBe(g8Fixture.expected_outcomes);
    expect(tree.strands.map(s => s.number)).toEqual(['2.0', '1.0', '3.0']);
    expect(tree.strands[0].title).toContain('2.1. Composing rhythm');
    expect(tree.needs_review).toBe(true);
    expect(tree.checks.some(c => c.name === 'appendix_2' && c.status === 'fail')).toBe(true);
  });

  it('stage 5: body name is canonical and the summary name is a variant', () => {
    const byNumber = new Map(g9Tree.strands.flatMap(s => s.sub_strands).map(s => [s.number, s]));
    expect(byNumber.get('1.2').title).toBe('Conserving Leftover Foods');
    expect(byNumber.get('1.2').name_variants).toEqual(['Conserving leftover feed']);
    expect(byNumber.get('3.2').name_variants).toEqual(['Disinfecting household articles']);
    expect(byNumber.get('4.2').name_variants).toEqual(['Homemade sun dryier']);
  });

  it('stage 6: structural checks pass on Grade 9 and fail with named reasons when wrong', () => {
    for (const check of g9Tree.checks) expect(check.status, check.reason).toBe('pass');
    expect(g9Tree.needs_review).toBe(false);
    const broken = structuralChecks({ strands: [] }, {
      strands: 4, sub_strands: 10, lessons: 120, outcomes: 33, printed_page_offset: 9
    });
    expect(broken.needs_review).toBe(true);
    expect(broken.failed_checks.length).toBeGreaterThan(0);
    expect(broken.failed_checks[0]).toMatch(/strand_count/);
  });

  it('recognises the ten Grade 9 sub-strands directly from the body markers', () => {
    const found = recogniseSubStrands(g9Pages);
    expect(found).toHaveLength(10);
    expect(found.map(s => s.recommended_lessons)).toEqual([12, 11, 12, 14, 10, 14, 9, 12, 13, 13]);
  });
});
