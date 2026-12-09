import { describe, expect, it } from 'vitest';
import {
  FeeScheduleValidationError,
  calculateTotals,
  calculateUniformTotal,
  parseFeeScheduleInput
} from '../../src/lib/grade-fee-schedule.js';
import { createPdf } from '../../src/lib/grade-fee-schedule-pdf.js';
import { PDFParse } from 'pdf-parse';

const input = {
  fee_items: JSON.stringify([
    { label: 'School fee', term1: 4000, term2: 4000, term3: 3700, condition: 'Termly' },
    { label: 'Lunch', term1: 3200, term2: 3200, term3: 3000, condition: 'Termly' },
    { label: 'Diary', term1: 300, term2: 0, term3: 0, condition: 'Yearly' },
    { label: 'Report book', term1: 250, term2: 0, term3: 0, condition: 'Yearly' },
    { label: 'Development fee', term1: 500, term2: 500, term3: 0, condition: 'Yearly' },
    { label: 'Activity fee', term1: 1000, term2: 0, term3: 0, condition: 'Yearly' },
    { label: 'Assessment', term1: 200, term2: 200, term3: 200, condition: 'Termly' },
    { label: 'AGM', term1: 0, term2: 700, term3: 0, condition: 'Yearly' }
  ]),
  uniform_items: JSON.stringify([{ label: 'Tracksuit', amount: 2500 }]),
  new_learner_fees: JSON.stringify([{ label: 'Admission fee', amount: 2000 }]),
  optional_items: JSON.stringify([{ label: 'Swimming', amount: 300, frequency: 'per month' }]),
  payment_methods: JSON.stringify([{ paybill: '272492', account: '119888', active: true }]),
  payment_note: 'Proof of payment is required.',
  payment_phone: '0718216374',
  requirements: JSON.stringify([{
    category: 'Textbooks',
    item: 'English activities',
    specification: 'Spotlight English activities',
    publisher: 'Spotlight',
    quantity: '1',
    unit: 'book',
    term: 'Term 1',
    required: true
  }])
};

describe('grade fee schedule', () => {
  it('validates line items and calculates the supplied term and uniform totals', () => {
    const schedule = parseFeeScheduleInput(input);
    expect(calculateTotals(schedule.feeItems)).toEqual({
      termTotals: [9450, 8600, 6900],
      yearTotal: 24950
    });
    expect(calculateUniformTotal(schedule.uniformItems)).toBe(2500);
  });

  it('rejects invalid requirement categories and malformed item amounts', () => {
    expect(() => parseFeeScheduleInput({
      ...input,
      requirements: JSON.stringify([{
        category: 'Invalid',
        item: 'Book',
        required: true
      }])
    })).toThrow(FeeScheduleValidationError);
    expect(() => parseFeeScheduleInput({
      ...input,
      uniform_items: JSON.stringify([{ label: 'Uniform', amount: -1 }])
    })).toThrow(FeeScheduleValidationError);
  });

  it('generates a school-branded PDF containing fees, payment details, and requirements', async () => {
    const parsed = parseFeeScheduleInput(input);
    const schedule = {
      fee_items: parsed.feeItems,
      uniform_items: parsed.uniformItems,
      new_learner_fees: parsed.newLearnerFees,
      optional_items: parsed.optionalItems,
      payment_methods: parsed.paymentMethods,
      payment_note: parsed.paymentNote,
      payment_phone: parsed.paymentPhone,
      requirements: parsed.requirements,
      grade: 3,
      year: 2027,
      version: 1,
      updated_at: new Date('2027-01-01T00:00:00Z')
    };
    const pdf = await createPdf(schedule);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');

    const parser = new PDFParse({ data: pdf });
    let result;
    try {
      result = await parser.getText();
    } finally {
      await parser.destroy();
    }
    const text = result.pages.map(page => page.text).join('\n');
    expect(text).toContain('MARY ROYAL SCHOOL');
    expect(text).toContain('P.O. Box 7774 - 40100, Kisumu - Kenya');
    expect(text).toContain('KES 24,950');
    expect(text).toContain('272492');
    expect(text).toContain('English activities');
  });
});
