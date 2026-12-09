import { describe, expect, it } from 'vitest';
import { generateReceiptPdf } from '../../src/lib/receipt-pdf.js';

describe('fee receipt PDF', () => {
  it('creates a printable Mary Royal School receipt with payment and balance details', async () => {
    const pdf = await generateReceiptPdf({
      receipt_no: 'REC-2027-0001',
      receipt_date: '2027-02-12',
      payment_date: '2027-02-10',
      learner_name: 'Achieng Otieno',
      admission_no: 'MRS-001',
      class_name: 'Grade 4',
      method: 'mpesa',
      fee_section: 'tuition',
      reference: 'MPESA-123',
      received_by_name: 'Accounts Office',
      amount: 12500
    }, {
      payYear: 2027,
      totalFee: 50000,
      totalPaid: 25000,
      balanceRemaining: 25000
    });

    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const parsed = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise;
    expect(parsed.numPages).toBe(1);
    const page = await parsed.getPage(1);
    const text = (await page.getTextContent()).items.map(item => item.str).join(' ');
    expect(text).toContain('MARY ROYAL SCHOOL');
    expect(text).toContain('REC-2027-0001');
    expect(text).toContain('P.O. Box 7774');
    expect(text).toContain('maryroyalschool81@gmail.com');
    expect(text).toContain('Achieng Otieno');
    expect(text).toContain('Grade 4');
    expect(text).toContain('Academic Year 2027');
    expect(text).toContain('PAYMENT DATE');
    expect(text).toContain('PAYMENT METHOD');
    expect(text).toContain('FEE CATEGORY');
    expect(text).toContain('MPESA-123');
    expect(text).toContain('Accounts Office');
    expect(text).toContain('KES 12,500.00');
    expect(text).toContain('Total paid to date');
    expect(text).toContain('Balance due');
  });
});
