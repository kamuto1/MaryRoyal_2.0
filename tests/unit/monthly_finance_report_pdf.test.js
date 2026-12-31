import { describe, expect, it } from 'vitest';
import { generateMonthlyFinancePdf } from '../../src/lib/monthly-finance-report-pdf.js';

describe('monthly finance report PDF', () => {
  it('generates a readable report for a month with and without payments', async () => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    for (const payments of [[], [{ payment_date: '2027-01-03', amount: 12500, method: 'mpesa', receipt_no: 'MRR-2027-000001', learner_name: 'Mary Akinyi', admission_no: 'L0001' }]]) {
      const pdf = await generateMonthlyFinancePdf({ year: 2027, month: 1, payments });
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      const parsed = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise;
      expect(parsed.numPages).toBe(1);
      const page = await parsed.getPage(1);
      const text = (await page.getTextContent()).items.map(item => item.str).join(' ');
      expect(text).toContain('MONTHLY FINANCE REPORT');
      expect(text).toContain('January 2027');
      expect(text).toContain(payments.length ? 'MRR-2027-000001' : 'No payments were recorded');
    }
  });
});
