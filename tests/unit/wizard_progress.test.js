import { describe, expect, it } from 'vitest';
import { clearWizardProgress, hasWizardProgress, recordWizardStep } from '../../src/lib/wizard-progress.js';

function request(flow = 'fee', userId = 'staff-1') {
  return { session: { user: { id: userId } }, body: { _wizard_flow: flow, _wizard_instance: 'instance-1' } };
}

describe('server wizard progression', () => {
  it('rejects skipped steps and final submission before earlier steps', () => {
    const req = request();
    expect(recordWizardStep(req, 'fee', 2, 3)).toBe(false);
    expect(hasWizardProgress(req, 'fee', 3)).toBe(false);
    expect(recordWizardStep(req, 'fee', 1, 3)).toBe(true);
    expect(hasWizardProgress(req, 'fee', 3)).toBe(false);
  });

  it('allows the final request after every earlier step succeeds, then clears state', () => {
    const req = request();
    expect(recordWizardStep(req, 'fee', 1, 3)).toBe(true);
    expect(recordWizardStep(req, 'fee', 2, 3)).toBe(true);
    expect(hasWizardProgress(req, 'fee', 3)).toBe(true);
    clearWizardProgress(req, 'fee');
    expect(hasWizardProgress(req, 'fee', 3)).toBe(false);
  });

  it('requires the single feedback step before a final submission', () => {
    const req = request('anonymous-feedback');
    expect(hasWizardProgress(req, 'anonymous-feedback', 1)).toBe(false);
    expect(recordWizardStep(req, 'anonymous-feedback', 1, 1)).toBe(true);
    expect(hasWizardProgress(req, 'anonymous-feedback', 1)).toBe(true);
  });
});
