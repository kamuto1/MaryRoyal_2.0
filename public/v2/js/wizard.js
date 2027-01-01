(function () {
  'use strict';
  function isSignInRedirect(response) {
    if (!response) return false;
    var path = new URL(response.url || location.href, location.href).pathname;
    return /\/(?:login|verify-2fa|setup-2fa|privacy\/accept|accounts\/change-password)$/.test(path);
  }
  async function readWizardJson(response) {
    if (isSignInRedirect(response)) throw new Error('Your session has expired. Sign in again to continue.');
    var text = await response.text();
    try { return JSON.parse(text); }
    catch (_) { throw new Error('The server returned an unexpected response. Refresh the page and try again.'); }
  }

  function initialise(form) {
    if (form.dataset.wizardReady === '1') return;
    var steps = Array.from(form.querySelectorAll('[data-wizard-step]'));
    if (!steps.length) return;
    form.dataset.wizardReady = '1';
    if (form.dataset.wizardFlow && !form.querySelector('input[name="_wizard_flow"]')) {
      var flow = document.createElement('input');
      flow.type = 'hidden';
      flow.name = '_wizard_flow';
      flow.value = form.dataset.wizardFlow;
      form.appendChild(flow);
    }
    if (form.dataset.wizardFlow && !form.querySelector('input[name="_wizard_instance"]')) {
      var instance = document.createElement('input');
      instance.type = 'hidden';
      instance.name = '_wizard_instance';
      instance.value = (window.crypto && typeof window.crypto.randomUUID === 'function')
        ? window.crypto.randomUUID()
        : String(Date.now()) + '-' + Math.random().toString(36).slice(2);
      form.appendChild(instance);
    }
    var current = 0;
    var back = form.querySelector('[data-wizard-back]');
    var next = form.querySelector('[data-wizard-next]');
    var confirm = form.querySelector('[data-wizard-confirm]');
    var label = form.querySelector('[data-wizard-step-label]');
    var name = form.querySelector('[data-wizard-step-name]');
    var status = form.querySelector('[data-wizard-status]');
    var progress = form.querySelector('[data-wizard-progress-bar]');
    var track = form.querySelector('[role="progressbar"][aria-label="Form steps"]');
    var verifiedSubmit = false;

    function render(focus) {
      steps.forEach(function (step, index) {
        step.hidden = index !== current;
        step.setAttribute('aria-hidden', index === current ? 'false' : 'true');
      });
      var total = steps.length;
      if (label) label.textContent = 'Step ' + (current + 1) + ' of ' + total;
      if (name) name.textContent = steps[current].dataset.stepName || '';
      if (progress) progress.style.width = ((current + 1) / total * 100) + '%';
      if (track) track.setAttribute('aria-valuenow', String(current + 1));
      if (back) back.hidden = current === 0;
      if (next) next.hidden = current === total - 1;
      if (confirm) confirm.hidden = current !== total - 1;
      if (status) status.textContent = '';
      steps[current].querySelectorAll('[data-wizard-review-for]').forEach(function (output) {
        var field = form.elements.namedItem(output.dataset.wizardReviewFor);
        var value = field && field.value;
        if (field && field.tagName === 'SELECT' && field.selectedOptions.length) value = field.selectedOptions[0].textContent;
        if (output.dataset.wizardReviewFor === 'amount' && Number.isFinite(Number(value)) && value !== '') {
          value = 'KES ' + new Intl.NumberFormat('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value));
        }
        if (output.dataset.wizardReviewFor === 'payment_date' && /^\d{4}-\d{2}-\d{2}$/.test(value || '')) {
          var paymentDate = new Date(value + 'T00:00:00Z');
          value = new Intl.DateTimeFormat('en-KE', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(paymentDate);
        }
        output.textContent = value || '—';
      });
      steps[current].querySelectorAll('[data-wizard-review-group]').forEach(function (output) {
        var selected = Array.from(form.querySelectorAll('[name="' + CSS.escape(output.dataset.wizardReviewGroup) + '"]:checked'))
          .filter(function (field) { return field.value !== 'all'; })
          .map(function (field) { return field.closest('label') ? field.closest('label').textContent.trim() : field.value; });
        output.textContent = selected.join(', ') || '—';
      });
      if (focus) {
        var heading = steps[current].querySelector('[data-wizard-heading]');
        if (heading) heading.focus();
        else {
          var field = steps[current].querySelector('input:not([type="hidden"]),select,textarea,button');
          if (field) field.focus();
        }
      }
    }

    function validateCurrent() {
      var fields = Array.from(steps[current].querySelectorAll('input,select,textarea'));
      for (var i = 0; i < fields.length; i += 1) {
        var field = fields[i];
        if (!field.checkValidity()) { field.reportValidity(); return false; }
      }
      return true;
    }

    async function verifyOnServer() {
      var endpoint = form.dataset.wizardValidate;
      if (!endpoint) return true;
      var submit = next;
      submit.disabled = true;
      submit.setAttribute('aria-busy', 'true');
      try {
        var body = new URLSearchParams(new FormData(form));
        body.set('_wizard_step', String(current + 1));
        var response = await fetch(endpoint, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, body: body });
        var result = await readWizardJson(response);
        if (!response.ok || !result.ok) throw new Error(result.message || 'Please check this step and try again.');
        if (result.options) {
          Object.keys(result.options).forEach(function (id) {
            var select = form.querySelector('#' + CSS.escape(id));
            if (!select) return;
            select.replaceChildren.apply(select, result.options[id].map(function (item) {
              var option = document.createElement('option'); option.value = item.value; option.textContent = item.label; return option;
            }));
          });
        }
        return true;
      } catch (error) {
        if (status) status.textContent = error.message || 'Step validation failed.';
        var alert = form.querySelector('[data-wizard-inline-error]');
        if (alert) { alert.hidden = false; alert.textContent = error.message || 'Step validation failed.'; }
        return false;
      } finally {
        submit.disabled = false;
        submit.removeAttribute('aria-busy');
      }
    }

    if (next) next.addEventListener('click', async function () {
      if (!validateCurrent() || !(await verifyOnServer())) return;
      current = Math.min(current + 1, steps.length - 1);
      render(true);
    });
    if (back) back.addEventListener('click', function () { current = Math.max(current - 1, 0); render(true); });
    form.addEventListener('submit', async function (event) {
      if (verifiedSubmit || !event.submitter || !event.submitter.matches('[data-wizard-confirm]')) return;
      if (!validateCurrent()) { event.preventDefault(); return; }
      if (!form.dataset.wizardValidate) return;
      event.preventDefault();
      var confirmButton = event.submitter;
      confirmButton.disabled = true;
      confirmButton.setAttribute('aria-busy', 'true');
      var valid = await verifyOnServer();
      confirmButton.disabled = false;
      confirmButton.removeAttribute('aria-busy');
      if (!valid) return;
      verifiedSubmit = true;
      form.requestSubmit(confirmButton);
    });
    form.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && form.closest('dialog')) form.closest('dialog').close();
    });
    render(false);
  }

  document.querySelectorAll('form[data-wizard]').forEach(initialise);
  document.addEventListener('DOMContentLoaded', function () { document.querySelectorAll('form[data-wizard]').forEach(initialise); });
  window.MRSInitWizard = initialise;
})();
