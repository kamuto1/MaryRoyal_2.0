'use strict';

function recordWizardStep(req, flow, step, totalSteps) {
  const stepNumber = Number(step);
  const instance = String(req.body?._wizard_instance || '');
  if (!req.session || !flow || !instance || !Number.isInteger(stepNumber) || stepNumber < 1 || stepNumber > totalSteps) return false;
  if (!req.session._wizardProgress) req.session._wizardProgress = {};
  const key = `${req.session.user?.id || 'anonymous'}:${flow}:${instance}`;
  const progress = new Set(req.session._wizardProgress[key] || []);
  if (stepNumber > 1 && !progress.has(stepNumber - 1)) return false;
  progress.add(stepNumber);
  for (const completed of [...progress]) if (completed > stepNumber) progress.delete(completed);
  req.session._wizardProgress[key] = [...progress];
  const keys = Object.keys(req.session._wizardProgress);
  for (const stale of keys.slice(0, Math.max(0, keys.length - 40))) delete req.session._wizardProgress[stale];
  return true;
}

function hasWizardProgress(req, flow, totalSteps) {
  if (!req.body || req.body._wizard_flow !== flow) return true;
  const instance = String(req.body._wizard_instance || '');
  if (!instance) return false;
  const key = `${req.session?.user?.id || 'anonymous'}:${flow}:${instance}`;
  const completed = new Set(req.session?._wizardProgress?.[key] || []);
  if (totalSteps === 1 && !completed.has(1)) return false;
  for (let step = 1; step < totalSteps; step += 1) if (!completed.has(step)) return false;
  return true;
}

function hasWizardStep(req, flow, step) {
  const instance = String(req.body?._wizard_instance || '');
  if (!instance) return false;
  const key = `${req.session?.user?.id || 'anonymous'}:${flow}:${instance}`;
  return (req.session?._wizardProgress?.[key] || []).includes(Number(step));
}

function clearWizardProgress(req, flow) {
  const instance = String(req.body?._wizard_instance || '');
  if (!instance || !req.session?._wizardProgress) return;
  delete req.session._wizardProgress[`${req.session.user?.id || 'anonymous'}:${flow}:${instance}`];
}

function guardWizardSubmission(req, res, flow, totalSteps, message, view = 'error.njk') {
  if (!hasWizardProgress(req, flow, totalSteps)) {
    if (view === 'redirect') res.status(400).redirect(message);
    else res.status(400).render(view, { title: 'Incomplete form', message, code: 400, flash_error: message, formData: req.body });
    return true;
  }
  return null;
}

function wizardStepResponse(req, res, flow, step, totalSteps, payload = {}) {
  if (!recordWizardStep(req, flow, step, totalSteps)) return res.status(400).json({ ok: false, message: 'Complete the earlier steps in order before continuing.' });
  const send = () => res.json({ ok: true, ...payload });
  if (typeof req.session?.save !== 'function') return send();
  return req.session.save((error) => {
    if (error) return res.status(500).json({ ok: false, message: 'Could not save this step. Please retry.' });
    return send();
  });
}

module.exports = { clearWizardProgress, guardWizardSubmission, hasWizardProgress, hasWizardStep, recordWizardStep, wizardStepResponse };
