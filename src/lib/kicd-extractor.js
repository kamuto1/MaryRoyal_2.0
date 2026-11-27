'use strict';

/**
 * KICD curriculum design parser.
 *
 * Design rules (do not relax without an owner decision):
 *  - Never invent curriculum wording. Every stored source_text is an exact
 *    slice of the page text produced by extractPagesFromPdf().
 *  - Running headers, footers, table captions and page numbers are detected
 *    across pages and excluded from *heading detection*.
 *  - A strand/sub-strand is only accepted from a numbered body heading or a
 *    table-of-contents entry. A capitalised line on its own is never a node.
 *  - AI may only label a block whose exact text appears in that block. Any
 *    mismatch is rejected and reported; a label that disagrees with the
 *    numbering convention is flagged needs_review.
 */

function cleanLine(line) {
  return String(line || '').replace(/\s+/g, ' ').trim();
}

function normalize(text) {
  return cleanLine(text).toLowerCase().replace(/[^a-z0-9 .]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function isPageNumber(text) {
  const value = cleanLine(text);
  return /^\d{1,3}$/.test(value)
    || /^[ivxlcdm]{1,7}$/i.test(value)
    || /^(?:page|pg)\.?\s*\d{1,3}$/i.test(value);
}

function sliceText(page, fromIndex, toIndex) {
  const lines = page.lines || [];
  if (!lines.length) return '';
  const from = lines[Math.max(0, fromIndex)];
  const to = lines[Math.min(lines.length - 1, toIndex)];
  if (!from || !to) return '';
  return String(page.text || '').slice(from.start, to.end);
}

/** Build a page object (text + per-line positions) from plain text. Used for
 * synthetic tests and as the pdf-parse fallback when pdfjs-dist is absent. */
function pageFromText(text, num, height = 1000) {
  const raw = String(text || '').replace(/\r\n/g, '\n');
  const count = raw.split('\n').length;
  let offset = 0;
  const lines = [];
  raw.split('\n').forEach((value, i) => {
    const lineText = cleanLine(value);
    const start = offset;
    offset += value.length + 1;
    if (!lineText) return;
    lines.push({
      text: lineText,
      x: 0,
      y: (count - i) * (height / Math.max(count, 1)),
      start,
      end: start + value.length
    });
  });
  return { num: Number(num) || 1, text: raw, lines };
}

/**
 * Extract one page at a time with line positions.
 * pdfjs-dist ships with pdf-parse; we use it directly so each line carries
 * its x/y. The empty hasEOL items in PDF.js mark real line starts, which
 * reproduces pdf-parse's line grouping exactly for the KICD documents.
 */
async function extractPagesFromPdf(pdfBuffer) {
  let pdfjs = null;
  try {
    // eslint-disable-next-line global-require
    pdfjs = require('pdfjs-dist/legacy/build/pdf.mjs');
  } catch (_) {
    pdfjs = null;
  }

  if (!pdfjs || !pdfjs.getDocument) {
    return extractPagesWithPdfParse(pdfBuffer);
  }

  let doc;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(pdfBuffer),
      useSystemFonts: true,
      verbosity: 0
    }).promise;
  } catch (_) {
    return extractPagesWithPdfParse(pdfBuffer);
  }

  const pages = [];
  try {
    for (let num = 1; num <= doc.numPages; num += 1) {
      const page = await doc.getPage(num);
      const content = await page.getTextContent();
      const groups = [];
      let current = null;
      let previous = null;

      for (const item of content.items) {
        const str = String(item.str || '');
        const x = Number(item.transform && item.transform[4]) || 0;
        const y = Number(item.transform && item.transform[5]) || 0;
        const width = Number(item.width) || 0;
        const fontName = String(item.fontName || '');
        const fontSize = Number(item.transform && item.transform[3]) || Number(item.height) || 0;
        if (!str.trim() && item.hasEOL) {
          current = { parts: [], x, y, fontName, fontSize };
          groups.push(current);
          previous = null;
          continue;
        }
        if (!str.trim()) continue;
        if (!current) {
          current = { parts: [], x, y, fontName, fontSize };
          groups.push(current);
          previous = null;
        }
        if (previous && (x - (previous.x + previous.width)) > 0.5) current.parts.push(' ');
        current.parts.push(str);
        previous = { x, width };
      }

      const rawLines = groups
        .map(group => cleanLine(group.parts.join('')))
        .filter(Boolean);
      let offset = 0;
      const lines = [];
      groups.forEach((group, i) => {
        const text = cleanLine(group.parts.join(''));
        if (!text) return;
        const start = offset;
        offset += text.length + 1;
        lines.push({
          text, x: group.x, y: group.y, start, end: start + text.length,
          fontName: group.fontName || '', fontSize: group.fontSize || 0
        });
      });

      // Stage 1 of DEC-061: ruled table cells. PDF.js records rectangles and
      // reconstructed paths in the operator list; keep their bounding boxes so
      // the layout pass can tell a table row from a prose line.
      const cells = [];
      try {
        const ops = await page.getOperatorList();
        const rectangleOps = [pdfjs.OPS.rectangle, pdfjs.OPS.reconstructPath, pdfjs.OPS.constructPath].filter(Boolean);
        for (let i = 0; i < ops.fnArray.length; i += 1) {
          if (!rectangleOps.includes(ops.fnArray[i])) continue;
          const args = ops.argsArray[i] || [];
          // reconstructPath carries nested [op, x, y] arrays; flatten them.
          const numbers = [];
          const collect = value => {
            if (value && typeof value === 'object') Object.values(value).forEach(collect);
            else if (typeof value === 'number' && Number.isFinite(value)) numbers.push(value);
          };
          collect(args);
          if (numbers.length >= 4) {
            const xs = numbers.filter((_, idx) => idx % 2 === 0);
            const ys = numbers.filter((_, idx) => idx % 2 === 1);
            const x = Math.min(...xs);
            const y = Math.min(...ys);
            cells.push({
              x, y,
              width: Math.max(...xs) - x,
              height: Math.max(...ys) - y
            });
          }
        }
      } catch (_) { /* cells are optional; prose extraction still works */ }

      pages.push({
        num,
        text: rawLines.join('\n'),
        lines,
        cells,
        height: Number(page.view && page.view[3]) || 0
      });
    }
  } finally {
    if (doc.destroy) await doc.destroy();
  }
  return pages;
}

/** Fallback that only needs pdf-parse (no line coordinates). */
async function extractPagesWithPdfParse(pdfBuffer) {
  // eslint-disable-next-line global-require
  const { PDFParse } = require('pdf-parse');
  const parser = new PDFParse({ data: pdfBuffer });
  let result;
  try {
    result = await parser.getText();
  } finally {
    await parser.destroy();
  }
  return (result.pages || []).map(page => pageFromText(page.text, page.num));
}

/** Normalise a caller-supplied page array (used by unit tests). */
function normalizePages(pages) {
  return (pages || []).map((page, i) => {
    if (page.lines && page.text !== undefined) {
      return {
        num: Number(page.num) || i + 1,
        text: String(page.text),
        lines: page.lines,
        height: page.height || 0
      };
    }
    return pageFromText(page.text, page.num || i + 1);
  });
}

/**
 * Lines appearing on at least 30% of pages are running headers/footers or
 * repeated table captions. Page numbers are always removed.
 */
function detectRepeatingLines(pages) {
  const seen = new Map();
  for (const page of pages) {
    const onThisPage = new Set();
    for (const line of page.lines || []) {
      const value = normalize(line.text);
      if (value.length < 3 || isPageNumber(value)) continue;
      onThisPage.add(value);
    }
    for (const value of onThisPage) {
      if (!seen.has(value)) seen.set(value, new Set());
      seen.get(value).add(page.num);
    }
  }
  const threshold = Math.max(2, Math.ceil(pages.length * 0.3));
  const repeated = new Set();
  for (const [value, pageSet] of seen) {
    if (pageSet.size >= threshold) repeated.add(value);
  }
  return repeated;
}

function isTocPage(page) {
  const upper = cleanLine(page.text).toUpperCase();
  if (!/TABLE OF CONTENTS|^CONTENTS\b|SUMMARY OF STRANDS/i.test(upper)) return false;
  return page.lines.some(line => /\.{3,}/.test(line.text))
    || /SUMMARY OF STRANDS/.test(upper);
}

/** Read strand and sub-strand titles and printed page numbers from the TOC. */
function parseToc(pages) {
  const toc = [];
  for (const page of pages) {
    if (!isTocPage(page)) continue;
    const summary = /SUMMARY OF STRANDS/i.test(cleanLine(page.text));
    for (let i = 0; i < page.lines.length; i += 1) {
      const text = cleanLine(page.lines[i].text);
      const dotted = text.match(/^\s*(\d+)\.0\s*:?\s+(.+?)\s*\.{2,}\s*(\d{1,3})\s*$/);
      if (dotted) {
        toc.push({
          number: `${dotted[1]}.0`,
          title: cleanLine(dotted[2]),
          printedPage: Number(dotted[3]),
          pdfPage: page.num,
          kind: 'strand'
        });
        continue;
      }
      if (!summary) continue;
      const pattern = /(\d+)\.(\d+)\s+([A-Za-z][A-Za-z\s',&-]*?)(?=\s+\d+\.\d+\s+|$)/g;
      let match = pattern.exec(text);
      while (match) {
        const major = Number(match[1]);
        const minor = Number(match[2]);
        const title = cleanLine(match[3]);
        if (title.length > 2) {
          toc.push({
            number: `${major}.${minor}`,
            title,
            parentNumber: `${major}.0`,
            printedPage: null,
            pdfPage: page.num,
            kind: minor === 0 ? 'strand' : 'sub_strand'
          });
        }
        match = pattern.exec(text);
      }
    }
  }
  // Prefer dotted TOC entries for strands (they carry page numbers).
  const seen = new Set();
  return toc.filter(entry => {
    const key = `${entry.kind}:${entry.number}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function tocMatch(toc, number, title) {
  const wanted = normalize(title);
  return toc.find(entry => entry.number === number
    && (normalize(entry.title) === wanted || wanted.includes(normalize(entry.title))));
}

function scoreCandidate(toc, number, title, sameLine, line) {
  let score = sameLine ? 2 : 1;
  if (tocMatch(toc, number, title)) score += 3;
  if (/^[A-Z][A-Z\s&'-]{2,}$/.test(cleanLine(title))) score += 1;
  if (line && line.y && line.y < 200) score += 0.5;
  return score;
}

/** Strands: numeric body headings only (never a bare capitalised line). */
function findStrands(pages, toc, repeated) {
  const found = new Map();
  pages.forEach(page => {
    if (isTocPage(page)) return;
    // Repeated numbered headings are legitimate (a strand can open more than
    // one page); repeated *non-numbered* lines are headers/table captions.
    const lines = (page.lines || []).filter(line => {
      const value = normalize(line.text);
      return !repeated.has(value) || /^\s*(?:Strand\s+)?\d+\.0\b/i.test(cleanLine(line.text));
    });
    lines.forEach((line, i) => {
      const text = cleanLine(line.text);
      const withTitle = text.match(/^\s*(?:Strand\s+)?(\d+)\.0\s*:?\s+(.+?)\s*$/i);
      const numberOnly = text.match(/^\s*(?:Strand\s+)?(\d+)\.0\s*:?\s*$/i);
      let number = null;
      let title = '';
      let sameLine = false;
      let endIndex = i;

      if (withTitle) {
        number = `${withTitle[1]}.0`;
        title = cleanLine(withTitle[2].replace(/\.{2,}$/, ''));
        sameLine = true;
      } else if (numberOnly && lines[i + 1]) {
        const candidateTitle = cleanLine(lines[i + 1].text);
        const tocEntry = toc.find(entry => entry.number === `${numberOnly[1]}.0`);
        if (tocEntry && normalize(candidateTitle) === normalize(tocEntry.title)) {
          number = `${numberOnly[1]}.0`;
          title = candidateTitle;
          endIndex = i + 1;
        }
      }
      if (!number || title.length < 3 || /^[\d.\s]+$/.test(title)) return;
      if (repeated.has(normalize(title))) return;

      const score = scoreCandidate(toc, number, title, sameLine, line);
      const previous = found.get(number);
      if (!previous || score > previous.score) {
        found.set(number, {
          type: 'strand',
          number,
          title,
          page_no: page.num,
          lineIndex: i,
          source_text: sliceText(page, i, endIndex),
          method: 'rule',
          needs_review: false,
          score
        });
      }
    });
  });
  return [...found.values()].sort((a, b) => a.page_no - b.page_no || a.lineIndex - b.lineIndex);
}

/** Sub-strands: numeric N.M body headings, with titles wrapped over lines. */
function findSubStrands(pages, strands, toc, repeated) {
  const found = new Map();
  const strandNumbers = new Set(strands.map(s => s.number));

  pages.forEach(page => {
    if (isTocPage(page)) return;
    const clean = page.cleanLines || [];
    clean.forEach((cleanLineObj, cleanIndex) => {
      const match = cleanLineObj.text.match(/^\s*(?:Sub[\s-]?strand\s+)?(\d+)\.([1-9]\d*)\s+(.+)$/i);
      if (!match) return;
      const major = Number(match[1]);
      const minor = Number(match[2]);
      const number = `${major}.${minor}`;
      const lineIndex = page.lines.indexOf(cleanLineObj);
      if (lineIndex < 0) return;

      const parts = [];
      let lastIndex = lineIndex;
      let hasLessons = false;
      for (let j = lineIndex; j < Math.min(page.lines.length, lineIndex + 10); j += 1) {
        const value = cleanLine(page.lines[j].text);
        if (j > lineIndex && /^\s*(?:\d+\.\d+|By the end|Specific learning outcomes|Learners are guided|Core Competencies)/i.test(value)) break;
        if (/\(\s*\d+\s+lessons?\s*\)/i.test(value)) {
          hasLessons = true;
          const stripped = value.replace(/\(\s*\d+\s+lessons?\s*\)/ig, '');
          if (stripped) {
            parts.push(j === lineIndex
              ? stripped.replace(/^\s*(?:Sub[\s-]?strand\s+)?\d+\.[1-9]\d*\s+/i, '')
              : stripped);
          }
          lastIndex = j;
          break;
        }
        if (/^•|^[a-z]\)/i.test(value) && j > lineIndex) break;
        parts.push(j === lineIndex
          ? value.replace(/^\s*(?:Sub[\s-]?strand\s+)?\d+\.[1-9]\d*\s+/i, '')
          : value);
        lastIndex = j;
      }

      const title = cleanLine(parts.join(' ').replace(/\(\s*\d+\s+lessons?\s*\)/ig, ''));
      if (title.length < 3 || /^[\d.\s]+$/.test(title) || repeated.has(normalize(title))) return;
      const parentNumber = `${major}.0`;
      let score = 1;
      if (tocMatch(toc, number, title)) score += 3;
      if (hasLessons) score += 1;
      if (strandNumbers.has(parentNumber)) score += 1;

      const previous = found.get(number);
      if (!previous || score > previous.score) {
        found.set(number, {
          type: 'sub_strand',
          number,
          title,
          parent_number: parentNumber,
          parent_text: (strands.find(s => s.number === parentNumber) || {}).title || null,
          unplaced: !strandNumbers.has(parentNumber),
          page_no: page.num,
          lineIndex,
          source_text: sliceText(page, lineIndex, lastIndex),
          method: 'rule',
          needs_review: false,
          score
        });
      }
    });
  });
  return [...found.values()].sort((a, b) => a.page_no - b.page_no || a.lineIndex - b.lineIndex);
}

function currentSubStrand(subStrands, pageNum, lineIndex) {
  let current = null;
  for (const sub of subStrands) {
    if (sub.page_no < pageNum || (sub.page_no === pageNum && sub.lineIndex <= lineIndex)) current = sub;
    else break;
  }
  return current;
}

/** Specific learning outcomes from the "By the end of the sub-strand..." block. */
function findOutcomes(pages, subStrands) {
  const outcomes = [];
  const seen = new Set();
  pages.forEach(page => {
    const lines = page.lines || [];
    for (let i = 0; i < lines.length; i += 1) {
      if (!/By the end of the sub\b|Specific learning outcomes/i.test(cleanLine(lines[i].text))) continue;
      let start = i;
      while (start < Math.min(lines.length, i + 8)
        && !/able\s*(?:to)?\s*:?$/i.test(cleanLine(lines[start].text))) start += 1;
      if (start >= Math.min(lines.length, i + 8)) continue;

      const sub = currentSubStrand(subStrands, page.num, i);
      let label = null;
      let parts = [];
      let from = -1;
      let to = -1;
      const flush = () => {
        const text = cleanLine(parts.join(' '));
        if (label && text && !seen.has(`${sub && sub.number}:${label}:${normalize(text)}`)) {
          seen.add(`${sub && sub.number}:${label}:${normalize(text)}`);
          outcomes.push({
            type: 'outcome',
            label,
            number: sub ? `${sub.number}.${label}` : label,
            parent_number: sub ? sub.number : null,
            parent_text: sub ? sub.title : null,
            unplaced: !sub,
            text,
            page_no: page.num,
            lineIndex: from,
            source_text: sliceText(page, from, to),
            method: 'rule',
            needs_review: false
          });
        }
        label = null;
        parts = [];
        from = -1;
        to = -1;
      };

      for (let j = start + 1; j < lines.length; j += 1) {
        const value = cleanLine(lines[j].text);
        const letter = value.match(/^\s*([a-z])\)\s*(.*)$/i);
        if (letter) {
          flush();
          label = letter[1].toLowerCase();
          parts = [cleanLine(letter[2])];
          from = j;
          to = j;
          continue;
        }
        if (!label) continue;
        if (/^Learners are guided|Core Competencies|^Values:|Pertinent and contemporary|Link to other subjects/i.test(value)) break;
        if (/^[•●]/.test(value)) break;
        if (/^\d+\.\d+\s/.test(value)) break;
        if (!value) continue;
        parts.push(value);
        to = j;
      }
      flush();
    }
  });
  return outcomes.sort((a, b) => a.page_no - b.page_no || a.lineIndex - b.lineIndex);
}

/** Key inquiry questions and appendix assessment/resource fields. */
function extractExtraFields(pages, strands, subStrands) {
  // DEC-044: every extra field is an array of exact source lines in source
  // order. Lines are never joined with semicolons and never rewritten.
  const extras = {
    key_inquiry_questions: {}, suggested_assessment: {}, learning_resources: {},
    key_inquiry_question_pages: {}, assessment_pages: {}, resources_pages: {}
  };
  pages.forEach(page => {
    const lines = page.lines || [];
    // Question columns sit between the learning-experience bullets and
    // "Core Competencies" on the same page.
    lines.forEach((line, i) => {
      const value = cleanLine(line.text);
      if (!/^(How|What|Why|When|Where|Which)\b|\?$/.test(value)) return;
      const end = lines.findIndex((candidate, j) => j > i && /Core Competencies|^Values:/i.test(cleanLine(candidate.text)));
      if (end < 0 || end - i > 8) return;
      const block = lines.slice(i, end).map(c => cleanLine(c.text)).filter(Boolean);
      const question = cleanLine(block.join(' '));
      if (!/\?|^(How|What|Why)/i.test(question) || question.length < 8) return;
      const sub = currentSubStrand(subStrands, page.num, i);
      if (sub && !extras.key_inquiry_questions[sub.number]) {
        extras.key_inquiry_questions[sub.number] = block;
        extras.key_inquiry_question_pages[sub.number] = page.num;
      }
    });

    if (!/APPENDIX\s*(II|2)|SUGGESTED ASSESSMENT METHODS/i.test(cleanLine(page.text))) return;
    const appendixLines = lines.map(l => cleanLine(l.text));
    strands.forEach((strand, idx) => {
      const major = strand.number.split('.')[0];
      const start = appendixLines.findIndex((value, i) => i > 0
        && new RegExp(`^${major}\\.0\\b`).test(value)
        && normalize(value).includes(normalize(strand.title).slice(0, 12)));
      if (start < 0) return;
      const nextStrand = strands.slice(idx + 1).map(next => {
        const nextMajor = next.number.split('.')[0];
        return appendixLines.findIndex((value, i) => i > start && new RegExp(`^${nextMajor}\\.0\\b`).test(value));
      }).find(value => value >= 0);
      const end = nextStrand >= 0 ? nextStrand : appendixLines.length;
      const block = appendixLines.slice(start, end);
      // Keep the whole original line, including its dash: it must match the
      // source exactly for the span check.
      const assessment = block.filter(value => /^[-–]\s*\S/.test(value));
      const resources = block.filter(value => !/^[-–]\s*\S/.test(value)
        && !/^Strand\s|Suggested\s|Non-formal|APPENDIX/i.test(value)
        && value.length > 2);
      if (assessment.length) {
        extras.suggested_assessment[strand.number] = [...new Set(assessment)];
        extras.assessment_pages[strand.number] = page.num;
      }
      if (resources.length) {
        extras.learning_resources[strand.number] = [...new Set(resources)];
        extras.resources_pages[strand.number] = page.num;
      }
    });
  });

  for (const sub of subStrands) {
    const parent = sub.parent_number;
    sub.key_inquiry_questions = extras.key_inquiry_questions[sub.number] || [];
    sub.suggested_assessment = extras.suggested_assessment[parent] || [];
    sub.learning_resources = extras.learning_resources[parent] || [];
    sub.extra_field_pages = {
      key_inquiry_questions: extras.key_inquiry_question_pages[sub.number] || sub.page_no,
      suggested_assessment: extras.assessment_pages[parent] || sub.page_no,
      learning_resources: extras.resources_pages[parent] || sub.page_no
    };
    sub.page_range = sub.page_range || null;
  }
  return extras;
}

/** Add TOC-confirmed printed page ranges to nodes. */
function attachPageRanges(strands, subStrands, toc) {
  const strandEntries = toc.filter(entry => entry.kind === 'strand' && /\.0$/.test(entry.number));
  strands.forEach((strand, i) => {
    const entry = tocMatch(toc, strand.number, strand.title);
    const printedStart = entry && entry.printedPage ? entry.printedPage : null;
    const nextPrinted = strandEntries
      .filter(e => e.printedPage && (!printedStart || e.printedPage > printedStart))
      .sort((a, b) => a.printedPage - b.printedPage)[0];
    strand.printed_page = printedStart;
    strand.page_range = printedStart
      ? { printed_start: printedStart, printed_end: nextPrinted ? nextPrinted.printedPage - 1 : null, pdf_start: strand.page_no }
      : null;
    strand.toc_confirmed = Boolean(entry);
    const children = subStrands.filter(s => s.parent_number === strand.number);
    if (strand.page_range) {
      children.forEach(child => { child.page_range = { ...strand.page_range }; });
    }
    strand.sub_strands = children;
    strand.outcomes = children.flatMap(child => child.outcomes || []);
    void i;
  });
}

/**
 * Legacy classifier hook. The application adapter is disabled; the extraction
 * pipeline uses deterministic layout rules and exact source text.
 */
async function classifyWithAI(tree, options = {}) {
  const ai = options.ai || require('./ai'); // eslint-disable-line global-require
  if (options.useAI === false || !ai || !ai.isConfigured || !ai.isConfigured()) return tree;
  const log = typeof options.log === 'function' ? options.log : () => {};

  const blocks = [];
  for (const strand of tree.strands) {
    blocks.push(strand);
    for (const sub of strand.sub_strands) {
      blocks.push(sub);
      for (const outcome of sub.outcomes) blocks.push(outcome);
    }
  }

  for (const block of blocks) {
    let results = null;
    try {
      results = await ai.extractCurriculum(`${block.source_text}\nPage ${block.page_no}`,
        options.grade, options.subject);
    } catch (err) {
      log('ai_error', { page_no: block.page_no, message: err.message });
    }
    if (!Array.isArray(results)) continue;
    for (const item of results) {
      const proposed = cleanLine(item.proposed_text || '');
      const source = String(item.source_text || proposed);
      if (!source || !cleanLine(block.source_text).includes(cleanLine(source))) {
        tree.rejected.push({
          proposed_type: item.proposed_type || 'unknown',
          proposed_text: proposed || '(missing)',
          source_text: source,
          page_no: Number(item.page_no) || block.page_no,
          reason: 'source_text_mismatch',
          extraction_method: 'ai'
        });
        log('rejected', {
          page_no: block.page_no, reason: 'source_text_mismatch',
          proposed_text: proposed, source_text: source
        });
        continue;
      }
      const expected = block.type || (block.parent_number ? 'outcome' : 'sub_strand');
      const agrees = item.proposed_type === expected;
      block.method = 'ai';
      block.ai_label = item.proposed_type;
      block.needs_review = !agrees;
      if (!agrees) {
        log('needs_review', {
          page_no: block.page_no, expected, proposed_type: item.proposed_type,
          proposed_text: proposed
        });
      }
    }
  }
  tree.method = 'ai';
  return tree;
}

/**
 * Build a structured tree from pages.
 * @param {Array} pages [{num, text}] or the output of extractPagesFromPdf()
 * @param {Object} options { grade, subject, useAI, ai, log }
 */
async function extractKicdTree(pages, options = {}) {
  const normalized = normalizePages(pages);
  const repeated = detectRepeatingLines(normalized);
  normalized.forEach(page => {
    page.cleanLines = (page.lines || []).filter(line => {
      const value = normalize(line.text);
      return value.length >= 2 && !isPageNumber(value) && !repeated.has(value);
    });
  });

  const toc = parseToc(normalized);
  const strands = findStrands(normalized, toc, repeated);
  const subStrands = findSubStrands(normalized, strands, toc, repeated);
  const outcomes = findOutcomes(normalized, subStrands);
  const bySub = new Map();
  outcomes.forEach(outcome => {
    if (!bySub.has(outcome.parent_number)) bySub.set(outcome.parent_number, []);
    bySub.get(outcome.parent_number).push(outcome);
  });
  subStrands.forEach(sub => { sub.outcomes = bySub.get(sub.number) || []; });
  extractExtraFields(normalized, strands, subStrands);
  attachPageRanges(strands, subStrands, toc);

  const tree = {
    strands,
    toc,
    headers: [...repeated],
    rejected: [],
    pageCount: normalized.length,
    method: 'rule',
    grade: options.grade || null,
    subject: options.subject || null
  };
  await classifyWithAI(tree, options);
  return tree;
}

/** Flatten a tree into database-ready candidates in source order. */
function flattenTree(tree) {
  const candidates = [];
  for (const strand of tree.strands) {
    candidates.push({
      proposed_type: 'strand',
      proposed_text: strand.title,
      proposed_parent_text: null,
      node_number: strand.number,
      page_no: strand.page_no,
      source_text: strand.source_text,
      extraction_method: strand.method || 'rule',
      validation_status: strand.needs_review ? 'needs_review' : 'valid',
      page_range: strand.page_range ? JSON.stringify(strand.page_range) : null,
      unplaced: false,
      status: 'pending'
    });
    for (const sub of strand.sub_strands || []) {
      candidates.push({
        proposed_type: 'sub_strand',
        proposed_text: sub.title,
        proposed_parent_text: strand.title,
        node_number: sub.number,
        page_no: sub.page_no,
        source_text: sub.source_text,
        key_inquiry_questions: sub.key_inquiry_questions || [],
        suggested_assessment: sub.suggested_assessment || [],
        learning_resources: sub.learning_resources || [],
        extra_field_pages: sub.extra_field_pages || null,
        extraction_method: sub.method || 'rule',
        validation_status: sub.needs_review ? 'needs_review' : 'valid',
        page_range: sub.page_range ? JSON.stringify(sub.page_range) : null,
        unplaced: Boolean(sub.unplaced),
        status: 'pending'
      });
      for (const outcome of sub.outcomes || []) {
        candidates.push({
          proposed_type: 'outcome',
          proposed_text: outcome.text,
          proposed_parent_text: sub.title,
          node_number: outcome.number,
          page_no: outcome.page_no,
          source_text: outcome.source_text,
          extraction_method: outcome.method || 'rule',
          validation_status: outcome.needs_review ? 'needs_review' : 'valid',
          page_range: sub.page_range ? JSON.stringify(sub.page_range) : null,
          unplaced: Boolean(outcome.unplaced),
          status: 'pending'
        });
      }
    }
  }
  for (const rejected of tree.rejected || []) {
    candidates.push({
      proposed_type: rejected.proposed_type,
      proposed_text: rejected.proposed_text,
      proposed_parent_text: null,
      node_number: null,
      page_no: rejected.page_no,
      source_text: rejected.source_text,
      extraction_method: 'ai',
      validation_status: 'rejected',
      page_range: null,
      unplaced: true,
      status: 'rejected',
      reject_reason: rejected.reason
    });
  }
  return candidates;
}

/** Backward-compatible synchronous candidate extraction used by old callers. */
function extractKicdCandidates(pages) {
  const normalized = normalizePages(pages);
  const repeated = detectRepeatingLines(normalized);
  normalized.forEach(page => {
    page.cleanLines = (page.lines || []).filter(line => {
      const value = normalize(line.text);
      return value.length >= 2 && !isPageNumber(value) && !repeated.has(value);
    });
  });
  const toc = parseToc(normalized);
  const strands = findStrands(normalized, toc, repeated);
  const subStrands = findSubStrands(normalized, strands, toc, repeated);
  const outcomes = findOutcomes(normalized, subStrands);
  const bySub = new Map();
  outcomes.forEach(o => {
    if (!bySub.has(o.parent_number)) bySub.set(o.parent_number, []);
    bySub.get(o.parent_number).push(o);
  });
  subStrands.forEach(sub => { sub.outcomes = bySub.get(sub.number) || []; });
  return [
    ...strands.map(s => ({
      proposed_type: 'strand', proposed_text: s.title,
      proposed_parent_text: null, page_no: s.page_no, source_text: s.source_text
    })),
    ...subStrands.map(s => ({
      proposed_type: 'sub_strand', proposed_text: s.title,
      proposed_parent_text: s.title && (strands.find(x => x.number === s.parent_number) || {}).title || null,
      page_no: s.page_no, source_text: s.source_text
    })),
    ...subStrands.flatMap(s => (s.outcomes || []).map(o => ({
      proposed_type: 'outcome', proposed_text: o.text,
      proposed_parent_text: s.title, page_no: o.page_no, source_text: o.source_text
    })))
  ].sort((a, b) => a.page_no - b.page_no);
}

module.exports = {
  cleanLine,
  normalize,
  isPageNumber,
  pageFromText,
  extractPagesFromPdf,
  extractPagesWithPdfParse,
  normalizePages,
  detectRepeatingLines,
  parseToc,
  extractKicdTree,
  classifyWithAI,
  flattenTree,
  extractKicdCandidates
};
