(function () {
  document.querySelectorAll('[data-preview-toggle]').forEach(function (button) {
    button.addEventListener('click', function () {
      var expanded = button.getAttribute('aria-expanded') !== 'true';
      var list = document.getElementById(button.getAttribute('aria-controls'));
      if (!list) return;
      list.querySelectorAll('[data-preview-extra]').forEach(function (item) {
        item.hidden = !expanded;
      });
      button.setAttribute('aria-expanded', String(expanded));
      button.textContent = expanded ? 'View less' : 'View more';
    });
  });
})();
