'use strict';

import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import learningFiles from '../../src/lib/learning-files.js';

const { detectContentType, safeFileName } = learningFiles;

describe('learning attachment validation', () => {
  it('accepts a PDF with a matching file signature', async () => {
    expect(await detectContentType({
      originalname: 'worksheet.pdf',
      size: 12,
      buffer: Buffer.from('%PDF-1.7\n%%EOF')
    })).toBe('application/pdf');
  });

  it('rejects files whose extension does not match their content', async () => {
    await expect(detectContentType({
      originalname: 'worksheet.pdf', size: 4, buffer: Buffer.from('nope')
    })).rejects.toThrow(/does not match/);
    await expect(detectContentType({
      originalname: 'payload.exe', size: 4, buffer: Buffer.from('MZ00')
    })).rejects.toThrow(/Choose a PDF/);
  });

  it('checks Office documents for the matching document structure', async () => {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('word/document.xml', '<document/>');
    const buffer = await zip.generateAsync({ type: 'nodebuffer' });
    expect(await detectContentType({ originalname: 'lesson.docx', size: buffer.length, buffer }))
      .toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    await expect(detectContentType({ originalname: 'lesson.xlsx', size: buffer.length, buffer }))
      .rejects.toThrow(/does not match/);
  });

  it('sanitizes download names and strips path segments', () => {
    expect(safeFileName('..\\private\\answers final.pdf')).toBe('answers final.pdf');
    expect(safeFileName('')).toBe('learning-file');
  });
});
