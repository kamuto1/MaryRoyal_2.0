/* Mary Royal School — v2 shell interactions. Vanilla JS, no dependencies. */
(function () {
  'use strict';

  var doc = document;
  var root = doc.documentElement;
  var FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function $(sel, ctx) { return (ctx || doc).querySelector(sel); }
  function $all(sel, ctx) { return Array.prototype.slice.call((ctx || doc).querySelectorAll(sel)); }
  function isTyping(target) {
    if (!target) return false;
    var tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }
  function trapFocus(container, event) {
    if (event.key !== 'Tab') return;
    var items = $all(FOCUSABLE, container).filter(function (el) { return el.offsetParent !== null || el === doc.activeElement; });
    if (!items.length) { event.preventDefault(); return; }
    var first = items[0];
    var last = items[items.length - 1];
    if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  /* ---------------- Theme (cookie persisted) ---------------- */
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme(theme, persist) {
    root.dataset.theme = theme;
    if (persist) {
      root.dataset.themePreference = 'user';
      doc.cookie = 'mrs-theme=' + theme + '; path=/; max-age=31536000; SameSite=Lax';
    }
    $all('[data-v2-theme-toggle]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(theme === 'dark'));
      var label = btn.querySelector('.v2-theme-label');
      if (label) label.textContent = theme === 'dark' ? 'Light appearance' : 'Dark appearance';
    });
    var meta = doc.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0B1220' : '#2563EB');
  }
  applyTheme(root.dataset.theme === 'dark' ? 'dark' : 'light', false);
  $all('[data-v2-theme-toggle]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark', true);
    });
  });
  if (media && media.addEventListener) {
    media.addEventListener('change', function (event) {
      if (root.dataset.themePreference !== 'user' && !/(?:^|;\s*)mrs-theme=/.test(doc.cookie)) {
        applyTheme(event.matches ? 'dark' : 'light', false);
      }
    });
  }

  /* ---------------- Sidebar collapse ---------------- */
  var sidebar = $('[data-v2-sidebar]');
  var sidebarToggle = $('[data-v2-sidebar-toggle]');
  function setSidebarCollapsed(collapsed, persist) {
    if (!sidebar) return;
    sidebar.classList.toggle('is-collapsed', collapsed);
    doc.body.classList.toggle('v2-sidebar-collapsed', collapsed);
    root.dataset.sidebarCollapsed = collapsed ? 'true' : 'false';
    if (sidebarToggle) {
      sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
      sidebarToggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    }
    if (persist) { try { localStorage.setItem('mrs-sidebar-collapsed', collapsed ? '1' : '0'); } catch (_) {} }
    if (persist) root.dataset.sidebarReady = 'true';
  }
  if (sidebar && sidebarToggle) {
    var savedCollapsed = false;
    try { savedCollapsed = localStorage.getItem('mrs-sidebar-collapsed') === '1'; } catch (_) {}
    setSidebarCollapsed(savedCollapsed, false);
    requestAnimationFrame(function () { root.dataset.sidebarReady = 'true'; });
    sidebarToggle.addEventListener('click', function () {
      setSidebarCollapsed(!sidebar.classList.contains('is-collapsed'), true);
    });
  }

  /* ---------------- Mobile sheets (More and notifications) ---------------- */
  function bindSheet(sheetSelector, openSelector, closeSelector) {
    var sheet = $(sheetSelector);
    if (!sheet) return;
    var opener = null;
    function open(trigger) {
      opener = trigger || null;
      sheet.hidden = false;
      doc.body.style.overflow = 'hidden';
      if (opener) opener.setAttribute('aria-expanded', 'true');
      var target = sheet.querySelector(closeSelector + ':not(.v2-sheet__backdrop)') || sheet.querySelector(FOCUSABLE);
      if (target) window.setTimeout(function () { target.focus(); }, 30);
    }
    function close() {
      if (sheet.hidden) return;
      sheet.hidden = true;
      doc.body.style.overflow = '';
      if (opener) {
        opener.setAttribute('aria-expanded', 'false');
        opener.focus();
      }
    }
    $all(openSelector).forEach(function (btn) { btn.addEventListener('click', function () { open(btn); }); });
    $all(closeSelector, sheet).forEach(function (btn) { btn.addEventListener('click', close); });
    sheet.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
      trapFocus(sheet.querySelector('.v2-sheet__panel') || sheet, event);
    });
  }
  bindSheet('[data-v2-sheet]', '[data-v2-more-open]', '[data-v2-sheet-close]');
  bindSheet('[data-v2-notifications-sheet]', '[data-v2-notifications-open]', '[data-v2-notifications-close]');

  /* ---------------- Consistent mobile back navigation ---------------- */
  $all('[data-v2-history-back]').forEach(function (link) {
    link.addEventListener('click', function (event) {
      var referrer = doc.referrer;
      if (!referrer) return;
      try {
        var previous = new URL(referrer, window.location.href);
        if (previous.origin === window.location.origin && previous.href !== window.location.href) {
          event.preventDefault();
          window.history.back();
        }
      } catch (_) {}
    });
  });

  /* ---------------- Search dialog (mobile + desktop) ---------------- */
  var searchRoot = $('[data-v2-search]');
  if (searchRoot) {
    var searchInput = $('[data-v2-search-input]', searchRoot);
    var searchList = $('[data-v2-search-results]', searchRoot);
    var searchStatus = $('[data-v2-search-status]', searchRoot);
    var searchHint = $('[data-v2-search-hint]', searchRoot);
    var searchSeq = 0;
    var searchTimer = null;
    var searchResults = [];
    var searchActive = -1;
    var searchOpener = null;

    function openSearch(trigger) {
      searchOpener = trigger || doc.activeElement;
      searchRoot.hidden = false;
      doc.body.style.overflow = 'hidden';
      window.setTimeout(function () { searchInput.focus(); searchInput.select(); }, 30);
    }
    function closeSearch() {
      if (searchRoot.hidden) return;
      searchRoot.hidden = true;
      doc.body.style.overflow = '';
      if (searchOpener && searchOpener.focus) searchOpener.focus();
    }
    function clearResults(message) {
      searchResults = [];
      searchActive = -1;
      searchList.innerHTML = '';
      searchInput.setAttribute('aria-expanded', 'false');
      searchInput.setAttribute('aria-busy', 'false');
      searchInput.removeAttribute('aria-activedescendant');
      searchStatus.textContent = message || '';
    }
    function setActive(index) {
      var options = $all('[role="option"]', searchList);
      options.forEach(function (option, i) {
        var selected = i === index;
        option.setAttribute('aria-selected', String(selected));
        if (selected && option.scrollIntoView) option.scrollIntoView({ block: 'nearest' });
      });
      searchActive = index;
      var active = options[index];
      if (active) searchInput.setAttribute('aria-activedescendant', active.id);
      else searchInput.removeAttribute('aria-activedescendant');
    }
    function renderResults(items) {
      searchResults = items;
      searchList.innerHTML = '';
      items.forEach(function (item, index) {
        var link = doc.createElement('a');
        link.className = 'v2-search__result';
        link.id = 'v2-search-option-' + index;
        link.href = item.href;
        link.setAttribute('role', 'option');
        link.setAttribute('aria-selected', 'false');
        link.tabIndex = -1;
        var badge = doc.createElement('span');
        badge.className = 'v2-search__result-icon';
        badge.setAttribute('aria-hidden', 'true');
        badge.textContent = (item.category || '').split(' ').map(function (w) { return w.charAt(0); }).join('').slice(0, 2) || '•';
        var text = doc.createElement('span');
        text.className = 'v2-search__result-text';
        var strong = doc.createElement('strong');
        strong.textContent = item.label || '';
        var small = doc.createElement('small');
        small.textContent = [item.category, item.detail].filter(Boolean).join(' · ');
        text.appendChild(strong);
        text.appendChild(small);
        link.appendChild(badge);
        link.appendChild(text);
        link.addEventListener('click', function () { closeSearch(); });
        var li = doc.createElement('li');
        li.appendChild(link);
        searchList.appendChild(li);
      });
      var expanded = items.length > 0;
      searchInput.setAttribute('aria-expanded', String(expanded));
      searchActive = -1;
      searchInput.removeAttribute('aria-activedescendant');
      if (searchHint) searchHint.hidden = expanded;
    }
    function runSearch(term) {
      var seq = ++searchSeq;
      if (term.length < 2) {
        clearResults(term ? 'Type at least 2 characters to search.' : '');
        if (searchHint) searchHint.hidden = false;
        return;
      }
      searchInput.setAttribute('aria-busy', 'true');
      fetch('/api/global-search?q=' + encodeURIComponent(term), {
        credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store'
      })
        .then(function (response) { if (!response.ok) throw new Error('Search failed'); return response.json(); })
        .then(function (payload) {
          if (seq !== searchSeq) return;
          var items = (payload && payload.results) || [];
          renderResults(items);
          searchInput.setAttribute('aria-busy', 'false');
          searchStatus.textContent = items.length
            ? items.length + ' suggestion' + (items.length === 1 ? '' : 's') + ' found.'
            : 'No matching results found.';
        })
        .catch(function () {
          if (seq !== searchSeq) return;
          clearResults('Search is unavailable right now. Please try again.');
        });
    }
    $all('[data-v2-search-open]').forEach(function (btn) {
      btn.addEventListener('click', function () { openSearch(btn); });
    });
    $all('[data-v2-search-close]', searchRoot).forEach(function (btn) {
      btn.addEventListener('click', closeSearch);
    });
    searchInput.addEventListener('input', function () {
      var term = searchInput.value.trim();
      clearTimeout(searchTimer);
      searchTimer = window.setTimeout(function () { runSearch(term); }, 220);
    });
    searchInput.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown' && searchResults.length) {
        event.preventDefault();
        setActive(Math.min(searchActive + 1, searchResults.length - 1));
      } else if (event.key === 'ArrowUp' && searchResults.length) {
        event.preventDefault();
        setActive(Math.max(searchActive - 1, 0));
      } else if (event.key === 'Enter' && searchActive >= 0 && searchResults[searchActive]) {
        event.preventDefault();
        window.location.assign(searchResults[searchActive].href);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeSearch();
      }
    });
    searchRoot.addEventListener('keydown', function (event) {
      if (event.key === 'Tab') trapFocus(searchRoot.querySelector('.v2-search__panel') || searchRoot, event);
    });
    doc.addEventListener('keydown', function (event) {
      if (searchRoot.hidden && !isTyping(event.target) && !event.altKey && !event.ctrlKey && !event.metaKey && (event.key === '/' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'))) {
        event.preventDefault();
        openSearch(doc.activeElement);
      } else if (!searchRoot.hidden && event.key === 'Escape') {
        closeSearch();
      }
    });
  }

  /* ---------------- Desktop popovers ---------------- */
  function closePopovers(except) {
    $all('[data-v2-popover-toggle]').forEach(function (btn) {
      var name = btn.getAttribute('data-v2-popover-toggle');
      var pop = $('[data-v2-popover="' + name + '"]');
      if (!pop || pop === except) return;
      pop.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    });
  }
  $all('[data-v2-popover-toggle]').forEach(function (btn) {
    var name = btn.getAttribute('data-v2-popover-toggle');
    var pop = $('[data-v2-popover="' + name + '"]');
    if (!pop) return;
    btn.addEventListener('click', function (event) {
      event.stopPropagation();
      var willOpen = pop.hidden;
      closePopovers(pop);
      pop.hidden = !willOpen;
      btn.setAttribute('aria-expanded', String(willOpen));
    });
    pop.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); btn.focus(); }
    });
    doc.addEventListener('click', function (event) {
      if (!pop.hidden && !pop.contains(event.target) && !btn.contains(event.target)) {
        pop.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
      }
    });
  });

  /* ---------------- Flash toasts ---------------- */
  function dismissToast(el) {
    if (!el || el.classList.contains('is-leaving')) return;
    el.classList.add('is-leaving');
    window.setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 220);
  }
  $all('[data-v2-toast]').forEach(function (toast) {
    var timer = null;
    function start() { clearTimeout(timer); timer = window.setTimeout(function () { dismissToast(toast); }, 7000); }
    function pause() { clearTimeout(timer); }
    toast.addEventListener('mouseenter', pause);
    toast.addEventListener('focusin', pause);
    toast.addEventListener('mouseleave', start);
    toast.addEventListener('focusout', start);
    var close = $('[data-v2-toast-dismiss]', toast);
    if (close) close.addEventListener('click', function () { pause(); dismissToast(toast); });
    start();
  });
  window.v2Toast = function (message, tone) {
    var stack = $('.v2-toast-stack');
    if (!stack) {
      stack = doc.createElement('div');
      stack.className = 'v2-toast-stack';
      stack.setAttribute('aria-live', 'polite');
      doc.body.appendChild(stack);
    }
    var toast = doc.createElement('div');
    toast.className = 'v2-toast ' + (tone === 'danger' ? 'v2-toast--danger' : 'v2-toast--success');
    toast.setAttribute('role', tone === 'danger' ? 'alert' : 'status');
    var body = doc.createElement('div');
    body.className = 'v2-toast__body';
    body.textContent = message;
    var close = doc.createElement('button');
    close.type = 'button';
    close.className = 'v2-toast__close';
    close.setAttribute('aria-label', 'Dismiss message');
    close.innerHTML = '&times;';
    close.addEventListener('click', function () { dismissToast(toast); });
    toast.appendChild(body);
    toast.appendChild(close);
    stack.appendChild(toast);
    window.setTimeout(function () { dismissToast(toast); }, 6000);
  };

  /* ---------------- Confirm before sign out ---------------- */
  var confirmDialog = doc.getElementById('logoutConfirmDialog');
  var pendingForm = null;
  if (confirmDialog && typeof confirmDialog.showModal === 'function') {
    doc.addEventListener('submit', function (event) {
      var form = event.target;
      if (!form.matches || !form.matches('form[data-confirm-signout]')) return;
      if (form.dataset.confirmed === '1') return;
      event.preventDefault();
      pendingForm = form;
      confirmDialog.returnValue = '';
      confirmDialog.showModal();
    });
    confirmDialog.addEventListener('close', function () {
      if (confirmDialog.returnValue === 'confirm' && pendingForm) {
        pendingForm.dataset.confirmed = '1';
        HTMLFormElement.prototype.submit.call(pendingForm);
      }
      pendingForm = null;
    });
  }

  /* ---------------- Generic confirm for destructive actions ---------------- */
  doc.addEventListener('submit', function (event) {
    var form = event.target;
    if (!form.matches || !form.matches('form[data-v2-confirm]')) return;
    var message = form.getAttribute('data-v2-confirm') || 'Are you sure?';
    if (!window.confirm(message)) event.preventDefault();
  });

  /* ---------------- Password visibility ---------------- */
  doc.addEventListener('click', function (event) {
    var btn = event.target.closest('[data-v2-password-toggle], [data-password-toggle]');
    if (!btn) return;
    var target = btn.getAttribute('data-v2-password-toggle') || btn.getAttribute('data-password-toggle');
    var input = doc.getElementById(target);
    if (!input) return;
    var show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.setAttribute('aria-pressed', String(show));
    var hiddenIcon = btn.querySelector('.v2-password__icon--hidden');
    var visibleIcon = btn.querySelector('.v2-password__icon--visible');
    if (hiddenIcon || visibleIcon) {
      if (hiddenIcon) hiddenIcon.hidden = show;
      if (visibleIcon) visibleIcon.hidden = !show;
    } else {
      btn.textContent = show ? 'Hide' : 'Show';
    }
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });

  /* ---------------- Login submit progress ---------------- */
  $all('form[data-v2-login-form]').forEach(function (form) {
    form.addEventListener('submit', async function (event) {
      if (form.dataset.submitting === '1') return;
      if (typeof form.checkValidity === 'function' && !form.checkValidity()) return;
      form.dataset.submitting = '1';
      var button = form.querySelector('[data-login-submit]');
      var spinner = form.querySelector('[data-login-spinner]');
      var label = form.querySelector('[data-login-submit-label]');
      var progress = doc.querySelector('[data-login-progress]');
      var progressCopy = progress && progress.querySelector('[data-login-progress-copy]');
      if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
      if (spinner) spinner.hidden = false;
      if (label) label.textContent = 'Signing in…';
      if (progress) {
        progress.hidden = false;
        if (progressCopy) progressCopy.textContent = 'Checking your school account and signing you in securely…';
      }

      event.preventDefault();
      try {
        var response = await fetch(form.action, {
          method: 'POST',
          body: new URLSearchParams(new FormData(form)),
          credentials: 'same-origin',
          headers: { Accept: 'application/json' }
        });
        var responseBody = await response.text();
        var result = null;
        try { result = JSON.parse(responseBody); } catch (_) { /* Server-rendered error page is the no-JS fallback. */ }
        if (result && result.success && (result.redirect === '/verify-2fa' || result.redirect === '/setup-2fa')) {
          var factorResponse = await fetch(result.redirect, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
          if (!factorResponse.ok) throw new Error('Could not load the verification step.');
          var markup = await factorResponse.text();
          var parsed = new DOMParser().parseFromString(markup, 'text/html');
          var nextCard = parsed.querySelector('.v2-auth__card');
          var currentCard = form.closest('.v2-auth__card');
          if (!nextCard || !currentCard) throw new Error('Could not load the verification step.');
          nextCard.classList.add('v2-auth__card--arriving');
          currentCard.replaceWith(doc.importNode(nextCard, true));
          var replacement = doc.querySelector('.v2-auth__card');
          history.pushState({ mrsAuthStep: true }, '', result.redirect);
          if (parsed.title) doc.title = parsed.title;
          if (replacement) {
            window.requestAnimationFrame(function () { replacement.classList.remove('v2-auth__card--arriving'); });
            var heading = replacement.querySelector('#verify-title, #setup-title');
            var token = replacement.querySelector('[data-v2-otp], input[autocomplete="one-time-code"]');
            if (heading) { heading.setAttribute('tabindex', '-1'); heading.focus(); }
            else if (token) token.focus();
            replacement.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
          return;
        }
        if (result && result.success && result.redirect) {
          window.location.assign(result.redirect);
          return;
        }
        if (responseBody) {
          var errorDoc = new DOMParser().parseFromString(responseBody, 'text/html');
          var errorCard = errorDoc.querySelector('.v2-auth__card');
          var oldCard = form.closest('.v2-auth__card');
          if (errorCard && oldCard) oldCard.replaceWith(doc.importNode(errorCard, true));
          var alert = doc.querySelector('.v2-auth__card [role="alert"]');
          if (alert) alert.focus();
        } else {
          throw new Error(result && result.message || 'Sign in failed.');
        }
      } catch (error) {
        // Keep the regular server-rendered form as the reliable fallback.
        form.dataset.submitting = '0';
        form.submit();
      }
    });
  });

  /* ---------------- Copy to clipboard buttons ---------------- */
  $all('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = doc.querySelector(btn.getAttribute('data-copy'));
      if (!target) return;
      var text = (target.textContent || '').trim();
      var done = function () {
        var original = btn.innerHTML;
        btn.textContent = 'Copied';
        window.setTimeout(function () { btn.innerHTML = original; }, 1800);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(function () {});
      }
    });
  });

  /* ---------------- OTP / code inputs: digits only ---------------- */
  $all('input[data-v2-otp]').forEach(function (input) {
    input.addEventListener('input', function () {
      var clean = input.value.replace(/[^0-9A-Za-z]/g, '');
      if (clean !== input.value) input.value = clean;
    });
  });

  /* ---------------- Notifications polling ---------------- */
  if (doc.body.hasAttribute('data-live-notifications')) {
    var notifTimer = null;
    var notifInFlight = false;
    var notifDelay = 60000;
    function updateNotifications(counts) {
      var total = 0;
      Object.keys(counts || {}).forEach(function (key) { total += Number(counts[key] || 0); });
      $all('[data-notification-badge]').forEach(function (badge) {
        var count = Number(counts[badge.getAttribute('data-notification-badge')] || 0);
        var isNavBadge = badge.classList.contains('v2-nav__badge') || badge.classList.contains('v2-badge');
        badge.hidden = count < 1;
        if (isNavBadge) badge.textContent = count > 99 ? '99+' : String(count || '');
        else badge.textContent = count > 9 ? '9+' : String(count || '');
        badge.setAttribute('aria-label', count + ' unread notifications');
      });
      $all('[data-notification-dot]').forEach(function (dot) { dot.hidden = total < 1; });
      $all('[data-v2-bell-total]').forEach(function (badge) {
        badge.hidden = total < 1;
        badge.textContent = total > 9 ? '9+' : String(total || '');
      });
      var empty = $('[data-v2-bell-empty]');
      if (empty) empty.hidden = total > 0;
    }
    function schedulePoll(delay) {
      if (doc.hidden) return;
      clearTimeout(notifTimer);
      var jittered = delay >= 5000 ? Math.round(delay * (0.85 + Math.random() * 0.3)) : delay;
      notifTimer = window.setTimeout(pollNotifications, jittered);
    }
    function pollNotifications() {
      if (doc.hidden || notifInFlight) return;
      notifInFlight = true;
      fetch('/api/notifications/poll', { credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' })
        .then(function (response) {
          if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json')) throw new Error('Notification request failed');
          return response.json();
        })
        .then(function (result) {
          if (result && result.counts) updateNotifications(result.counts);
          notifDelay = 60000;
          schedulePoll(notifDelay);
        })
        .catch(function () {
          notifDelay = Math.min(Math.round(notifDelay * 1.7), 60000);
          schedulePoll(notifDelay);
        })
        .then(function () { notifInFlight = false; });
    }
    var initialBell = $('[data-v2-bell-total]');
    if (initialBell) {
      // compute the initial total from the rendered badges
      var initial = 0;
      $all('.v2-nav__badge, .v2-badge--brand[data-notification-badge]').forEach(function (b) { initial += Number(b.textContent) || 0; });
      if (initial > 0) { initialBell.hidden = false; initialBell.textContent = initial > 9 ? '9+' : String(initial); }
    }
    doc.addEventListener('visibilitychange', function () {
      if (!doc.hidden) schedulePoll(200); else clearTimeout(notifTimer);
    });
    schedulePoll(1500 + Math.round(Math.random() * 6000));
  }

  /* ---------------- PWA: service worker + install prompt ---------------- */
  if ('serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () { /* offline shell is progressive enhancement */ });
    });
  }
  var installBanner = $('[data-v2-install]');
  var deferredInstall = null;
  var INSTALL_DISMISS_KEY = 'mrs-install-dismissed';
  function installDismissed() {
    try { return localStorage.getItem(INSTALL_DISMISS_KEY) === '1'; } catch (_) { return false; }
  }
  function hideInstall(remember) {
    if (installBanner) installBanner.hidden = true;
    if (remember) { try { localStorage.setItem(INSTALL_DISMISS_KEY, '1'); } catch (_) {} }
  }
  if (installBanner) {
    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      deferredInstall = event;
      // Only offer inside the signed-in app shell, and only if never dismissed.
      if (!$('[data-v2-more-open]') || installDismissed()) return;
      installBanner.hidden = false;
    });
    var installAccept = $('[data-v2-install-accept]', installBanner);
    var installDismiss = $('[data-v2-install-dismiss]', installBanner);
    if (installAccept) installAccept.addEventListener('click', function () {
      if (!deferredInstall) { hideInstall(true); return; }
      deferredInstall.prompt();
      deferredInstall.userChoice.then(function () { deferredInstall = null; hideInstall(true); }).catch(function () { hideInstall(false); });
    });
    if (installDismiss) installDismiss.addEventListener('click', function () { hideInstall(true); });
    window.addEventListener('appinstalled', function () { hideInstall(true); });
  }

  /* ---------------- Design-system demo bindings (/v2/dev/components) ---------------- */
  $all('[data-v2-demo-toast]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var tone = btn.getAttribute('data-v2-demo-toast');
      if (window.v2Toast) window.v2Toast(btn.getAttribute('data-v2-demo-message') || 'Saved.', tone);
    });
  });
  doc.addEventListener('click', function (event) {
    var openButton = event.target.closest('[data-v2-open-dialog]');
    if (openButton) {
      var targetDialog = doc.getElementById(openButton.getAttribute('data-v2-open-dialog'));
      if (targetDialog && typeof targetDialog.showModal === 'function') targetDialog.showModal();
      return;
    }
    var closeButton = event.target.closest('[data-v2-dialog-close]');
    if (closeButton) {
      var dialog = closeButton.closest('dialog');
      if (dialog && typeof dialog.close === 'function') dialog.close();
    }
  });
  $all('dialog.v2-dialog').forEach(function (dialog) {
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog && typeof dialog.close === 'function') dialog.close();
    });
  });
  $all('form[data-v2-confirm]').forEach(function (form) {
    form.addEventListener('submit', function (event) {
      if (!window.confirm(form.getAttribute('data-v2-confirm'))) event.preventDefault();
    });
  });
  $all('[data-v2-toggle-hidden]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = doc.getElementById(btn.getAttribute('data-v2-toggle-hidden'));
      if (target) target.hidden = !target.hidden;
    });
  });

  /* ---------------- Auto-submit forms on select change ---------------- */
  $all('form[data-v2-auto-submit] select').forEach(function (select) {
    select.addEventListener('change', function () {
      var form = select.closest('form');
      if (form) form.requestSubmit();
    });
  });
})();
