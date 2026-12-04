/**
 * Mary Royal School — progressive enhancement helpers.
 * Every page remains usable with JavaScript disabled:
 * toggles fall back to plain radio/checkbox inputs and normal form submits.
 */
(function () {
  'use strict';

  /* Structured authoring for independent learning courses. The JSON field remains
     the transport and no-JS fallback, while teachers work with editable lesson cards. */
  (function initCourseBuilder() {
    var builder = document.querySelector('[data-course-builder]');
    if (!builder) return;
    var json = builder.querySelector('[data-course-json]');
    var jsonPanel = builder.querySelector('[data-course-json-panel]');
    var list = builder.querySelector('[data-course-lessons]');
    var form = builder.closest('form');
    if (!json || !list || !form) return;

    function field(label, name, value, type, options) {
      var wrap = document.createElement('div');
      wrap.className = 'form-group';
      var id = 'course-' + Math.random().toString(36).slice(2);
      var title = document.createElement('label');
      title.htmlFor = id;
      title.textContent = label;
      var input;
      if (options) {
        input = document.createElement('select');
        input.className = 'form-control';
        options.forEach(function (option) {
          var item = document.createElement('option');
          item.value = option.value;
          item.textContent = option.label;
          input.appendChild(item);
        });
      } else if (type === 'checkbox') {
        input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = Boolean(value);
      } else if (type === 'textarea') {
        input = document.createElement('textarea');
        input.rows = 3;
        input.maxLength = name === 'content' ? 20000 : 4000;
        input.value = value || '';
        input.className = 'form-control';
      } else {
        input = document.createElement('input');
        input.type = type || 'text';
        input.className = 'form-control';
        input.value = value == null ? '' : value;
        if (type === 'number') { input.min = '1'; input.max = '10000'; }
      }
      input.id = id;
      input.dataset.courseField = name;
      if (options && value != null) input.value = value;
      wrap.appendChild(title);
      wrap.appendChild(input);
      return wrap;
    }

    function addExercise(card, data) {
      data = data || {};
      var exercise = document.createElement('details');
      exercise.className = 'card form-stack';
      exercise.dataset.courseExercise = '';
      exercise.style.marginBottom = '12px';
      exercise.open = Boolean(data.prompt);
      var summary = document.createElement('summary');
      summary.textContent = data.prompt ? 'Practice question: ' + data.prompt.slice(0, 70) : 'Practice question (optional)';
      exercise.appendChild(summary);
      exercise.appendChild(field('Question', 'prompt', data.prompt, 'textarea'));
      exercise.appendChild(field('Question type', 'type', data.type || 'multiple_choice', null, [
        { value: 'multiple_choice', label: 'Multiple choice' },
        { value: 'true_false', label: 'True or false' },
        { value: 'fill_blank', label: 'Fill in the blank' },
        { value: 'short_answer', label: 'Short answer' }
      ]));
      exercise.appendChild(field('Answer choices (separate with a new line)', 'options', (data.options || []).join('\n'), 'textarea'));
      exercise.appendChild(field('Accepted answers (separate with a new line)', 'acceptedAnswers', (data.acceptedAnswers || []).join('\n'), 'textarea'));
      exercise.appendChild(field('Marks', 'marks', data.marks || 1, 'number'));
      exercise.appendChild(field('Explanation shown after practice', 'explanation', data.explanation, 'textarea'));
      var remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'btn btn-secondary btn-sm';
      remove.textContent = 'Remove question';
      remove.addEventListener('click', function () { exercise.remove(); });
      exercise.appendChild(remove);
      card.querySelector('[data-course-exercises]').appendChild(exercise);
    }

    function addLesson(data) {
      data = data || {};
      var card = document.createElement('section');
      card.className = 'card form-stack';
      card.dataset.courseLesson = '';
      card.style.marginBottom = '16px';
      var heading = document.createElement('h3');
      heading.className = 'card-title';
      heading.textContent = 'Lesson ' + (list.children.length + 1);
      card.appendChild(heading);
      card.appendChild(field('Lesson title', 'title', data.title, 'text'));
      var videoField = field('YouTube video link (optional)', 'youtube_url', data.youtube_url, 'url');
      var videoInput = videoField.querySelector('input');
      videoInput.placeholder = 'Paste a YouTube link, for example https://youtu.be/…';
      card.appendChild(videoField);
      var searchRow = document.createElement('div');
      searchRow.className = 'learning-youtube-search';
      var searchQuery = document.createElement('input');
      searchQuery.type = 'search';
      searchQuery.className = 'form-control';
      searchQuery.setAttribute('aria-label', 'Search YouTube videos');
      searchQuery.placeholder = 'Search videos by topic';
      var searchButton = document.createElement('button');
      searchButton.type = 'button';
      searchButton.className = 'btn btn-secondary btn-sm';
      searchButton.textContent = 'Search YouTube';
      var searchResults = document.createElement('div');
      searchResults.className = 'learning-youtube-results';
      searchResults.setAttribute('aria-live', 'polite');
      searchRow.appendChild(searchQuery);
      searchRow.appendChild(searchButton);
      card.appendChild(searchRow);
      card.appendChild(searchResults);
      searchButton.addEventListener('click', async function () {
        var query = searchQuery.value.trim();
        if (!query) { searchQuery.focus(); return; }
        searchButton.disabled = true;
        searchButton.textContent = 'Searching…';
        searchResults.replaceChildren();
        try {
          var response = await fetch('/learning/courses/youtube-search?q=' + encodeURIComponent(query), { headers: { Accept: 'application/json' } });
          var result = await response.json();
          if (!response.ok) throw new Error(result.error || 'Search is unavailable.');
          if (result.results && result.results.length) {
            result.results.forEach(function (item) {
              var option = document.createElement('button');
              option.type = 'button';
              option.className = 'learning-youtube-result';
              option.textContent = item.title + ' · ' + item.channel;
              option.addEventListener('click', function () {
                videoInput.value = item.url;
                updatePreview();
                searchResults.replaceChildren();
                videoInput.focus();
              });
              searchResults.appendChild(option);
            });
          } else {
            var note = document.createElement('span');
            note.className = 'text-muted';
            note.textContent = 'Search YouTube for “' + query + '”, choose a suitable video, then copy its link into the field above.';
            searchResults.appendChild(note);
            if (result.searchUrl) {
              var external = document.createElement('a');
              external.href = result.searchUrl;
              external.target = '_blank';
              external.rel = 'noopener noreferrer';
              external.textContent = 'Open YouTube search';
              searchResults.appendChild(external);
            }
          }
        } catch (error) {
          var message = document.createElement('span');
          message.className = 'text-muted';
          message.textContent = error.message || 'YouTube search could not be completed.';
          searchResults.appendChild(message);
        } finally {
          searchButton.disabled = false;
          searchButton.textContent = 'Search YouTube';
        }
      });
      var preview = document.createElement('div');
      preview.dataset.courseVideoPreview = '';
      preview.setAttribute('aria-live', 'polite');
      card.appendChild(preview);
      function videoId(value) {
        try {
          var url = new URL(value);
          if (url.protocol !== 'https:') return '';
          var host = url.hostname.toLowerCase();
          var id = '';
          if (host === 'youtu.be') id = url.pathname.split('/').filter(Boolean)[0] || '';
          else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(host)) {
            id = url.searchParams.get('v') || url.pathname.match(/^\/(?:embed|shorts)\/([^/?]+)/)?.[1] || '';
          }
          return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : '';
        } catch (_error) { return ''; }
      }
      function updatePreview() {
        var id = videoId(videoInput.value.trim());
        preview.replaceChildren();
        if (!videoInput.value.trim()) return;
        if (!id) {
          var hint = document.createElement('small');
          hint.className = 'text-muted';
          hint.textContent = 'Paste a valid YouTube video link to preview it here.';
          preview.appendChild(hint);
          return;
        }
        var frame = document.createElement('div');
        frame.className = 'learning-video-frame';
        frame.style.marginTop = '12px';
        var iframe = document.createElement('iframe');
        iframe.src = 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&mute=1&playsinline=1&controls=1&enablejsapi=1&origin=' + encodeURIComponent(window.location.origin) + '&rel=0';
        iframe.dataset.learningVideo = '';
        iframe.title = 'Muted autoplay preview of lesson video';
        iframe.allow = 'autoplay; encrypted-media; picture-in-picture; web-share';
        iframe.allowFullscreen = true;
        iframe.loading = 'lazy';
        iframe.referrerPolicy = 'strict-origin-when-cross-origin';
        frame.appendChild(iframe);
        preview.appendChild(frame);
        var soundButton = document.createElement('button');
        soundButton.type = 'button';
        soundButton.className = 'btn btn-secondary btn-sm learning-video-sound';
        soundButton.dataset.unmuteVideo = '';
        soundButton.setAttribute('aria-pressed', 'false');
        soundButton.textContent = 'Turn video sound on';
        preview.appendChild(soundButton);
        var soundHint = document.createElement('small');
        soundHint.className = 'learning-video-hint';
        soundHint.textContent = 'Tap once to turn on sound. You can use the YouTube controls to adjust volume.';
        preview.appendChild(soundHint);
      }
      videoInput.addEventListener('input', updatePreview);
      updatePreview();
      var notes = document.createElement('details');
      notes.className = 'learning-lesson-disclosure learning-lesson-notes';
      var notesSummary = document.createElement('summary');
      notesSummary.textContent = 'Written notes';
      notes.appendChild(notesSummary);
      notes.appendChild(field('Learning notes', 'content', data.content, 'textarea'));
      card.appendChild(notes);
      var options = document.createElement('details');
      options.className = 'learning-lesson-disclosure learning-lesson-options';
      var optionsSummary = document.createElement('summary');
      optionsSummary.textContent = 'Lesson settings';
      options.appendChild(optionsSummary);
      options.appendChild(field('Estimated minutes', 'estimated_minutes', data.estimated_minutes || 15, 'number'));
      options.appendChild(field('Required for course completion', 'required', data.required !== false, 'checkbox'));
      card.appendChild(options);
      var exercises = document.createElement('div');
      exercises.dataset.courseExercises = '';
      var practice = document.createElement('details');
      practice.className = 'learning-lesson-disclosure learning-lesson-practice';
      var practiceSummary = document.createElement('summary');
      practiceSummary.textContent = 'Practice questions';
      practice.appendChild(practiceSummary);
      var exerciseTitle = document.createElement('p');
      exerciseTitle.className = 'text-muted';
      exerciseTitle.textContent = 'Add questions learners can answer and check right away.';
      practice.appendChild(exerciseTitle);
      practice.appendChild(exercises);
      var controls = document.createElement('div');
      controls.className = 'flex gap-2';
      var add = document.createElement('button');
      add.type = 'button'; add.className = 'btn btn-secondary btn-sm'; add.textContent = 'Add practice question';
      add.addEventListener('click', function () { practice.open = true; addExercise(card); });
      var remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'btn btn-secondary btn-sm'; remove.textContent = 'Remove lesson';
      remove.addEventListener('click', function () { card.remove(); renumber(); });
      controls.appendChild(add); controls.appendChild(remove); practice.appendChild(controls); card.appendChild(practice);
      list.appendChild(card);
      (data.exercises || []).forEach(function (exercise) { addExercise(card, exercise); });
      practice.open = Boolean((data.exercises || []).length);
      renumber();
      syncVideoReviewRequirement();
    }

    function renumber() {
      Array.prototype.forEach.call(list.querySelectorAll('[data-course-lesson] h3'), function (heading, index) {
        heading.textContent = 'Lesson ' + (index + 1);
      });
    }

    function splitLines(value) {
      return value.split(/\r?\n/).map(function (part) { return part.trim(); }).filter(Boolean);
    }

    function serialize() {
      var lessons = Array.prototype.map.call(list.querySelectorAll('[data-course-lesson]'), function (card) {
        var value = {};
        card.querySelectorAll('[data-course-field]').forEach(function (input) {
          var name = input.dataset.courseField;
          value[name] = input.type === 'checkbox' ? input.checked : input.value.trim();
        });
        value.estimated_minutes = Number(value.estimated_minutes || 15);
        value.required = Boolean(value.required);
        value.exercises = Array.prototype.map.call(card.querySelectorAll('[data-course-exercise]'), function (exercise) {
          var question = {};
          exercise.querySelectorAll('[data-course-field]').forEach(function (input) {
            question[input.dataset.courseField] = input.value.trim();
          });
          question.options = splitLines(question.options || '');
          question.acceptedAnswers = splitLines(question.acceptedAnswers || '');
          question.marks = Number(question.marks || 1);
          return question;
        });
        return value;
      });
      json.value = JSON.stringify(lessons, null, 2);
      return lessons;
    }

    var videoReviewCheck = form.querySelector('[data-video-review-check]');
    function syncVideoReviewRequirement() {
      if (!videoReviewCheck) return;
      var hasVideo = Array.prototype.some.call(list.querySelectorAll('[data-course-field="youtube_url"]'), function (field) { return Boolean(field.value.trim()); });
      videoReviewCheck.required = hasVideo;
    }
    list.addEventListener('input', function (event) { if (event.target.matches('[data-course-field="youtube_url"]')) syncVideoReviewRequirement(); });

    var advanced = false;
    var initial = [];
    try { initial = JSON.parse(json.value || '[]'); } catch (_error) { initial = null; }
    if (Array.isArray(initial)) {
      initial.forEach(addLesson);
      if (!initial.length) addLesson();
      json.hidden = true;
      if (jsonPanel) jsonPanel.hidden = true;
      json.required = false;
    } else {
      advanced = true;
      list.hidden = true;
      builder.querySelector('[data-add-course-lesson]').hidden = true;
      builder.querySelector('[data-toggle-course-json]').textContent = 'Use lesson builder';
    }
    builder.querySelector('[data-add-course-lesson]').addEventListener('click', function () { addLesson(); });
    builder.querySelector('[data-toggle-course-json]').addEventListener('click', function (event) {
      if (!advanced) {
        serialize();
        advanced = true;
      } else {
        var parsed;
        try { parsed = JSON.parse(json.value || '[]'); } catch (_error) { parsed = null; }
        if (!Array.isArray(parsed)) {
          json.setCustomValidity('Enter valid course JSON before returning to the lesson builder.');
          json.reportValidity();
          return;
        }
        json.setCustomValidity('');
        list.replaceChildren();
        parsed.forEach(addLesson);
        advanced = false;
      }
      json.hidden = !advanced;
      if (jsonPanel) jsonPanel.hidden = !advanced;
      list.hidden = advanced;
      builder.querySelector('[data-add-course-lesson]').hidden = advanced;
      event.currentTarget.textContent = advanced ? 'Use lesson builder' : 'Advanced: edit course JSON';
      json.required = advanced;
    });

    var subjectSelect = form.querySelector('[data-curriculum-subject]');
    var outcomeSelect = form.querySelector('[data-curriculum-outcome]');
    var gradeMin = form.querySelector('[data-grade-min]');
    var gradeMax = form.querySelector('[data-grade-max]');
    var curriculumHint = form.querySelector('[data-curriculum-hint]');
    function gradeBand(value) {
      var grade = Number(value);
      return grade <= 3 ? [1, 3] : grade <= 6 ? [4, 6] : [7, 9];
    }
    function keepGradesInBand(changed) {
      if (!gradeMin || !gradeMax) return;
      var band = gradeBand(changed.value);
      Array.prototype.forEach.call(gradeMin.options, function (option) { option.hidden = Number(option.value) < band[0] || Number(option.value) > band[1]; });
      Array.prototype.forEach.call(gradeMax.options, function (option) { option.hidden = Number(option.value) < band[0] || Number(option.value) > band[1]; });
      if (Number(gradeMin.value) < band[0] || Number(gradeMin.value) > band[1]) gradeMin.value = band[0];
      if (Number(gradeMax.value) < band[0] || Number(gradeMax.value) > band[1] || Number(gradeMax.value) < Number(gradeMin.value)) gradeMax.value = band[1];
    }
    function filterGradesForSubject() {
      if (!subjectSelect || !gradeMin || !gradeMax) return;
      var selectedOption = subjectSelect.options[subjectSelect.selectedIndex];
      var allowed = (selectedOption && selectedOption.dataset.grades ? selectedOption.dataset.grades : '').split(',').filter(Boolean).map(Number);
      Array.prototype.forEach.call(gradeMin.options, function (option) { option.hidden = Boolean(option.value) && allowed.indexOf(Number(option.value)) < 0; });
      if (allowed.length && allowed.indexOf(Number(gradeMin.value)) < 0) gradeMin.value = String(allowed[0]);
      var min = Number(gradeMin.value);
      Array.prototype.forEach.call(gradeMax.options, function (option) {
        var end = Number(option.value);
        var sameBand = gradeBand(min)[0] === gradeBand(end)[0];
        var contiguous = end >= min && Array.from({ length: end - min + 1 }, function (_item, index) { return allowed.indexOf(min + index) >= 0; }).every(Boolean);
        option.hidden = Boolean(option.value) && (!sameBand || !contiguous);
      });
      if (allowed.length && (allowed.indexOf(Number(gradeMax.value)) < 0 || Number(gradeMax.value) < min || gradeMax.options[gradeMax.selectedIndex].hidden)) gradeMax.value = String(min);
      keepGradesInBand(gradeMin);
    }
    if (gradeMin && gradeMax) {
      keepGradesInBand(gradeMin);
      gradeMin.addEventListener('change', function () { keepGradesInBand(gradeMin); filterGradesForSubject(); loadCurriculumOutcomes(); });
      gradeMax.addEventListener('change', function () { keepGradesInBand(gradeMax); filterGradesForSubject(); loadCurriculumOutcomes(); });
    }
    async function loadCurriculumOutcomes() {
      if (!subjectSelect || !outcomeSelect) return;
      var selected = outcomeSelect.value || outcomeSelect.dataset.selected || '';
      outcomeSelect.replaceChildren(new Option('Loading approved outcomes…', ''));
      if (!subjectSelect.value) {
        outcomeSelect.replaceChildren(new Option('Choose a learning area first', ''));
        if (curriculumHint) curriculumHint.textContent = 'Approved outcomes from your selected grade and learning area will appear here.';
        return;
      }
      try {
        var params = new URLSearchParams({ grade: gradeMin ? gradeMin.value : '3', subject_id: subjectSelect.value });
        var response = await fetch(builder.dataset.curriculumEndpoint + '?' + params.toString(), { headers: { Accept: 'application/json' } });
        var payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Unable to load the approved curriculum for this assignment.');
        var outcomes = Array.isArray(payload.outcomes) ? payload.outcomes : [];
        outcomeSelect.replaceChildren(new Option(outcomes.length ? 'Choose a strand and learning outcome' : 'No approved outcomes found for this grade', ''));
        outcomes.forEach(function (item) {
          var option = new Option(item.strand + ' › ' + item.sub_strand + ' › ' + item.outcome, item.id);
          option.selected = item.id === selected;
          outcomeSelect.add(option);
        });
        outcomeSelect.dataset.selected = '';
        if (curriculumHint) curriculumHint.textContent = outcomes.length ? outcomes.length + ' approved outcomes from the Curriculum Assistant.' : 'No approved outcomes are linked to this grade and learning area yet.';
      } catch (error) {
        outcomeSelect.replaceChildren(new Option(error.message || 'Could not load curriculum outcomes', ''));
        if (curriculumHint) curriculumHint.textContent = error.message || 'Try again in a moment, or contact the school administrator.';
      }
    }
    if (subjectSelect) subjectSelect.addEventListener('change', function () { if (outcomeSelect) outcomeSelect.dataset.selected = ''; filterGradesForSubject(); loadCurriculumOutcomes(); });
    if (subjectSelect) filterGradesForSubject();
    if (subjectSelect && subjectSelect.value) loadCurriculumOutcomes();
    var draftButton = form.querySelector('[data-curriculum-draft]');
    if (draftButton) draftButton.addEventListener('click', async function () {
      if (!outcomeSelect || !outcomeSelect.value) {
        if (curriculumHint) curriculumHint.textContent = 'Choose a learning area and approved outcome first.';
        outcomeSelect && outcomeSelect.focus();
        return;
      }
      var status = form.querySelector('[data-curriculum-draft-status]');
      draftButton.disabled = true;
      if (status) status.textContent = 'Using the approved curriculum…';
      try {
        var params = new URLSearchParams({ grade: gradeMin ? gradeMin.value : '3', outcome_id: outcomeSelect.value });
        var response = await fetch(builder.dataset.draftEndpoint + '?' + params.toString(), { headers: { Accept: 'application/json' } });
        var payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Could not create a draft.');
        var titleInput = form.querySelector('#title');
        var descriptionInput = form.querySelector('#description');
        if (titleInput && !titleInput.value.trim()) titleInput.value = payload.title;
        if (descriptionInput && !descriptionInput.value.trim()) descriptionInput.value = payload.description;
        if (!list.querySelector('[data-course-lesson]')) addLesson();
        var firstLesson = list.querySelector('[data-course-lesson]');
        var title = firstLesson && firstLesson.querySelector('[data-course-field="title"]');
        var content = firstLesson && firstLesson.querySelector('[data-course-field="content"]');
        if (title && !title.value.trim()) title.value = payload.lesson.title;
        if (content && !content.value.trim()) { var notes = content.closest('details'); if (notes) notes.open = true; content.value = payload.lesson.content; }
        if (status) status.textContent = payload.source === 'local_ai'
          ? 'Local AI draft added from approved curriculum text. Review and edit it before submitting.'
          : 'Curriculum-based draft added. Review and edit it before submitting.';
      } catch (error) {
        if (status) status.textContent = error.message || 'Could not create a draft.';
      } finally { draftButton.disabled = false; }
    });
    form.addEventListener('submit', function () {
      if (!advanced) serialize();
      syncVideoReviewRequirement();
    });
    syncVideoReviewRequirement();
  })();

  document.addEventListener('click', function (event) {
    var button = event.target.closest('[data-unmute-video]');
    if (!button) return;
    var panel = button.closest('[data-course-lesson]') || button.closest('section.card') || button.parentElement;
    var frame = panel && panel.querySelector('[data-learning-video]');
    if (!frame) return;
    try {
      var video = new URL(frame.src);
      if (video.hostname !== 'www.youtube-nocookie.com' || video.searchParams.get('enablejsapi') !== '1') throw new Error('Player controls unavailable');
      var turnOn = button.getAttribute('aria-pressed') !== 'true';
      var target = 'https://www.youtube-nocookie.com';
      function sendPlayerCommand(func) {
        frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func: func, args: [] }), target);
      }
      sendPlayerCommand(turnOn ? 'unMute' : 'mute');
      if (turnOn) sendPlayerCommand('playVideo');
      button.setAttribute('aria-pressed', String(turnOn));
      button.textContent = turnOn ? 'Mute video sound' : 'Turn video sound on';
    } catch (_error) {
      button.textContent = 'Use the YouTube player controls to turn on sound';
    }
  });

  document.addEventListener('submit', function (event) {
    var form = event.target.closest('[data-upload-progress-form]');
    if (!form) return;
    if (form.dataset.uploadFinished === 'true') { form.dataset.uploadFinished = ''; return; }
    var fileInput = form.querySelector('input[type="file"]');
    var files = fileInput && fileInput.files;
    if (!files || !files.length || !window.XMLHttpRequest) return;
    event.preventDefault();
    var progressPanel = form.querySelector('[data-upload-progress]');
    var progressBar = form.querySelector('[data-upload-progress-bar]');
    var progressValue = form.querySelector('[data-upload-progress-value]');
    var progressLabel = form.querySelector('[data-upload-progress-label]');
    var errorPanel = form.querySelector('[data-upload-error]');
    var pathsField = form.querySelector('[data-resource-upload-paths]');
    var submitter = event.submitter;
    var buttons = Array.prototype.slice.call(form.querySelectorAll('button[type="submit"],button:not([type])'));
    var maxTotalFiles = 5;
    var existingPaths = [];
    try { existingPaths = JSON.parse(pathsField && pathsField.value || '[]'); } catch (_error) { existingPaths = []; }
    if (existingPaths.length + files.length > maxTotalFiles) {
      if (errorPanel) { errorPanel.hidden = false; errorPanel.textContent = 'Attach up to 5 resource files in total.'; }
      event.preventDefault();
      return;
    }
    if (errorPanel) { errorPanel.hidden = true; errorPanel.textContent = ''; }
    if (progressPanel) progressPanel.hidden = false;
    buttons.forEach(function (button) { button.disabled = true; });
    event.preventDefault();
    var selectedFiles = Array.prototype.slice.call(files);
    var totalBytes = selectedFiles.reduce(function (total, file) { return total + file.size; }, 0);
    var completedBytes = 0;
    function setProgress(loaded, currentFile) {
      var percent = totalBytes ? Math.min(100, Math.round((completedBytes + loaded) * 100 / totalBytes)) : 0;
      if (progressBar) progressBar.value = percent;
      if (progressValue) progressValue.textContent = percent + '%';
      if (progressLabel) progressLabel.textContent = 'Uploading ' + currentFile + ' · ' + percent + '%';
    }
    function uploadOne(item, file) {
      return new Promise(function (resolve, reject) {
        var request = new XMLHttpRequest();
        request.open('PUT', item.signed_url, true);
        request.setRequestHeader('Content-Type', item.content_type);
        request.setRequestHeader('cache-control', 'max-age=0');
        request.setRequestHeader('x-upsert', 'false');
        request.upload.addEventListener('progress', function (uploadEvent) {
          setProgress(uploadEvent.lengthComputable ? uploadEvent.loaded : 0, file.name);
        });
        request.addEventListener('load', function () {
          if (request.status >= 200 && request.status < 300) { completedBytes += file.size; resolve(); return; }
          var message = 'Storage rejected the upload (' + request.status + '). Try the file again.';
          try { message = JSON.parse(request.responseText).message || message; } catch (_error) { /* Keep clear status text. */ }
          reject(new Error(message));
        });
        request.addEventListener('error', function () { reject(new Error('The file could not reach private storage. Check your connection and try again.')); });
        request.timeout = 120000;
        request.addEventListener('timeout', function () { reject(new Error('The upload timed out. Try again with fewer or smaller files.')); });
        request.send(file);
      });
    }
    (async function () {
      try {
        if (progressLabel) progressLabel.textContent = 'Preparing a secure upload…';
        var csrf = form.querySelector('input[name="_csrf"]');
        var tokenResponse = await fetch('/learning/assignments/resource-upload-token', {
          method: 'POST', credentials: 'same-origin',
          headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: new URLSearchParams({ _csrf: csrf ? csrf.value : '', files_json: JSON.stringify(selectedFiles.map(function (file) { return { name: file.name, type: file.type, size: file.size }; })) })
        });
        var payload = await tokenResponse.json();
        if (!tokenResponse.ok) throw new Error(payload.error || 'Could not prepare the secure upload.');
        if (!Array.isArray(payload.uploads) || payload.uploads.length !== selectedFiles.length) throw new Error('The secure upload could not be prepared for every file.');
        for (var i = 0; i < selectedFiles.length; i += 1) await uploadOne(payload.uploads[i], selectedFiles[i]);
        var combinedPaths = existingPaths.concat(payload.uploads.map(function (item) { return item.storage_path; }));
        if (pathsField) pathsField.value = JSON.stringify(combinedPaths);
        if (progressBar) progressBar.value = 100;
        if (progressValue) progressValue.textContent = '100%';
        if (progressLabel) progressLabel.textContent = 'Resources are safely uploaded. Saving the assignment…';
        fileInput.disabled = true;
        form.dataset.uploadFinished = 'true';
        buttons.forEach(function (button) { button.disabled = false; });
        form.requestSubmit(submitter || undefined);
      } catch (error) {
        if (errorPanel) { errorPanel.hidden = false; errorPanel.textContent = error.message || 'The upload failed. Try again.'; }
        if (progressLabel) progressLabel.textContent = 'Upload failed';
        buttons.forEach(function (button) { button.disabled = false; });
      }
    })();
  });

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
      progress.replaceChildren();
      var mark = document.createElement('span');
      mark.className = 'auth-login-progress-mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = kind === 'success' ? '✓' : kind === 'danger' ? '!' : '…';
      var copy = document.createElement('span');
      copy.className = 'auth-login-progress-copy';
      var heading = document.createElement('strong');
      heading.textContent = kind === 'success' ? 'You’re signed in' : kind === 'danger' ? 'Sign-in needs attention' : 'Signing in securely';
      var detail = document.createElement('span');
      detail.textContent = message;
      copy.appendChild(heading);
      copy.appendChild(detail);
      progress.appendChild(mark);
      progress.appendChild(copy);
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
          window.setTimeout(function () { window.location.assign(destination.href); }, 1300);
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
    if (!body || !body.hasAttribute('data-live-notifications')) return;

    var timer = null;
    var inFlight = false;
    var retryMs = 12000;
    var stopped = false;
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

    function schedule(delay) {
      if (stopped || document.hidden) return;
      clearTimeout(timer);
      var jitteredDelay = delay >= 5000 ? Math.round(delay * (0.85 + Math.random() * 0.3)) : delay;
      timer = window.setTimeout(poll, jitteredDelay);
    }

    function poll() {
      if (stopped || document.hidden) return;
      if (inFlight) {
        schedule(500);
        return;
      }
      inFlight = true;
      var url = new URL('/api/notifications/poll', window.location.origin);
      fetch(url.href, { credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' })
        .then(function (response) {
          if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json')) {
            throw new Error('Notification request failed');
          }
          return response.json();
        })
        .then(function (result) {
          if (result.counts) updateBadges(result.counts);
          retryMs = 12000;
          schedule(retryMs);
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
    schedule(1000 + Math.round(Math.random() * 10000));
  })();

  (function initThemeToggle() {
    var root = document.documentElement;
    var toggle = document.querySelector('[data-theme-toggle]');
    var status = toggle && toggle.querySelector('[data-theme-status]');
    var themeColor = document.querySelector('meta[name="theme-color"]');
    var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

    function syncTheme() {
      var isDark = root.dataset.theme === 'dark';
      if (toggle) {
        toggle.hidden = false;
        toggle.setAttribute('aria-pressed', String(isDark));
      }
      if (status) status.textContent = isDark ? 'On' : 'Off';
      if (themeColor) themeColor.setAttribute('content', isDark ? '#0B1020' : '#002EA8');
    }

    function applyTheme(theme, preference, persist) {
      root.dataset.theme = theme;
      root.dataset.themePreference = preference;
      if (persist) {
        try {
          window.localStorage.setItem('mrs-theme', theme);
        } catch (error) {
          console.error('Unable to save the colour theme preference.', error);
        }
      }
      syncTheme();
    }

    if (toggle) {
      toggle.addEventListener('click', function () {
        applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark', 'stored', true);
      });
    }

    if (media) {
      var followSystemTheme = function (event) {
        if (root.dataset.themePreference === 'system') {
          applyTheme(event.matches ? 'dark' : 'light', 'system', false);
        }
      };
      if (media.addEventListener) media.addEventListener('change', followSystemTheme);
      else if (media.addListener) media.addListener(followSystemTheme);
    }

    syncTheme();
  })();

  (function initMoreMenu() {
    document.querySelectorAll('[data-more-menu]').forEach(function (menu) {
      var summary = menu.querySelector('summary');
      var scrollTarget = menu.querySelector('[data-scroll-fade-target]');
      var fadeLayers = menu.querySelectorAll('[data-scroll-fade-layer]');
      if (!summary) return;

      function closeMenu() {
        menu.open = false;
        summary.focus();
      }

      menu.querySelectorAll('[data-nav-sheet-close]').forEach(function (button) {
        button.addEventListener('click', closeMenu);
      });

      menu.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && menu.open) {
          event.preventDefault();
          closeMenu();
        }
      });

      function updateScrollFade() {
        var opacity = scrollTarget ? Math.min(scrollTarget.scrollTop / 24, 1) : 0;
        fadeLayers.forEach(function (layer) { layer.style.opacity = String(opacity); });
      }

      if (scrollTarget) {
        scrollTarget.addEventListener('scroll', updateScrollFade, { passive: true });
        menu.addEventListener('toggle', function () {
          if (menu.open) window.requestAnimationFrame(updateScrollFade);
        });
        updateScrollFade();
      }
    });
  })();

  (function initMobileTableCards() {
    document.querySelectorAll('table').forEach(function (table) {
      if (table.matches('.no-mobile-cards, .class-register-grid') || !table.tHead || table.tHead.rows.length !== 1) return;
      var headers = Array.prototype.slice.call(table.tHead.rows[0].cells);
      if (!headers.length || headers.some(function (cell) { return cell.colSpan !== 1 || cell.rowSpan !== 1; })) return;

      var rows = Array.prototype.slice.call(table.tBodies).reduce(function (allRows, body) {
        return allRows.concat(Array.prototype.slice.call(body.rows));
      }, []);
      if (!rows.length) return;
      var eligible = rows.every(function (row) {
        var cells = Array.prototype.slice.call(row.cells);
        return cells.length === headers.length && cells.every(function (cell) {
          return cell.tagName === 'TD' && cell.colSpan === 1 && cell.rowSpan === 1;
        });
      });
      if (!eligible) return;

      table.classList.add('stack-cards');
      var labels = headers.map(function (cell) {
        return cell.textContent.replace(/\s+/g, ' ').trim() || cell.getAttribute('aria-label') || 'Details';
      });
      rows.forEach(function (row) {
        Array.prototype.forEach.call(row.cells, function (cell, index) {
          if (!cell.hasAttribute('data-label')) cell.setAttribute('data-label', labels[index]);
        });
      });
    });
  })();
})();
