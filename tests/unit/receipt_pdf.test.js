import { describe, expect, it } from 'vitest';
import { generateReceiptPdf } from '../../src/lib/receipt-pdf.js';

describe('fee receipt PDF', () => {
  it('creates a printable Mary Royal School receipt with payment and balance details', async () => {
    const pdf = await generateReceiptPdf({
      receipt_no: 'MRR-2027-000001',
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
      balanceRemaining: 25000,
      term: 1,
      feeItems: [{ description: 'Tuition', category: 'Termly', amount: 50000 }],
      generatedAt: '2027-02-12'
    });

    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const parsed = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise;
    expect(parsed.numPages).toBe(1);
    const page = await parsed.getPage(1);
    const text = (await page.getTextContent()).items.map(item => item.str).join(' ');
    expect(text).toContain('MARY ROYAL PRIMARY & JUNIOR SCHOOL');
    expect(text).toContain('MRR-2027-000001');
    expect(text).toContain('P.O. Box 40100');
    expect(text).toContain('maryroyalschool81@gmail.com');
    expect(text).toContain('Achieng Otieno');
    expect(text).toContain('Grade 4');
    expect(text).toContain('Term 1');
    expect(text).toContain('DATE RECEIVED');
    expect(text).toContain('PAYMENT METHOD');
    expect(text).toContain('INVOICE PARTICULARS');
    expect(text).toContain('MPESA-123');
    expect(text).toContain('Accounts Office');
    expect(text).toContain('KES 12,500.00');
    expect(text).toContain('Total invoice');
    expect(text).toContain('Remaining term balance');
  });
});
