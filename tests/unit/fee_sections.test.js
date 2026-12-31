import { describe, expect, it } from 'vitest';
import feeSections from '../../src/lib/fee-sections.js';

const { FEE_SECTIONS, normalizeFeeSections, formatFeeSections } = feeSections;

describe('fee section selection', () => {
  it('accepts multiple selections in the configured order', () => {
    expect(normalizeFeeSections(['food', 'tuition', 'food'])).toEqual(['tuition', 'food']);
  });

  it('expands the all choice to every fee section', () => {
    expect(normalizeFeeSections(['all'])).toEqual([...FEE_SECTIONS]);
  });

  it('rejects empty and unknown selections', () => {
    expect(normalizeFeeSections([])).toBeNull();
    expect(normalizeFeeSections(['uniform', 'unknown'])).toBeNull();
  });

  it('keeps the legacy tuition default and formats stored sections', () => {
    expect(normalizeFeeSections(undefined, { defaultToTuition: true })).toEqual(['tuition']);
    expect(formatFeeSections('Tuition, Food')).toBe('Tuition, Food');
  });
});
