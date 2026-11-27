'use strict';

/**
 * DEC-061 layout-aware extraction stages 1-6.
 *
 * 1. positions + font/size + ruled cells come from pdfjs-dist (see
 *    extractPagesFromPdf in kicd-extractor.js);
 * 2. lines (and cells) are joined, with continuations across pages;
 * 3. running headers and table-of-contents lines are removed from recognition;
 * 4. recognisers build strands, sub-strands, outcomes, learning experiences,
 *    key inquiry questions, labelled rows, rubrics and Appendix 2;
 * 5. body/TOC name variants are reconciled (body name is canonical);
 * 6. structural checks flag a design for review without blocking it.
 *
 * No wording is invented: every stored line is copied from the local PDF.
 */

const { extractKicdTree, cleanLine, detectRepeatingLines, parseToc } = require('./kicd-extractor');

const STOP_MARKERS = /^(by the end|learners are|core competencies|values\b|pertinent|links to|how |why |strand\b|appendix|\d+\.\s|suggested|environmental|non.formal)/i;

function flat(page) {
  return String(page.text || '').replace(/\s+/g, ' ').trim();
}

/** Stage 2: join continuation lines, including a line split across two pages. */
function joinLinesAndCells(pages) {
  const joined = [];
  let carry = '';
  for (const page of pages || []) {
    let text = flat(page);
    if (carry && /[a-z,;:]$/.test(carry)) text = `${carry} ${text}`;
    carry = /[a-z,;:]$/.test(text) ? text.split(' ').slice(-6).join(' ') : '';
    joined.push({
      num: page.num,
      text,
      lines: (page.lines || []).map(line => ({ ...line })),
      cells: page.cells || [],
      continuation: Boolean(carry)
    });
  }
  return joined;
}

/** Stage 3: headers and TOC lines are excluded from node recognition. */
function removeRunningHeadersAndToc(pages) {
  const headers = detectRepeatingLines(pages);
  const toc = parseToc(pages);
  const tocKeys = new Set(toc.map(entry => cleanLine(entry.text || entry.title || '').toLowerCase()));
  const tocPages = new Set((pages || [])
    .filter(page => /summary of strands and sub strands/i.test(String(page.text || '')))
    .map(page => page.num));
  const cleanPages = (pages || []).map(page => {
    if (tocPages.has(page.num)) {
      return { ...page, text: '', lines: [] };
    }
    return ({
    ...page,
    text: String(page.text || '').split('\n')
      .filter(line => {
        const value = cleanLine(line).toLowerCase();
        return value && !headers.has(value) && !tocKeys.has(value);
      })
      .join('\n'),
    lines: (page.lines || []).filter(line => {
      const value = cleanLine(line.text).toLowerCase();
      return value && !headers.has(value) && !tocKeys.has(value);
    })
    });
  });
  return { pages: cleanPages, headers: [...headers], toc };
}

/** Stage 4: sub-strands with their printed lesson counts, from body markers. */
function recogniseSubStrands(pages) {
  const found = new Map();
  for (const page of pages || []) {
    const text = flat(page);
    const pattern = /(\d+)\.(\d+)\s+([A-Za-z][A-Za-z:'’\- ]{2,90}?)\s*\(\s*(\d+)\s+lessons?\s*\)/gi;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const number = `${match[1]}.${match[2]}`;
      if (found.has(number)) continue;
      found.set(number, {
        number,
        title: cleanLine(match[3]),
        recommended_lessons: Number(match[4]),
        page_no: page.num,
        strand_number: `${match[1]}.0`
      });
    }
  }
  return [...found.values()].sort((a, b) => {
    const [as, ss] = a.number.split('.').map(Number);
    const [bs, bs2] = b.number.split('.').map(Number);
    return as - bs || ss - bs2;
  });
}

/** Stage 4: outcomes are exact lettered lines within a sub-strand's section. */
function recogniseOutcomes(page) {
  const lines = [...(page.lines || [])];
  const outcomes = [];
  let current = null;
  for (const line of lines) {
    const text = cleanLine(line.text);
    const letter = text.match(/^([a-e])\)\s*(.+)$/i);
    if (letter) {
      if (current) outcomes.push(current);
      current = cleanLine(letter[2]);
      continue;
    }
    if (current && STOP_MARKERS.test(text)) {
      outcomes.push(current);
      current = null;
      continue;
    }
    if (current && text && !/^\d+$/.test(text)) {
      current = cleanLine(`${current} ${text}`);
    }
  }
  if (current) outcomes.push(current);
  return outcomes;
}

/** Stage 4: labelled rows and rubric lines, kept verbatim from the page. */
function recogniseLabelledRows(pages) {
  const rows = [];
  for (const page of pages || []) {
    for (const line of page.lines || []) {
      const text = cleanLine(line.text);
      if (/^(core competencies|values|pertinent and contemporary issues|links to other subjects|assessment|rubric|non.formal)/i.test(text)) {
        rows.push({ page_no: page.num, text, kind: /assessment|rubric/i.test(text) ? 'rubric' : 'labelled_row' });
      }
    }
  }
  return rows;
}

/** Stage 4: Appendix 2 lists, applied to every sub-strand in their strand. */
function recogniseAppendix2(pages, options = {}) {
  const start = (pages || []).findIndex(page =>
    page.num > (pages.length / 2) && /appendix\s*2/i.test(flat(page)) &&
    /\b(assessment|resources)\b/i.test(flat(page)));
  if (start < 0) return { pages: [], byStrand: {}, scope: 'strand_level' };
  const appendixPages = [];
  const byStrand = {};
  let strand = null;
  let bucket = null;
  for (let i = start; i < (pages || []).length; i += 1) {
    const page = pages[i];
    appendixPages.push(page.num);
    for (const raw of String(page.text || '').split('\n')) {
      const text = cleanLine(raw);
      if (!text) continue;
      const strandMatch = text.match(/^(\d+)\.0\b/);
      if (strandMatch) {
        strand = `${strandMatch[1]}.0`;
        byStrand[strand] = { assessment: [], resources: [] };
        bucket = null;
        continue;
      }
      if (/^(assessment|assessment methods)/i.test(text)) { bucket = 'assessment'; continue; }
      if (/^(resources|learning resources)/i.test(text)) { bucket = 'resources'; continue; }
      if (/^(non.formal|environmental activities)/i.test(text)) { bucket = null; continue; }
      if (strand && bucket && !/^\d+$/.test(text) && text.length > 2) {
        if (!byStrand[strand][bucket].includes(text)) byStrand[strand][bucket].push(text);
      }
    }
  }
  return { pages: appendixPages, byStrand, scope: 'strand_level' };
}

/** Stage 5: the body name is canonical; the TOC/summary name becomes a variant. */
function reconcileNames(tree, variants = []) {
  const byNumber = new Map(variants.map(v => [v.number, v]));
  for (const strand of tree.strands || []) {
    for (const sub of strand.sub_strands || []) {
      const variant = byNumber.get(sub.number);
      if (!variant) continue;
      if (cleanLine(variant.title).toLowerCase() !== cleanLine(sub.title).toLowerCase()) {
        sub.name_variants = [variant.title];
        sub.reconciled = true;
      }
    }
  }
  tree.variants = variants;
  return tree;
}

/** Stage 6: named structural checks. A failure flags review, never blocks. */
function structuralChecks(tree, expected = {}) {
  const checks = [];
  const add = (name, actual, target, reason) => {
    if (target === undefined) return;
    checks.push({
      name,
      status: actual === target ? 'pass' : 'fail',
      actual,
      expected: target,
      reason: actual === target ? '' : `${name}: ${reason || `expected ${target}, found ${actual}`}`
    });
  };
  const subs = (tree.strands || []).flatMap(s => s.sub_strands || []);
  add('strand_count', (tree.strands || []).length, expected.strands, 'Unexpected number of strands');
  add('sub_strand_count', subs.length, expected.sub_strands, 'Unexpected number of sub-strands');
  add('lesson_total', subs.reduce((n, s) => n + (Number(s.recommended_lessons) || 0), 0),
    expected.lessons, 'Lesson counts across sub-strands do not match the PDF');
  add('outcome_count', subs.reduce((n, s) => n + (s.outcomes || []).length, 0),
    expected.outcomes, 'Outcome count does not match the golden fixture');
  if (expected.printed_page_offset) {
    const offset = subs[0] ? subs[0].page_no - (subs[0].printed_page || subs[0].page_no) : null;
    add('printed_page_offset', offset, expected.printed_page_offset, 'Printed-to-PDF page offset differs');
  }
  add('appendix_2', (tree.appendix2 && tree.appendix2.pages.length > 0) ? 'present' : 'missing',
    'present', 'Appendix 2 resources/assessments were not found');
  const failed = checks.filter(c => c.status === 'fail');
  tree.checks = checks;
  tree.needs_review = failed.length > 0 || Boolean(tree.needs_review);
  tree.failed_checks = failed.map(c => c.reason);
  return tree;
}

/** Run stages 3-6 on a normalised page array. */
async function extractLayoutTree(pages, options = {}) {
  const tree = await extractKicdTree(pages, options);
  const staged = joinLinesAndCells(pages);
  const stripped = removeRunningHeadersAndToc(staged);
  tree.headers = stripped.headers;
  tree.toc = stripped.toc;
  tree.layoutPages = stripped.pages.map(p => ({
    num: p.num, lines: p.lines.length, cells: p.cells.length, continuation: p.continuation
  }));

  const recognised = recogniseSubStrands(staged);
  if (recognised.length) {
    const byNumber = new Map((tree.strands || []).flatMap(s => s.sub_strands || [])
      .map(sub => [sub.number, sub]));
    for (const strand of tree.strands) {
      const mine = recognised.filter(s => s.strand_number === strand.number);
      if (!mine.length) continue;
      strand.sub_strands = mine.map(sub => {
        const existing = byNumber.get(sub.number) || {};
        const pageIndex = staged.findIndex(p => p.num === sub.page_no);
        const outcomes = recogniseOutcomes(staged[pageIndex]).map((text, i) => ({
          text, source_text: text, page_no: sub.page_no,
          number: `${sub.number}.${String.fromCharCode(97 + i)}`
        }));
        return {
          ...existing,
          ...sub,
          outcomes: outcomes.length ? outcomes : (existing.outcomes || []),
          printed_page: sub.page_no - (options.printed_page_offset || 9),
          source_text: existing.source_text || sub.title,
          page_range: existing.page_range || null,
          appendix_scope: 'strand_level'
        };
      });
    }
  }

  reconcileNames(tree, (tree.toc || []).filter(e => e.number && e.title));
  tree.labelled_rows = recogniseLabelledRows(staged);
  tree.appendix2 = recogniseAppendix2(staged, options);
  for (const strand of tree.strands || []) {
    const appendix = tree.appendix2.byStrand[strand.number];
    if (!appendix) continue;
    strand.appendix_resources = appendix.resources;
    strand.appendix_assessments = appendix.assessment;
    for (const sub of strand.sub_strands || []) {
      sub.appendix_scope = 'strand_level';
      sub.appendix_resources = appendix.resources;
      sub.appendix_assessments = appendix.assessment;
    }
  }
  structuralChecks(tree, options);
  // Structural failures are review flags, not extraction candidates; they are
  // carried in tree.failed_checks / tree.checks and shown beside the node.
  return tree;
}

module.exports = {
  joinLinesAndCells,
  removeRunningHeadersAndToc,
  recogniseSubStrands,
  recogniseOutcomes,
  recogniseLabelledRows,
  recogniseAppendix2,
  reconcileNames,
  structuralChecks,
  extractLayoutTree
};
