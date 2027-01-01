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
  async function refreshBackgroundMain(focusHref) {
    var currentMain = document.querySelector('main#main');
    if (!currentMain) return;
    try {
      var response = await fetch(location.pathname + location.search, {
        credentials: 'same-origin', cache: 'no-store', headers: { 'X-MRS-Fragment': 'main' }
      });
      if (!response.ok || response.redirected) return;
      var parsed = new DOMParser().parseFromString(await response.text(), 'text/html');
      var nextMain = parsed.querySelector('main#main');
      if (nextMain && currentMain.isConnected) {
        currentMain.replaceWith(nextMain);
        if (focusHref) {
          var focusTarget = Array.from(document.querySelectorAll('a[data-modal-page][href]')).find(function (item) {
            return item.href === focusHref;
          });
          if (focusTarget) focusTarget.focus({ preventScroll: true });
        }
      }
    } catch (error) { console.warn('Payment saved; finance list refresh will retry on the next visit.', error); }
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
    var initialUrl = new URL(link.href, location.href);
    var paymentWizard = initialUrl.pathname === '/finance/payments/record';
    var dialog = document.createElement('dialog');
    dialog.className = 'v2-workspace-dialog' + (link.dataset.modalSize === 'compact' ? ' v2-workspace-dialog--compact' : '') + (paymentWizard ? ' v2-workspace-dialog--payment' : '');
    dialog.setAttribute('aria-label', link.dataset.modalPage);
    var bar = document.createElement('div');
    bar.className = 'v2-workspace-dialog__bar';
    var title = document.createElement('strong');
    title.textContent = link.dataset.modalPage;
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'v2-workspace-dialog__close';
    close.setAttribute('aria-label', 'Close dialog');
    close.textContent = '×';
    bar.append(title, close);
    var body = document.createElement('div');
    body.className = 'v2-workspace-dialog__content';
    var openState = { mrsModal: true, path: location.pathname + location.search };
    var closedFromPop = false;
    var closing = false;
    function restoreFocus() {
      dialog.remove();
      if (history.state && history.state.mrsModal) history.back();
      if (link.isConnected) link.focus({ preventScroll: true });
    }
    function closeDialog(fromPop) {
      if (!dialog.open || closing) return;
      closing = true;
      closedFromPop = Boolean(fromPop);
      dialog.close();
    }
    close.addEventListener('click', function () { closeDialog(false); });
    dialog.addEventListener('cancel', function (e) { e.preventDefault(); closeDialog(false); });
    dialog.addEventListener('click', function (e) { if (e.target === dialog) closeDialog(false); });
    dialog.addEventListener('close', function () {
      if (!closedFromPop && history.state && history.state.mrsModal) history.back();
      if (link.isConnected) link.focus({ preventScroll: true });
      setTimeout(function () {
        dialog.remove();
        if (dialog.dataset.refreshBackgroundOnClose === '1') refreshBackgroundMain(link.href);
      }, 0);
    });
    if (paymentWizard) {
      body.setAttribute('aria-live', 'polite');
      body.innerHTML = '<p class="v2-small v2-muted" role="status">Loading payment form…</p>';
    } else {
      var frame = document.createElement('iframe');
      frame.title = link.dataset.modalPage;
      frame.src = link.href;
      frame.addEventListener('load', function () { try { frame.contentDocument.documentElement.classList.add('v2-embedded'); } catch (_) {} });
      body.append(frame);
    }
    dialog.append(bar, body);
    document.body.append(dialog);
    dialog.showModal();
    history.pushState(openState, '', location.pathname + location.search);
    if (paymentWizard) {
      fetch(initialUrl, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'text/html' } })
        .then(function (response) { if (!response.ok) throw new Error('Payment form could not be loaded.'); return response.text(); })
        .then(function (html) {
          if (!dialog.open) return;
          var parsed = new DOMParser().parseFromString(html, 'text/html');
          var form = parsed.querySelector('#payment-form');
          if (!form) throw new Error('Payment form is unavailable.');
          body.replaceChildren(form.cloneNode(true));
          var liveForm = body.querySelector('#payment-form');
          var learnerSearch = liveForm.querySelector('#learner_search');
          var learnerId = liveForm.querySelector('#learner_id');
          var learnerOptions = Array.from(liveForm.querySelectorAll('#learner-options option'));
          function syncLearner() {
            var match = learnerOptions.find(function (option) { return option.value === learnerSearch.value; });
            learnerId.value = match ? match.dataset.learnerId : '';
            learnerSearch.setCustomValidity(learnerSearch.value.trim() && !match ? 'Choose a learner from the matching suggestions.' : '');
          }
          learnerSearch.addEventListener('input', syncLearner);
          learnerSearch.addEventListener('change', syncLearner);
          syncLearner();
          var allSections = liveForm.querySelector('[data-fee-sections-all]');
          var feeSections = Array.from(liveForm.querySelectorAll('[data-fee-section]'));
          function syncAllFeeSections() {
            var count = feeSections.filter(function (field) { return field.checked; }).length;
            if (!allSections) return;
            allSections.checked = count === feeSections.length;
            allSections.indeterminate = count > 0 && count < feeSections.length;
          }
          if (allSections) allSections.addEventListener('change', function () {
            feeSections.forEach(function (field) { field.checked = allSections.checked; });
            allSections.indeterminate = false;
          });
          feeSections.forEach(function (field) { field.addEventListener('change', syncAllFeeSections); });
          syncAllFeeSections();
          var promptButton = document.createElement('button');
          promptButton.type = 'button'; promptButton.className = 'v2-btn v2-btn--secondary v2-btn--sm';
          promptButton.textContent = 'Prompt parent via M-Pesa';
          promptButton.dataset.modalMpesaOpen = '1';
          var paymentStep = liveForm.querySelector('[data-wizard-step][data-step-name="Payment details"]');
          var promptActions = document.createElement('div');
          promptActions.className = 'v2-workspace-dialog__payment-tools';
          promptActions.append(promptButton);
          if (paymentStep) paymentStep.append(promptActions);
          if (window.MRSInitWizard) window.MRSInitWizard(liveForm);
          body.addEventListener('click', function (clickEvent) {
            if (!clickEvent.target.closest('[data-modal-mpesa-open]')) return;
            if (body.dataset.modalMpesaOpened === '1') return;
            body.dataset.modalMpesaOpened = '1';
            fetch('/finance/mpesa/prompt', { credentials: 'same-origin', cache: 'no-store' })
              .then(function (response) { if (!response.ok) throw new Error('M-Pesa prompt form could not be loaded.'); return response.text(); })
              .then(function (promptHtml) {
                var promptDoc = new DOMParser().parseFromString(promptHtml, 'text/html');
                var promptForm = promptDoc.querySelector('#mpesa-prompt-form');
                if (!promptForm) throw new Error('M-Pesa prompt form is unavailable.');
                var back = document.createElement('button'); back.type = 'button'; back.className = 'v2-btn v2-btn--secondary'; back.textContent = 'Back to payment details';
                back.addEventListener('click', function () {
                  body.dataset.modalMpesaOpened = '0';
                  title.textContent = 'Record fee payment';
                  body.replaceChildren(liveForm);
                });
                body.replaceChildren(back, promptForm.cloneNode(true));
                title.textContent = 'Prompt parent to pay';
                var livePrompt = body.querySelector('#mpesa-prompt-form');
                var promptSearch = livePrompt.querySelector('#mpesa-learner-search');
                var promptLearner = livePrompt.querySelector('#mpesa-learner');
                var promptOptions = Array.from(livePrompt.querySelectorAll('#mpesa-learner-options option'));
                promptSearch.addEventListener('input', function () {
                  var match = promptOptions.find(function (option) { return option.value.toLocaleLowerCase() === promptSearch.value.trim().toLocaleLowerCase(); });
                  promptLearner.value = match ? match.dataset.id : '';
                });
                livePrompt.addEventListener('submit', function (submitEvent) {
                  submitEvent.preventDefault();
                  var status = livePrompt.querySelector('#mpesa-prompt-status');
                  var submit = livePrompt.querySelector('button[type="submit"]');
                  var label = livePrompt.querySelector('[data-prompt-label]');
                  submit.disabled = true; submit.setAttribute('aria-busy', 'true');
                  if (label) label.textContent = 'Waiting for payment…';
                  status.hidden = false; status.className = 'v2-callout'; status.textContent = 'Sending the prompt. Approve it on the parent’s phone.';
                  fetch(livePrompt.action, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, body: new URLSearchParams(new FormData(livePrompt)) })
                    .then(function (response) { return response.json().then(function (result) { if (!response.ok) throw new Error(result.error || 'M-Pesa prompt failed.'); return result; }); })
                    .then(function (result) {
                      status.className = 'v2-callout v2-callout--success'; status.textContent = result.message || 'Prompt sent. Waiting for the parent to approve it on their phone.';
                      return (async function () {
                        var settled = false;
                        for (var i = 0; i < 90; i += 1) {
                          await new Promise(function (resolve) { setTimeout(resolve, 3000); });
                          var check = await fetch('/finance/mpesa/staff-request/' + encodeURIComponent(result.requestId), { credentials: 'same-origin', headers: { Accept: 'application/json' } });
                          if (!check.ok) throw new Error('Could not check payment status. Review the payments list.');
                          var current = await check.json();
                          if (current.status === 'paid') {
                            settled = true;
                            dialog.dataset.refreshBackgroundOnClose = '1';
                            status.textContent = 'Payment confirmed. Receipt ' + (current.receipt_no || current.mpesa_receipt_number || 'issued') + ' is ready. You can close this form.';
                            if (current.receipt_no) {
                              var receiptLink = document.createElement('a');
                              receiptLink.className = 'v2-btn v2-btn--secondary';
                              receiptLink.href = '/finance/receipts/' + encodeURIComponent(current.receipt_no) + '/pdf';
                              receiptLink.textContent = 'Download receipt PDF';
                              status.append(document.createTextNode(' '), receiptLink);
                            }
                            var closeForm = document.createElement('button');
                            closeForm.type = 'button'; closeForm.className = 'v2-btn v2-btn--primary v2-btn--sm';
                            closeForm.textContent = 'Close form';
                            closeForm.addEventListener('click', function () { closeDialog(false); });
                            status.append(document.createTextNode(' '), closeForm);
                            break;
                          }
                          if (current.status === 'failed') throw new Error(current.result_description || 'Payment failed. Try again.');
                          if (current.status === 'review') { settled = true; status.className = 'v2-callout v2-callout--warning'; status.textContent = 'Payment needs staff review.'; break; }
                        }
                        if (!settled) throw new Error('No response from user. The payment was not confirmed. Try again.');
                      })();
                    })
                    .catch(function (error) { status.className = 'v2-callout v2-callout--danger'; status.textContent = error.message || 'M-Pesa prompt failed. Try again.'; })
                    .finally(function () { submit.disabled = false; submit.removeAttribute('aria-busy'); if (label) label.textContent = 'Send M-Pesa prompt'; });
                });
              }).catch(function (error) { body.dataset.modalMpesaOpened = '0'; body.textContent = error.message; });
          });
          liveForm.addEventListener('submit', function (submitEvent) {
            if (submitEvent.submitter !== liveForm.querySelector('[data-wizard-confirm]')) return;
            submitEvent.preventDefault();
            var confirm = submitEvent.submitter; confirm.disabled = true; confirm.setAttribute('aria-busy', 'true');
            fetch(liveForm.action, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'text/html' }, body: new FormData(liveForm) })
              .then(function (response) { return response.text().then(function (resultHtml) { return { response: response, html: resultHtml }; }); })
              .then(function (result) {
                var receiptDoc = new DOMParser().parseFromString(result.html, 'text/html');
                if (result.response.redirected && /^\/finance\/receipts\//.test(new URL(result.response.url).pathname)) {
                  dialog.dataset.refreshBackgroundOnClose = '1';
                  var receipt = receiptDoc.querySelector('.mrs-receipt') || receiptDoc.querySelector('main#main');
                  body.replaceChildren();
                  if (receipt) body.append(receipt.cloneNode(true));
                  if (typeof window.v2Toast === 'function') window.v2Toast('Payment confirmed. The official receipt is ready. You can close this form.', 'success');
                  var confirmation = document.createElement('p');
                  confirmation.className = 'v2-alert v2-alert--success';
                  confirmation.setAttribute('role', 'status');
                  confirmation.textContent = 'Payment confirmed. The official receipt is ready. You can close this form.';
                  body.prepend(confirmation);
                  var closeForm = document.createElement('button');
                  closeForm.type = 'button'; closeForm.className = 'v2-btn v2-btn--primary'; closeForm.textContent = 'Close form';
                  closeForm.addEventListener('click', function () { closeDialog(false); });
                  confirmation.append(document.createTextNode(' '), closeForm);
                  setTimeout(function () { if (dialog.open) closeDialog(false); }, 5000);
                  return;
                }
                var message = receiptDoc.querySelector('.v2-alert--danger');
                if (message) { var alert = document.createElement('div'); alert.className = 'v2-alert v2-alert--danger'; alert.setAttribute('role', 'alert'); alert.textContent = message.textContent.trim(); liveForm.prepend(alert); }
                confirm.disabled = false; confirm.removeAttribute('aria-busy');
              }).catch(function () { confirm.disabled = false; confirm.removeAttribute('aria-busy'); var alert = document.createElement('div'); alert.className = 'v2-alert v2-alert--danger'; alert.setAttribute('role', 'alert'); alert.textContent = 'Payment could not be recorded. Please retry.'; liveForm.prepend(alert); });
          });
        }).catch(function (error) { body.textContent = error.message || 'Payment form could not be loaded.'; });
    }
    window.addEventListener('popstate', function onModalPop() {
      if (!dialog.open) { window.removeEventListener('popstate', onModalPop); return; }
      if (history.state && history.state.mrsModal) return;
      closedFromPop = true; closeDialog(true); window.removeEventListener('popstate', onModalPop);
    });
  });
  setInterval(function () {
    if (document.hidden || document.querySelector('dialog[open]') ||
        document.activeElement && document.activeElement.matches('input, textarea, select')) return;
    var form = document.querySelector('form[data-live-filter]');
    if (form) update(form, filterUrl(form), false);
  }, 30000);
})();
