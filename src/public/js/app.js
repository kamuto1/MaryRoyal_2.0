/**
 * Mary Royal School — progressive enhancement helpers.
 * Every page remains usable with JavaScript disabled:
 * toggles fall back to plain radio/checkbox inputs and normal form submits.
 */
(function () {
  'use strict';

  /* Confirmation for destructive or bulk actions. */
  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (form.matches('form[data-confirm]') && !window.confirm(form.getAttribute('data-confirm'))) {
      event.preventDefault();
    }
    if (!form.matches('form[action="/login"]')) return;
    var button = form.querySelector('[data-login-submit]');
    if (!button || button.disabled) return;
    var spinner = button.querySelector('[data-login-spinner]');
    var label = button.querySelector('[data-login-submit-label]');
    var progress = form.querySelector('[data-login-progress]');
    form.setAttribute('aria-busy', 'true');
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-label', 'Signing in securely');
    if (spinner) spinner.hidden = false;
    if (label) label.textContent = 'Signing in securely…';
    if (progress) {
      progress.hidden = false;
      progress.textContent = 'Checking your account…';
    }
  });

  /* Show/hide password on the login form (CSP-safe delegated listener). */
  document.addEventListener('click', function (event) {
    var button = event.target.closest('[data-password-toggle]');
    if (!button) return;
    var input = document.getElementById(button.getAttribute('data-password-toggle'));
    if (!input) return;
    var reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    button.textContent = reveal ? 'Hide' : 'Show';
    button.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
  });

  /* Print buttons work even when inline handlers are blocked by a strict CSP. */
  document.addEventListener('click', function (event) {
    var button = event.target.closest('[data-print]');
    if (button) { event.preventDefault(); window.print(); }
  });

  /* Copy the one-time temporary password. The value stays selectable without JS. */
  document.addEventListener('click', function (event) {
    var button = event.target.closest('[data-copy]');
    if (!button) return;
    var source = document.querySelector(button.getAttribute('data-copy'));
    if (!source || !navigator.clipboard) return;
    navigator.clipboard.writeText(source.textContent.trim()).then(function () {
      var label = button.textContent;
      button.textContent = 'Copied';
      window.setTimeout(function () { button.textContent = label; }, 2000);
    });
  });

  /* Attendance: two-state toggles backed by hidden inputs. */
  document.querySelectorAll('[data-attendance-row]').forEach(function (row) {
    var input = row.querySelector('input[type="hidden"]');
    var buttons = row.querySelectorAll('[data-attendance-value]');
    buttons.forEach(function (button) {
      button.addEventListener('click', function () {
        if (!input) return;
        input.value = button.getAttribute('data-attendance-value');
        buttons.forEach(function (other) { other.classList.remove('is-active'); });
        button.classList.add('is-active');
      });
    });
  });

  /* Mark absent: clears the score field so a blank means "absent", never zero. */
  document.querySelectorAll('[data-absent-toggle]').forEach(function (checkbox) {
    checkbox.addEventListener('change', function () {
      var row = checkbox.closest('tr');
      var score = row && row.querySelector('input[type="number"]');
      if (!score) return;
      if (checkbox.checked) {
        score.dataset.previous = score.value;
        score.value = '';
        score.disabled = true;
      } else {
        score.disabled = false;
        if (score.dataset.previous) score.value = score.dataset.previous;
      }
    });
  });

  /* Apply one rating to every learner in the class. */
  var rateAll = document.querySelector('[data-rate-all]');
  if (rateAll) {
    rateAll.addEventListener('change', function () {
      document.querySelectorAll('select[data-rating]').forEach(function (select) {
        if (!select.disabled) select.value = rateAll.value;
      });
    });
  }

  /* Select every pending candidate for a bulk action. */
  document.querySelectorAll('[data-select-all]').forEach(function (master) {
    master.addEventListener('change', function () {
      var scope = master.closest('form') || document;
      scope.querySelectorAll('input[data-selectable]').forEach(function (box) {
        box.checked = master.checked;
      });
    });
  });

  /* Inline edit for curriculum candidates. */
  document.querySelectorAll('[data-edit-toggle]').forEach(function (control) {
    control.addEventListener('click', function () {
      var card = control.closest('.candidate-card');
      if (!card) return;
      card.classList.toggle('show-edit');
      var input = card.querySelector('.edit-inline');
      if (card.classList.contains('show-edit') && input) input.focus();
    });
  });

  /* Keep the hidden accept field in step with an edited candidate. */
  document.querySelectorAll('.edit-inline[data-mirror]').forEach(function (input) {
    input.addEventListener('input', function () {
      var target = document.getElementById(input.getAttribute('data-mirror'));
      if (target) target.value = input.value;
    });
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        event.target.closest('.candidate-card').classList.remove('show-edit');
      }
    });
  });
})();
