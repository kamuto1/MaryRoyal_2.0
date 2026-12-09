(function () {
  var root = document.querySelector('[data-global-search]');
  if (!root) return;

  var toggle = root.querySelector('[data-global-search-toggle]');
  var panel = root.querySelector('#global-search-panel');
  var input = root.querySelector('[data-global-search-input]');
  var list = root.querySelector('[data-global-search-results]');
  var status = root.querySelector('[data-global-search-status]');
  var timer = null;
  var controller = null;
  var results = [];
  var activeIndex = -1;

  function setExpanded(expanded) {
    toggle.setAttribute('aria-expanded', String(expanded));
    panel.hidden = !expanded;
    root.classList.toggle('is-open', expanded);
    var topbar = root.closest('.topbar');
    if (topbar) topbar.classList.toggle('topbar-search-open', expanded);
    if (expanded) input.focus();
    else {
      clearTimeout(timer);
      if (controller) controller.abort();
      controller = null;
      input.value = '';
      clearResults();
      input.setAttribute('aria-busy', 'false');
      status.textContent = '';
    }
  }

  function clearResults() {
    results = [];
    activeIndex = -1;
    list.replaceChildren();
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-busy', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function selectResult(index) {
    var options = list.querySelectorAll('[role="option"]');
    activeIndex = index;
    options.forEach(function (option, optionIndex) {
      option.setAttribute('aria-selected', String(optionIndex === activeIndex));
    });
    if (options[activeIndex]) input.setAttribute('aria-activedescendant', options[activeIndex].id);
  }

  function renderResults(items) {
    results = items;
    activeIndex = -1;
    list.replaceChildren();
    items.forEach(function (item, index) {
      var option = document.createElement('li');
      var link = document.createElement('a');
      option.id = 'global-search-option-' + index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      link.href = item.href;
      link.className = 'global-search-result';

      var copy = document.createElement('span');
      copy.className = 'global-search-result-copy';
      var label = document.createElement('strong');
      label.textContent = item.label;
      var detail = document.createElement('small');
      detail.textContent = item.detail || '';
      copy.append(label, detail);

      var category = document.createElement('span');
      category.className = 'global-search-result-category';
      category.textContent = item.category;
      link.append(copy, category);
      option.append(link);
      list.append(option);
    });
    list.hidden = items.length === 0;
    input.setAttribute('aria-expanded', String(items.length > 0));
    input.removeAttribute('aria-activedescendant');
  }

  async function search() {
    var term = input.value.trim();
    if (controller) controller.abort();
    controller = null;
    if (term.length < 2) {
      clearResults();
      status.textContent = term ? 'Type at least 2 characters to search.' : '';
      return;
    }

    controller = new AbortController();
    input.setAttribute('aria-busy', 'true');
    status.textContent = 'Searching…';
    try {
      var response = await fetch('/api/global-search?q=' + encodeURIComponent(term), {
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      if (!response.ok) throw new Error('Search request failed.');
      var payload = await response.json();
      renderResults(payload.results || []);
      input.setAttribute('aria-busy', 'false');
      status.textContent = results.length
        ? results.length + ' suggestion' + (results.length === 1 ? '' : 's') + ' found.'
        : 'No matching results found.';
    } catch (error) {
      if (error.name === 'AbortError') return;
      clearResults();
      input.setAttribute('aria-busy', 'false');
      status.textContent = 'Search could not be completed. Try again.';
    }
  }

  toggle.addEventListener('click', function () {
    setExpanded(panel.hidden);
  });

  input.addEventListener('input', function () {
    clearTimeout(timer);
    timer = setTimeout(search, 220);
  });

  input.addEventListener('keydown', function (event) {
    if (event.key === 'ArrowDown' && results.length) {
      event.preventDefault();
      selectResult(Math.min(activeIndex + 1, results.length - 1));
    } else if (event.key === 'ArrowUp' && results.length) {
      event.preventDefault();
      selectResult(Math.max(activeIndex - 1, 0));
    } else if (event.key === 'Enter' && activeIndex >= 0 && results[activeIndex]) {
      event.preventDefault();
      window.location.assign(results[activeIndex].href);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setExpanded(false);
      toggle.focus();
    }
  });

  root.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !panel.hidden) {
      event.preventDefault();
      setExpanded(false);
      toggle.focus();
    }
  });

  root.addEventListener('click', function (event) {
    if (event.target.closest('.global-search-results')) setExpanded(false);
  });
  document.addEventListener('click', function (event) {
    if (!root.contains(event.target) && !panel.hidden) setExpanded(false);
  });
})();
