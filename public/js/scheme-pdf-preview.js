const preview = document.querySelector('[data-scheme-pdf-preview]');
const status = document.querySelector('[data-pdf-status]');
const zoomOut = document.querySelector('[data-pdf-zoom-out]');
const zoomIn = document.querySelector('[data-pdf-zoom-in]');
const zoomReset = document.querySelector('[data-pdf-zoom-reset]');
const zoomValue = document.querySelector('[data-pdf-zoom-value]');

if (preview && status) {
  let zoom = 1;
  const minZoom = 0.75;
  const maxZoom = 2;
  const zoomStep = 0.25;
  const setStatus = (message, loading = false) => {
    status.textContent = message;
    status.dataset.loading = String(loading);
  };
  const syncZoomControls = () => {
    if (zoomValue) zoomValue.textContent = `${Math.round(zoom * 100)}%`;
    if (zoomOut) zoomOut.disabled = zoom <= minZoom;
    if (zoomIn) zoomIn.disabled = zoom >= maxZoom;
  };
  const showError = (message) => {
    const box = document.createElement('div');
    box.className = 'scheme-pdf-error';
    box.setAttribute('role', 'alert');
    const text = document.createElement('p');
    text.textContent = message;
    const link = document.createElement('a');
    box.append(text);
    if (preview.dataset.downloadUrl) {
      const link = document.createElement('a');
      link.href = preview.dataset.downloadUrl;
      link.textContent = 'Download the PDF';
      box.append(link);
    }
    preview.replaceChildren(box);
    setStatus('PDF preview unavailable.');
  };

  const start = async () => {
    try {
      setStatus('Preparing PDF preview…', true);
      const pdfjsPath = preview.dataset.pdfjsPath;
      const pdfjs = await import(`${pdfjsPath}/pdf.mjs`);
      pdfjs.GlobalWorkerOptions.workerSrc = `${pdfjsPath}/pdf.worker.mjs`;

      const response = await fetch(preview.dataset.previewUrl, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) throw new Error('The PDF preview link could not be created.');
      const { url } = await response.json();
      if (!url) throw new Error('The PDF preview link was empty.');

      const loadingTask = pdfjs.getDocument({ url, rangeChunkSize: 262144, disableAutoFetch: true });
      const pdf = await loadingTask.promise;
      const firstVisiblePage = Math.max(1, Number(preview.dataset.firstPage) || 2);
      if (pdf.numPages < firstVisiblePage) {
        showError('This PDF has no pages to display.');
        return;
      }

      const pages = [];
      for (let pageNumber = firstVisiblePage; pageNumber <= pdf.numPages; pageNumber += 1) {
        const section = document.createElement('section');
        section.className = 'scheme-pdf-page';
        section.setAttribute('aria-label', `PDF page ${pageNumber}`);
        const label = document.createElement('div');
        label.className = 'scheme-pdf-page-label';
        label.textContent = `Page ${pageNumber} of ${pdf.numPages}`;
        const placeholder = document.createElement('div');
        placeholder.className = 'scheme-pdf-loading';
        placeholder.textContent = 'Page will load as you scroll';
        section.append(label, placeholder);
        preview.append(section);
        pages.push({ section, placeholder, pageNumber, task: null, rendered: false, nearby: false, renderVersion: 0, baseWidth: 0 });
      }

      const visiblePageCount = pdf.numPages - firstVisiblePage + 1;
      setStatus(`${visiblePageCount} pages · scroll to load pages`);
      syncZoomControls();
      const getFitWidth = (section) => {
        const container = section.parentElement;
        const style = window.getComputedStyle(container);
        const horizontalPadding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
        return Math.max(1, Math.min(1100, container.clientWidth - horizontalPadding));
      };
      const makePlaceholder = (entry, message, loading = false) => {
        const placeholder = document.createElement('div');
        placeholder.className = `scheme-pdf-loading${loading ? ' is-loading' : ''}`;
        placeholder.textContent = message;
        placeholder.setAttribute('aria-busy', String(loading));
        entry.placeholder = placeholder;
        return placeholder;
      };
      const renderPage = async (entry) => {
        if (entry.rendered || entry.task) return;
        const renderVersion = ++entry.renderVersion;
        entry.section.replaceChildren(entry.section.firstElementChild, makePlaceholder(entry, 'Rendering page…', true));
        try {
          const page = await pdf.getPage(entry.pageNumber);
          if (renderVersion !== entry.renderVersion) return;
          const baseViewport = page.getViewport({ scale: 1 });
          entry.baseWidth = entry.baseWidth || getFitWidth(entry.section);
          const scale = (entry.baseWidth / baseViewport.width) * zoom;
          const viewport = page.getViewport({ scale });
          const pagePixels = viewport.width * viewport.height;
          const outputScale = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3, Math.sqrt(12000000 / pagePixels));
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(viewport.width * outputScale);
          canvas.height = Math.ceil(viewport.height * outputScale);
          canvas.style.width = `${viewport.width}px`;
          canvas.style.height = `${viewport.height}px`;
          canvas.setAttribute('aria-label', `Rendered PDF page ${entry.pageNumber}`);
          const context = canvas.getContext('2d', { alpha: false });
          entry.task = page.render({ canvasContext: context, viewport, transform: [outputScale, 0, 0, outputScale, 0, 0] });
          await entry.task.promise;
          if (renderVersion !== entry.renderVersion) return;
          entry.section.style.width = `${Math.ceil(viewport.width + 2)}px`;
          entry.section.style.maxWidth = 'none';
          entry.section.replaceChildren(entry.section.firstElementChild, canvas);
          entry.section.dataset.rendered = 'true';
          entry.rendered = true;
          entry.task = null;
        } catch (error) {
          if (renderVersion !== entry.renderVersion) return;
          entry.task = null;
          entry.section.replaceChildren(entry.section.firstElementChild, makePlaceholder(entry, 'This page could not be rendered. Scroll away and back to retry.'));
          console.error('Scheme PDF page render failed', entry.pageNumber, error);
        }
      };

      const observer = new IntersectionObserver((changes) => {
        changes.forEach((change) => {
          const entry = pages.find((candidate) => candidate.section === change.target);
          if (!entry) return;
          entry.nearby = change.isIntersecting;
          if (change.isIntersecting) renderPage(entry);
        });
      }, { rootMargin: '900px 0px' });
      pages.forEach((entry) => observer.observe(entry.section));

      const releaseObserver = new IntersectionObserver((changes) => {
        changes.forEach((change) => {
          if (change.isIntersecting) return;
          const entry = pages.find((candidate) => candidate.section === change.target);
          if (!entry?.rendered || entry.task) return;
          const canvas = entry.section.querySelector('canvas');
          const minHeight = canvas ? `${canvas.getBoundingClientRect().height}px` : '';
          const placeholder = makePlaceholder(entry, 'Page will reload as you scroll');
          placeholder.style.minHeight = minHeight;
          entry.section.replaceChildren(entry.section.firstElementChild, placeholder);
          entry.section.removeAttribute('data-rendered');
          entry.rendered = false;
        });
      }, { rootMargin: '1800px 0px' });
      pages.forEach((entry) => releaseObserver.observe(entry.section));

      const updateZoom = (nextZoom) => {
        zoom = Math.min(maxZoom, Math.max(minZoom, nextZoom));
        syncZoomControls();
        pages.forEach((entry) => {
          if (!entry.rendered && !entry.task) return;
          entry.renderVersion += 1;
          if (entry.task) entry.task.cancel();
          entry.task = null;
          entry.rendered = false;
          entry.section.removeAttribute('data-rendered');
          const placeholder = makePlaceholder(entry, 'Updating page clarity…', true);
          entry.section.replaceChildren(entry.section.firstElementChild, placeholder);
          if (entry.nearby) renderPage(entry);
        });
      };
      zoomOut?.addEventListener('click', () => updateZoom(zoom - zoomStep));
      zoomIn?.addEventListener('click', () => updateZoom(zoom + zoomStep));
      zoomReset?.addEventListener('click', () => updateZoom(1));

      let resizeTimer;
      window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          pages.forEach((entry) => {
            entry.baseWidth = getFitWidth(entry.section);
            entry.section.style.width = '';
            entry.section.style.maxWidth = '';
            if (!entry.rendered && !entry.task) return;
            entry.renderVersion += 1;
            if (entry.task) entry.task.cancel();
            entry.task = null;
            entry.rendered = false;
            entry.section.removeAttribute('data-rendered');
            entry.section.replaceChildren(entry.section.firstElementChild, makePlaceholder(entry, 'Updating page size…', true));
            if (entry.nearby) renderPage(entry);
          });
        }, 180);
      }, { passive: true });
    } catch (error) {
      console.error('Scheme PDF preview failed', error);
      showError('The PDF could not be previewed. Check your connection and try again.');
    }
  };

  const lazyStart = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    lazyStart.disconnect();
    start();
  }, { rootMargin: '700px 0px' });
  lazyStart.observe(preview);
}
