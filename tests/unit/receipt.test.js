import { describe, it, expect } from 'vitest';
import { generateReceiptNumber } from '../../src/routes/finance';

describe('Sequential Receipt Number Generation (Section 7.12)', () => {
  it('generates sequential receipt numbers in REC-YYYY-0001 format', async () => {
    // Mock database runner returning previous receipt
    const mockDbWithPrevious = {
      query: async (sql, params) => {
        if (sql.includes('SELECT receipt_no FROM receipts')) {
          return { rows: [{ receipt_no: 'REC-2026-0042' }] };
        }
        return { rows: [] };
      }
    };

    const nextReceipt = await generateReceiptNumber(mockDbWithPrevious, 2026);
    expect(nextReceipt).toBe('REC-2026-0043');
  });

  it('generates REC-YYYY-0001 when starting a new year or sequence with zero receipts', async () => {
    const mockDbEmpty = {
      query: async (sql, params) => {
        if (sql.includes('SELECT receipt_no FROM receipts')) {
          return { rows: [] };
        }
        if (sql.includes('COUNT(*)')) {
          return { rows: [{ count: '0' }] };
        }
        return { rows: [] };
      }
    };

    const firstReceipt = await generateReceiptNumber(mockDbEmpty, 2026);
    expect(firstReceipt).toBe('REC-2026-0001');
  });

  it('handles rollover from 999 to 1000 properly with zero-padding', async () => {
    const mockDbRoll = {
      query: async (sql) => {
        if (sql.includes('SELECT receipt_no FROM receipts')) {
          return { rows: [{ receipt_no: 'REC-2026-0999' }] };
        }
        return { rows: [] };
      }
    };

    const next = await generateReceiptNumber(mockDbRoll, 2026);
    expect(next).toBe('REC-2026-1000');
  });
});
