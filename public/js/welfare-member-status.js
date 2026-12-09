'use strict';

(function () {
  var section = document.querySelector('[data-welfare-status-endpoint]');
  if (!section) return;

  var badges = Array.from(section.querySelectorAll('[data-welfare-application-status]'));
  var message = section.querySelector('[data-welfare-status-message]');
  var endpoint = section.dataset.welfareStatusEndpoint;
  var timer = null;
  var inFlight = false;
  var stopped = false;
  var retryMs = 30000;
  var statusClasses = ['badge-success', 'badge-danger', 'badge-warning'];
  var labels = {
    pending: 'Pending',
    approved: 'Approved',
    active: 'Active',
    paid_out: 'Paid out',
    declined: 'Declined',
    settled: 'Settled',
    defaulted: 'Defaulted'
  };
  var classByStatus = {
    pending: 'badge-warning',
    approved: 'badge-success',
    active: 'badge-success',
    paid_out: 'badge-success',
    declined: 'badge-danger',
    settled: 'badge-success',
    defaulted: 'badge-danger'
  };

  function hasPendingApplications() {
    return badges.some(function (badge) {
      return badge.dataset.status === 'pending';
    });
  }

  function setMessage(text) {
    if (!message) return;
    message.textContent = text;
    message.hidden = !text;
  }

  function schedule(delay) {
    if (stopped || document.hidden || !hasPendingApplications()) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(poll, delay);
  }

  function updateStatuses(applications) {
    var statusById = new Map(applications.map(function (application) {
      return [application.id, application.status];
    }));
    var changed = false;

    badges.forEach(function (badge) {
      var status = statusById.get(badge.dataset.applicationId);
      if (!labels[status]) return;

      if (badge.dataset.status !== status) {
        badge.dataset.status = status;
        badge.textContent = labels[status];
        badge.classList.remove.apply(badge.classList, statusClasses);
        badge.classList.add(classByStatus[status]);
        changed = true;
      }
    });

    if (changed) setMessage('Application status updated.');
  }

  function poll() {
    if (stopped || document.hidden || !hasPendingApplications()) return;
    if (inFlight) {
      schedule(1000);
      return;
    }

    inFlight = true;
    fetch(endpoint, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    })
      .then(function (response) {
        if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json')) {
          throw new Error('Welfare status request failed');
        }
        return response.json();
      })
      .then(function (result) {
        if (!result || !Array.isArray(result.applications)) {
          throw new Error('Welfare status response was invalid');
        }
        updateStatuses(result.applications);
        retryMs = 30000;
        if (!hasPendingApplications()) stopped = true;
        else schedule(retryMs + Math.round(Math.random() * 5000));
      })
      .catch(function () {
        setMessage('Could not refresh application statuses. Retrying automatically.');
        retryMs = Math.min(retryMs * 2, 120000);
        schedule(retryMs);
      })
      .finally(function () {
        inFlight = false;
      });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) window.clearTimeout(timer);
    else schedule(100);
  });

  if (hasPendingApplications()) schedule(1500 + Math.round(Math.random() * 2000));
})();
