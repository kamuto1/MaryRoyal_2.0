import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { generateMarksTemplate, validateImportRow, parseMarksExcel } from '../../src/lib/excel';

describe('Excel Import & Validation (Section 7.11)', () => {
  const mockClassLearners = [
    { id: 'uuid-1', admission_no: 'L0001', full_name: 'Brian Ouma' },
    { id: 'uuid-2', admission_no: 'L0002', full_name: 'Faith Achieng' },
    { id: 'uuid-3', admission_no: 'L0003', full_name: 'Emmanuel Kiprono' }
  ];

  it('validates a correct learner mark row successfully', () => {
    const row = { 'Admission No': 'L0001', 'Learner Name': 'Brian Ouma', 'Score': '78' };
    const result = validateImportRow(row, mockClassLearners, 100, new Set());

    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.score).toBe(78);
    expect(result.learner_id).toBe('uuid-1');
  });

  it('flags missing admission numbers', () => {
    const row = { 'Admission No': '', 'Learner Name': 'Unknown', 'Score': '50' };
    const result = validateImportRow(row, mockClassLearners, 100, new Set());

    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('Missing Admission Number'))).toBe(true);
  });

  it('flags unknown learners not in the target class', () => {
    const row = { 'Admission No': 'L9999', 'Learner Name': 'Alien Student', 'Score': '65' };
    const result = validateImportRow(row, mockClassLearners, 100, new Set());

    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('not found in this class'))).toBe(true);
  });

  it('flags duplicate admission numbers in the uploaded sheet', () => {
    const seen = new Set();
    const row1 = { 'Admission No': 'L0001', 'Score': '80' };
    const row2 = { 'Admission No': 'L0001', 'Score': '85' };

    const res1 = validateImportRow(row1, mockClassLearners, 100, seen);
    const res2 = validateImportRow(row2, mockClassLearners, 100, seen);

    expect(res1.valid).toBe(true);
    expect(res2.valid).toBe(false);
    expect(res2.errors.some(e => e.includes('Duplicate admission number'))).toBe(true);
  });

  it('flags out-of-range marks exceeding exam maximum', () => {
    const row = { 'Admission No': 'L0002', 'Score': '105' };
    const result = validateImportRow(row, mockClassLearners, 100, new Set());

    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('out of range'))).toBe(true);
  });

  it('flags negative scores', () => {
    const row = { 'Admission No': 'L0002', 'Score': '-10' };
    const result = validateImportRow(row, mockClassLearners, 100, new Set());

    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('out of range'))).toBe(true);
  });

  it('generates a valid downloadable Excel template', async () => {
    const buffer = await generateMarksTemplate('class-1', 'sub-1', mockClassLearners);
    expect(Buffer.isBuffer(buffer)).toBe(true);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const sheet = wb.getWorksheet('Marks');
    expect(sheet).toBeTruthy();
    expect(sheet.rowCount).toBe(4);
    expect(sheet.getRow(2).getCell(2).value).toBe('L0001');
  });

  it('parses complete Excel workbook and counts valid vs error rows', async () => {
    const testData = [
      { 'Admission No': 'L0001', 'Learner Name': 'Brian', 'Score': 85 },
      { 'Admission No': 'L0002', 'Learner Name': 'Faith', 'Score': 150 }, // Error: > 100
      { 'Admission No': 'L0003', 'Learner Name': 'Emmanuel', 'Score': 70 }
    ];
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Marks');
    ws.columns = Object.keys(testData[0]).map(key => ({ header: key, key }));
    ws.addRows(testData);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());

    const result = await parseMarksExcel(buffer, mockClassLearners, 100);
    expect(result.rows).toHaveLength(3);
    expect(result.validCount).toBe(2);
    expect(result.errorCount).toBe(1);
  });

  it('parses CSV marks using the same row validation', async () => {
    const csv = Buffer.from('Admission No,Learner Name,Score\nL0001,Brian Ouma,78\n');
    const result = await parseMarksExcel(csv, mockClassLearners, 100, '.csv');
    expect(result.validCount).toBe(1);
    expect(result.rows[0].admission_no).toBe('L0001');
    expect(result.rows[0].score).toBe(78);
  });
});
