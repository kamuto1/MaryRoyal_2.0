import { describe, it, expect } from 'vitest';
import { generateReceiptNumber } from '../../src/routes/finance';

describe('Sequential Receipt Number Generation (Section 7.12)', () => {
  it('generates sequential receipt numbers in MRR-YYYY-000001 format', async () => {
    // Mock database runner returning previous receipt
    const mockDbWithPrevious = {
      query: async (sql, params) => {
        if (sql.includes('SELECT receipt_no FROM receipts')) {
          return { rows: [{ receipt_no: 'MRR-2026-000042' }] };
        }
        return { rows: [] };
      }
    };

    const nextReceipt = await generateReceiptNumber(mockDbWithPrevious, 2026);
    expect(nextReceipt).toBe('MRR-2026-000043');
  });

  it('starts each year at MRR-YYYY-000001', async () => {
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
    expect(firstReceipt).toBe('MRR-2026-000001');
  });

  it('handles rollover from 999 to 1000 properly with zero-padding', async () => {
    const mockDbRoll = {
      query: async (sql) => {
        if (sql.includes('SELECT receipt_no FROM receipts')) {
          return { rows: [{ receipt_no: 'MRR-2026-000999' }] };
        }
        return { rows: [] };
      }
    };

    const next = await generateReceiptNumber(mockDbRoll, 2026);
    expect(next).toBe('MRR-2026-001000');
  });
});
