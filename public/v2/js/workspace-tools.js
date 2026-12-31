(function () {
  'use strict';
  var timer, controller, generation = 0;
  function filterUrl(form) {
    var url = new URL(form.action, location.href);
    url.search = new URLSearchParams(new FormData(form)).toString();
    return url;
  }
  function patchContent(oldNode, newNode, form) {
    if (oldNode === form || oldNode.isEqualNode(newNode)) return;
    if (oldNode.nodeType !== newNode.nodeType || oldNode.nodeName !== newNode.nodeName) {
      oldNode.replaceWith(newNode.cloneNode(true));
      return;
    }
    if (oldNode.nodeType === Node.TEXT_NODE || oldNode.nodeType === Node.COMMENT_NODE) {
      oldNode.nodeValue = newNode.nodeValue;
      return;
    }
    if (oldNode.nodeType !== Node.ELEMENT_NODE) return;
    var keepOpen = oldNode.tagName === 'DETAILS' ? oldNode.open : null;
    Array.from(oldNode.attributes).forEach(function (attr) {
      if (!newNode.hasAttribute(attr.name)) oldNode.removeAttribute(attr.name);
    });
    Array.from(newNode.attributes).forEach(function (attr) {
      if (oldNode.getAttribute(attr.name) !== attr.value) oldNode.setAttribute(attr.name, attr.value);
    });
    if (keepOpen !== null) oldNode.open = keepOpen;
    var oldChildren = Array.from(oldNode.childNodes);
    var newChildren = Array.from(newNode.childNodes);
    var shared = Math.min(oldChildren.length, newChildren.length);
    for (var i = 0; i < shared; i++) patchContent(oldChildren[i], newChildren[i], form);
    for (var j = shared; j < oldChildren.length; j++) oldChildren[j].remove();
    for (var k = shared; k < newChildren.length; k++) oldNode.append(newChildren[k].cloneNode(true));
  }
  async function update(form, url, changeUrl) {
    var current = ++generation;
    if (controller) controller.abort();
    controller = new AbortController();
    try {
      var response = await fetch(url, {
        credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        headers: { 'X-MRS-Fragment': 'main' }
      });
      if (!response.ok || response.redirected) return;
      var html = await response.text();
      if (current !== generation || !form.isConnected) return;
      var parsed = new DOMParser().parseFromString(html, 'text/html');
      var next = parsed.querySelector('main#main');
      var replacement = next && next.querySelector('form[data-live-filter]');
      var main = document.querySelector('main#main');
      if (!replacement || !main) return;
      var active = document.activeElement;
      var focused = form.contains(active);
      var start = focused && typeof active.selectionStart === 'number' ? active.selectionStart : null;
      var end = focused && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
      var fieldName = focused ? active.name : '';
      var oldDetails = form.closest('details');
      var newDetails = replacement.closest('details');
      if (oldDetails && newDetails) newDetails.open = oldDetails.open;
      patchContent(main, next, form);
      if (focused && fieldName) {
        var field = form.elements.namedItem(fieldName);
        if (field && field.focus) {
          field.focus({ preventScroll: true });
          if (start !== null && field.setSelectionRange) field.setSelectionRange(start, end);
        }
      }
      if (changeUrl) history.replaceState(history.state, '', url.pathname + url.search);
    } catch (error) {
      if (error.name !== 'AbortError') console.warn('List refresh unavailable', error);
    }
  }
  document.addEventListener('submit', function (event) {
    var form = event.target.closest('form[data-live-filter]');
    if (!form) return;
    event.preventDefault();
    clearTimeout(timer);
    update(form, filterUrl(form), true);
  });
  document.addEventListener('input', function (event) {
    var form = event.target.closest('form[data-live-filter]');
    if (!form || !event.target.matches('input[type="text"], input[type="search"]')) return;
    clearTimeout(timer);
    timer = setTimeout(function () { update(form, filterUrl(form), true); }, 400);
  });
  document.addEventListener('change', function (event) {
    var form = event.target.closest('form[data-live-filter]');
    if (!form || !event.target.matches('select, input[type="date"]')) return;
    clearTimeout(timer);
    update(form, filterUrl(form), true);
  });
  document.addEventListener('submit', async function (event) {
    var form = event.target.closest('form[data-v2-async-approve]');
    if (!form) return;
    event.preventDefault();
    var button = form.querySelector('button[type="submit"]');
    if (form.dataset.submitting === '1') return;
    form.dataset.submitting = '1';
    if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
    try {
      var response = await fetch(form.action, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { Accept: 'application/json', 'X-MRS-Async': 'curriculum-approve' },
        body: new FormData(form)
      });
      var result = await response.json();
      if (!response.ok || !result.ok || !result.refreshUrl) throw new Error(result.message || 'Approval could not be completed.');
      var refresh = await fetch(result.refreshUrl, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'text/html' } });
      if (!refresh.ok || refresh.redirected) throw new Error('Approval was saved. Refresh the page to see the latest status.');
      var html = await refresh.text();
      var parsed = new DOMParser().parseFromString(html, 'text/html');
      var nextMain = parsed.querySelector('main#main');
      var currentMain = document.querySelector('main#main');
      if (!nextMain || !currentMain) throw new Error('Approval was saved. Refresh the page to see the latest status.');
      currentMain.replaceWith(nextMain);
      if (parsed.title) document.title = parsed.title;
      history.replaceState(history.state, '', result.refreshUrl);
    } catch (error) {
      if (button) { button.disabled = false; button.removeAttribute('aria-busy'); }
      form.dataset.submitting = '';
      var message = document.createElement('p');
      message.className = 'v2-alert v2-alert--danger';
      message.setAttribute('role', 'alert');
      message.textContent = error.message || 'Approval could not be completed.';
      form.insertAdjacentElement('beforebegin', message);
    }
  });
  document.addEventListener('click', function (event) {
    var link = event.target.closest('a[href]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    var form = link.closest('form[data-live-filter]');
    if (form && new URL(link.href).pathname === location.pathname) {
      event.preventDefault();
      var url = new URL(link.href);
      var values = url.searchParams;
      Array.from(form.elements).forEach(function (field) {
        if (field.name) field.value = values.get(field.name) || '';
      });
      update(form, url, true);
      return;
    }
    if (!link.dataset.modalPage) return;
    event.preventDefault();
    var dialog = document.createElement('dialog');
    dialog.className = 'v2-workspace-dialog' + (link.dataset.modalSize === 'compact' ? ' v2-workspace-dialog--compact' : '');
    dialog.setAttribute('aria-label', link.dataset.modalPage);
    var bar = document.createElement('div');
    bar.className = 'v2-workspace-dialog__bar';
    var title = document.createElement('strong');
    title.textContent = link.dataset.modalPage;
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'v2-btn v2-btn--secondary v2-btn--sm';
    close.textContent = 'Close';
    close.addEventListener('click', function () { dialog.close(); });
    bar.append(title, close);
    var frame = document.createElement('iframe');
    frame.title = link.dataset.modalPage;
    frame.src = link.href;
    var initialUrl = new URL(link.href, location.href);
    var pageChanged = false;
    var paymentConfirmationShown = false;
    frame.addEventListener('load', function () {
      try {
        frame.contentDocument.documentElement.classList.add('v2-embedded');
        var current = new URL(frame.contentWindow.location.href);
        pageChanged = current.origin === location.origin && (current.pathname !== initialUrl.pathname || current.search !== initialUrl.search);
        if (current.origin === location.origin && initialUrl.pathname === '/finance/payments/record' && /^\/finance\/receipts\/[^/]+$/.test(current.pathname)) {
          if (!paymentConfirmationShown) {
            paymentConfirmationShown = true;
            if (typeof window.v2Toast === 'function') window.v2Toast('Payment confirmed. The official receipt is ready.', 'success');
            window.setTimeout(function () { if (dialog.open) dialog.close(); }, 2600);
          }
        }
      } catch (_) {}
    });
    dialog.append(bar, frame);
    document.body.append(dialog);
    dialog.addEventListener('close', function () {
      dialog.remove();
      if (pageChanged) location.reload();
      else link.focus();
    });
    dialog.showModal();
  });
  setInterval(function () {
    if (document.hidden || document.querySelector('dialog[open]') ||
        document.activeElement && document.activeElement.matches('input, textarea, select')) return;
    var form = document.querySelector('form[data-live-filter]');
    if (form) update(form, filterUrl(form), false);
  }, 30000);
})();
