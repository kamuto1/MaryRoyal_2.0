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
    event.preventDefault();
    var button = form.querySelector('[data-login-submit]');
    if (!button || button.disabled) return;
    var spinner = button.querySelector('[data-login-spinner]');
    var label = button.querySelector('[data-login-submit-label]');
    var card = form.closest('.auth-card');
    var progress = card ? card.querySelector('[data-login-progress]') : null;
    var originalLabel = label ? label.textContent : 'Sign in securely';
    function showProgress(message, kind) {
      if (!progress) return;
      progress.hidden = false;
      progress.className = 'auth-login-progress alert alert-' + kind;
      progress.setAttribute('role', kind === 'danger' ? 'alert' : 'status');
      progress.textContent = message;
      progress.focus();
    }
    function unlockButton() {
      form.removeAttribute('aria-busy');
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.removeAttribute('aria-label');
      if (spinner) spinner.hidden = true;
      if (label) label.textContent = originalLabel;
    }
    form.setAttribute('aria-busy', 'true');
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-label', 'Signing in securely');
    if (spinner) spinner.hidden = false;
    if (label) label.textContent = 'Signing in securely…';
    showProgress('Checking your account…', 'info');

    fetch(form.action, {
      method: 'POST',
      body: new URLSearchParams(new FormData(form)),
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    }).then(function (response) {
      var contentType = response.headers.get('content-type') || '';
      if (contentType.indexOf('application/json') !== -1) {
        return response.json().then(function (result) {
          if (!response.ok || !result.success || !result.redirect) throw new Error('Sign in could not be completed. Please try again.');
          var destination = new URL(result.redirect, window.location.origin);
          if (destination.origin !== window.location.origin) throw new Error('Sign in could not be completed. Please try again.');
          showProgress(result.message || 'Sign in successful. Opening your account…', 'success');
          if (label) label.textContent = destination.pathname.indexOf('/verify-2fa') === 0 || destination.pathname.indexOf('/setup-2fa') === 0
            ? 'Continue to verification…' : 'Opening your account…';
          window.setTimeout(function () { window.location.assign(destination.href); }, 3000);
        });
      }
      return response.text().then(function (html) {
        var documentResult = new DOMParser().parseFromString(html, 'text/html');
        var error = documentResult.querySelector('.alert-danger');
        showProgress(error ? error.textContent.trim() : 'Sign in failed. Check your details and try again.', 'danger');
        unlockButton();
      });
    }).catch(function (error) {
      showProgress(error.message || 'Could not reach the sign-in service. Check your connection and try again.', 'danger');
      unlockButton();
    });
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

  /* Poll the authenticated user's notification inbox without refreshing the page. */
  (function () {
    var body = document.body;
    var stack = document.getElementById('live-notification-stack');
    if (!body || !body.hasAttribute('data-live-notifications') || !stack) return;

    var cursor = {
      created_at: body.getAttribute('data-notification-cursor-time') || new Date().toISOString(),
      id: body.getAttribute('data-notification-cursor-id') || '00000000-0000-0000-0000-000000000000'
    };
    var seen = new Set();
    var timer = null;
    var inFlight = false;
    var retryMs = 12000;
    var stopped = false;
    var sectionTitles = {
      attendance: 'Attendance update', complaints: 'Complaint update', curriculum: 'Curriculum update',
      diary: 'New diary message', exams: 'Assessment update', feedback: 'Feedback update',
      leave: 'Leave update', 'lesson-plans': 'Lesson plan update', messages: 'New message',
      schemes: 'Scheme update', support: 'Support update', welfare: 'Welfare update'
    };

    function updateBadges(counts) {
      var hasUnread = false;
      document.querySelectorAll('[data-notification-badge]').forEach(function (badge) {
        var count = Number(counts[badge.getAttribute('data-notification-badge')] || 0);
        hasUnread = hasUnread || count > 0;
        badge.hidden = count < 1;
        badge.textContent = count > 9 ? '9+' : String(count || '');
        badge.setAttribute('aria-label', count + ' unread notifications');
        badge.title = count + ' unread notification' + (count === 1 ? '' : 's');
      });
      document.querySelectorAll('[data-notification-dot]').forEach(function (dot) {
        dot.hidden = !hasUnread;
      });
    }

    function showNotification(item) {
      if (!item || !item.id || seen.has(item.id)) return;
      seen.add(item.id);
      if (seen.size > 400) seen.delete(seen.values().next().value);

      var toast = document.createElement('div');
      toast.className = 'toast toast-success live-notification-toast';
      toast.setAttribute('role', 'status');
      var content = document.createElement('div');
      content.className = 'toast-body';
      var title = document.createElement('strong');
      title.textContent = sectionTitles[item.section] || 'New notification';
      var message = document.createElement('span');
      message.textContent = String(item.message || 'There is a new update.');
      content.appendChild(title);
      content.appendChild(message);
      if (item.href) {
        var link = document.createElement('a');
        link.className = 'live-notification-open';
        link.href = item.href;
        link.textContent = 'Open';
        content.appendChild(link);
      }
      var dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.className = 'live-notification-dismiss';
      dismiss.setAttribute('aria-label', 'Dismiss notification');
      dismiss.textContent = '×';
      toast.appendChild(content);
      toast.appendChild(dismiss);
      stack.prepend(toast);

      var dismissTimer;
      function scheduleDismiss() {
        clearTimeout(dismissTimer);
        dismissTimer = window.setTimeout(function () {
          toast.classList.add('toast-leaving');
          window.setTimeout(function () { toast.remove(); }, 250);
        }, 9000);
      }
      function pauseDismiss() { clearTimeout(dismissTimer); }
      toast.addEventListener('mouseenter', pauseDismiss);
      toast.addEventListener('focusin', pauseDismiss);
      toast.addEventListener('mouseleave', scheduleDismiss);
      toast.addEventListener('focusout', scheduleDismiss);
      dismiss.addEventListener('click', function () { pauseDismiss(); toast.remove(); });
      scheduleDismiss();

      while (stack.children.length > 4) stack.lastElementChild.remove();
    }

    function schedule(delay) {
      if (stopped || document.hidden) return;
      clearTimeout(timer);
      timer = window.setTimeout(poll, delay);
    }

    function poll() {
      if (stopped || document.hidden) return;
      if (inFlight) {
        schedule(500);
        return;
      }
      inFlight = true;
      var url = new URL('/api/notifications/poll', window.location.origin);
      url.searchParams.set('since', cursor.created_at);
      url.searchParams.set('id', cursor.id);
      fetch(url.href, { credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' })
        .then(function (response) {
          if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json')) {
            throw new Error('Notification request failed');
          }
          return response.json();
        })
        .then(function (result) {
          (result.notifications || []).forEach(showNotification);
          if (result.counts) updateBadges(result.counts);
          if (result.cursor && result.cursor.created_at && result.cursor.id) cursor = result.cursor;
          retryMs = 12000;
          schedule(result.hasMore ? 100 : retryMs);
        })
        .catch(function () {
          retryMs = Math.min(Math.round(retryMs * 1.7), 60000);
          schedule(retryMs);
        })
        .finally(function () { inFlight = false; });
    }

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) schedule(100);
      else clearTimeout(timer);
    });
    poll();
  })();
})();
