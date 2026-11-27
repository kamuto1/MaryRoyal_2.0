import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import classRegister from '../../src/lib/class_register.js';

const {
  DEFAULT_ROWS,
  REGISTER_ACCESS_ROLES,
  assembleClassRegisters,
  generateRegisterDocx,
  generateRegisterPdf,
  generateRegisterXlsx,
  getPrintableRows,
  isIsoDate,
  normalizeWeeks
} = classRegister;

const filters = {
  classId: 'all',
  stream: 'all',
  term: '1',
  year: '2026',
  weeks: 2,
  termStart: '2026-01-05',
  termEnd: '2026-01-16'
};

function makeRegister(learners, attendanceRows = []) {
  return assembleClassRegisters(
    [{ id: 'class-1', name: 'Grade 1', grade: '1', stream: 'A', class_teacher_name: 'Teacher Name' }],
    learners,
    attendanceRows,
    filters
  )[0];
}

describe('Class attendance registers', () => {
  it('keeps template rows available while the printable rows stay roster-sized', () => {
    const learners = Array.from({ length: 10 }, (_, index) => ({
      id: `learner-${index}`,
      class_id: 'class-1',
      admission_no: `MRS-${String(index + 1).padStart(3, '0')}`,
      full_name: `Learner ${String(index + 1).padStart(2, '0')}`,
      status: 'active'
    }));
    const register = makeRegister(learners);

    expect(register.learners).toHaveLength(10);
    expect(register.blankRows).toHaveLength(DEFAULT_ROWS - 10);
    expect(getPrintableRows(register)).toHaveLength(10);
    expect(register.learners.every(learner => learner.marks.every(mark => mark === ''))).toBe(true);
    expect(register.days).toHaveLength(10);
  });

  it('maps only saved weekday marks within the chosen term dates', () => {
    const learners = [{
      id: 'learner-1',
      class_id: 'class-1',
      admission_no: '',
      full_name: 'Achieng Otieno',
      status: 'active',
      created_at: '2026-01-06'
    }];
    const attendanceRows = [
      { learner_id: 'learner-1', date: '2026-01-05', status: 'present' },
      { learner_id: 'learner-1', date: '2026-01-06', status: 'absent' },
      { learner_id: 'learner-1', date: '2026-01-07', status: 'sick' },
      { learner_id: 'learner-1', date: '2026-01-10', status: 'present' },
      { learner_id: 'learner-1', date: '2026-01-19', status: 'present' }
    ];
    const register = makeRegister(learners, attendanceRows);

    expect(register.learners[0].marks.slice(0, 5)).toEqual(['P', 'A', 'S', '', '']);
    expect(register.learners[0].missingDetails).toBe(true);
    expect(register.learners[0].note).toContain('Needs correction');
    expect(register.learners[0].note).not.toContain('Added during term');
    expect(register.joiners).toHaveLength(1);
    expect(register.learners[0].marks).toHaveLength(10);
  });

  it('requires the real term length instead of assuming ten weeks', () => {
    expect(normalizeWeeks(undefined)).toBeNull();
    expect(normalizeWeeks('')).toBeNull();
    expect(normalizeWeeks('4')).toBe(4);
    const register = assembleClassRegisters(
      [{ id: 'class-1', name: 'Grade 1', grade: '1' }],
      [],
      [],
      { ...filters, weeks: undefined }
    )[0];

    expect(register.weeks).toBeNull();
    expect(register.days).toHaveLength(0);
    expect(register.schoolDays).toBe(0);
  });

  it('accepts real calendar dates and limits register exports to management roles', () => {
    expect(isIsoDate('2026-01-31')).toBe(true);
    expect(isIsoDate('2026-02-31')).toBe(false);
    expect(REGISTER_ACCESS_ROLES).toEqual(['director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary']);
    for (const role of ['accountant', 'teacher', 'learner', 'parent', 'developer']) {
      expect(REGISTER_ACCESS_ROLES).not.toContain(role);
    }
  });

  it('generates readable PDF, editable DOCX and plain XLSX buffers', async () => {
    const learners = Array.from({ length: 10 }, (_, index) => ({
      id: `learner-${index}`,
      class_id: 'class-1',
      admission_no: `MRS-${String(index + 1).padStart(3, '0')}`,
      full_name: `Learner ${String(index + 1).padStart(2, '0')}`,
      status: 'active'
    }));
    const register = makeRegister(learners);
    const actor = { name: 'Test Management User', role: 'head_teacher' };
    const [pdf, docx, xlsx] = await Promise.all([
      generateRegisterPdf([register], actor),
      generateRegisterDocx([register], actor),
      generateRegisterXlsx([register])
    ]);

    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const parsedPdf = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise;
    expect(parsedPdf.numPages).toBe(1);
    for (let pageNumber = 1; pageNumber <= parsedPdf.numPages; pageNumber += 1) {
      const page = await parsedPdf.getPage(pageNumber);
      const text = (await page.getTextContent()).items.map(item => item.str).join(' ');
      expect(text).toContain('MARY ROYAL SCHOOL');
      expect(text).toContain(`Page ${pageNumber} of 1`);
      expect(text).toContain('Official copy');
      expect(text).toContain('TERM SUMMARY');
      expect(text).toContain('Deputy Head Teacher');
      expect(text).toContain('Head Teacher');
    }
    expect(docx.subarray(0, 2).toString()).toBe('PK');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsx);
    const sheet = workbook.getWorksheet('Grade-1');
    expect(sheet).toBeTruthy();
    expect(sheet.getRow(7).getCell(3).value).toBe('');
    expect(sheet.rowCount).toBeGreaterThanOrEqual(DEFAULT_ROWS + 5);
  });

  it('repeats the summary and signatures on each page without trailing blank roster pages', async () => {
    const learners = Array.from({ length: 60 }, (_, index) => ({
      id: `learner-${index}`,
      class_id: 'class-1',
      admission_no: `MRS-${String(index + 1).padStart(3, '0')}`,
      full_name: `Learner ${String(index + 1).padStart(2, '0')}`,
      status: 'active'
    }));
    const pdf = await generateRegisterPdf([makeRegister(learners)], {
      name: 'Test Management User',
      role: 'head_teacher'
    });
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const parsedPdf = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise;

    expect(parsedPdf.numPages).toBe(3);
    for (let pageNumber = 1; pageNumber <= parsedPdf.numPages; pageNumber += 1) {
      const page = await parsedPdf.getPage(pageNumber);
      const text = (await page.getTextContent()).items.map(item => item.str).join(' ');
      expect(text).toContain('TERM SUMMARY');
      expect(text).toContain('Class Teacher');
      expect(text).toContain('Deputy Head Teacher');
      expect(text).toContain('Head Teacher');
      expect(text).toContain(`Page ${pageNumber} of 3`);
    }
  });
});
