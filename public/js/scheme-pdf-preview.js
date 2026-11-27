const preview = document.querySelector('[data-scheme-pdf-preview]');
const status = document.querySelector('[data-pdf-status]');

if (preview && status) {
  const setStatus = (message) => { status.textContent = message; };
  const showError = (message) => {
    const box = document.createElement('div');
    box.className = 'scheme-pdf-error';
    box.setAttribute('role', 'alert');
    const text = document.createElement('p');
    text.textContent = message;
    const link = document.createElement('a');
    link.href = preview.dataset.downloadUrl;
    link.textContent = 'Download the PDF';
    box.append(text, link);
    preview.replaceChildren(box);
    setStatus('PDF preview unavailable.');
  };

  const start = async () => {
    try {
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
      if (pdf.numPages < 2) {
        showError('This PDF has no pages after its cover page.');
        return;
      }

      const firstVisiblePage = 2;
      const pageCount = pdf.numPages - 1;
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
        pages.push({ section, placeholder, pageNumber, task: null, rendered: false });
      }

      setStatus(`Cover hidden · ${pageCount} pages · loading pages as you scroll`);
      const renderPage = async (entry) => {
        if (entry.rendered || entry.task) return;
        entry.placeholder.textContent = 'Loading page…';
        try {
          const page = await pdf.getPage(entry.pageNumber);
          const baseViewport = page.getViewport({ scale: 1 });
          const width = Math.max(1, entry.section.clientWidth - 2);
          const scale = width / baseViewport.width;
          const viewport = page.getViewport({ scale });
          const outputScale = Math.min(window.devicePixelRatio || 1, 1.5);
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(viewport.width * outputScale);
          canvas.height = Math.ceil(viewport.height * outputScale);
          canvas.setAttribute('aria-label', `Rendered PDF page ${entry.pageNumber}`);
          const context = canvas.getContext('2d', { alpha: false });
          entry.task = page.render({ canvasContext: context, viewport, transform: [outputScale, 0, 0, outputScale, 0, 0] });
          await entry.task.promise;
          entry.section.replaceChildren(entry.section.firstElementChild, canvas);
          entry.section.dataset.rendered = 'true';
          entry.rendered = true;
          entry.task = null;
        } catch (error) {
          entry.task = null;
          entry.placeholder.textContent = 'This page could not be rendered. Scroll away and back to retry.';
          console.error('Scheme PDF page render failed', entry.pageNumber, error);
        }
      };

      const observer = new IntersectionObserver((changes) => {
        changes.forEach((change) => {
          if (!change.isIntersecting) return;
          const entry = pages.find((candidate) => candidate.section === change.target);
          if (entry) renderPage(entry);
        });
      }, { rootMargin: '900px 0px' });
      pages.forEach((entry) => observer.observe(entry.section));

      const releaseObserver = new IntersectionObserver((changes) => {
        changes.forEach((change) => {
          if (change.isIntersecting) return;
          const entry = pages.find((candidate) => candidate.section === change.target);
          if (!entry?.rendered || entry.task) return;
          const canvas = entry.section.querySelector('canvas');
          if (canvas) entry.placeholder.style.minHeight = `${canvas.getBoundingClientRect().height}px`;
          entry.placeholder.textContent = 'Page will reload as you scroll';
          entry.section.replaceChildren(entry.section.firstElementChild, entry.placeholder);
          entry.section.removeAttribute('data-rendered');
          entry.rendered = false;
        });
      }, { rootMargin: '1800px 0px' });
      pages.forEach((entry) => releaseObserver.observe(entry.section));

      let resizeTimer;
      window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          pages.forEach((entry) => {
            if (!entry.rendered) return;
            entry.rendered = false;
            entry.section.removeAttribute('data-rendered');
            const label = entry.section.firstElementChild;
            const placeholder = document.createElement('div');
            placeholder.className = 'scheme-pdf-loading';
            placeholder.textContent = 'Updating page size…';
            entry.section.replaceChildren(label, placeholder);
            entry.placeholder = placeholder;
            renderPage(entry);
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
