import { describe, expect, it } from 'vitest';
import { PDFParse } from 'pdf-parse';
import { createRecordsOfWorkPdf } from '../../src/lib/records-of-work-pdf.js';

describe('Records of Work PDF', () => {
  it('creates a landscape PDF with the selected metadata and paginated rows', async () => {
    const records = Array.from({ length: 28 }, (_, index) => ({
      plan_date: `01/${index + 1}/2026`,
      strand_title: `Strand ${index + 1}`,
      sub_strand_title: `Sub-strand ${index + 1}`,
      objectives: `Learners complete activity ${index + 1}.`,
      covered_on: 'In Progress',
      teacher_name: 'Mary Teacher'
    }));
    const pdf = await createRecordsOfWorkPdf({
      className: 'Grade 4',
      subject: 'Mathematics',
      teacher: 'Mary Teacher',
      year: 2026,
      records
    });

    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const parser = new PDFParse({ data: pdf });
    let result;
    try {
      result = await parser.getText();
    } finally {
      await parser.destroy();
    }

    expect(result.pages.length).toBeGreaterThan(1);
    result.pages.forEach((page, index) => {
      expect(page.text).toContain('MARY ROYAL SCHOOL');
      expect(page.text).toContain('P.O. Box 7774 - 40100, Kisumu - Kenya');
      expect(page.text).toContain("TEACHER'S RECORD OF WORK");
      expect(page.text).toContain(`Page ${index + 1} of ${result.pages.length}`);
    });
    const text = result.pages.map(page => page.text).join('\n');
    expect(text).toContain('LEARNING AREA');
    expect(text).toContain('Grade 4');
    expect(text).toContain('Mathematics');
    expect(text).toContain('YEAR');
    expect(text).toContain('Page 1 of');
    expect(text).not.toContain('Week');

    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const document = await pdfjs.getDocument({ data: new Uint8Array(pdf), verbosity: 0 }).promise;
    try {
      const page = await document.getPage(1);
      expect(page.view[2] - page.view[0]).toBeGreaterThan(page.view[3] - page.view[1]);
    } finally {
      await document.destroy();
    }
  });
});
