(function () {
  var form = document.querySelector('[data-upload-progress-form]');
  var classField = document.getElementById('class_id');
  var subjectField = document.getElementById('subject_id');
  var bankSelect = document.getElementById('question_bank_item');
  var bankStatus = document.getElementById('question_bank_status');
  var outcomeSelect = document.getElementById('curriculum_item_id');
  var outcomeStatus = document.getElementById('curriculum_outcome_status');
  var questionList = document.querySelector('[data-question-list]');
  var questionsField = document.querySelector('[data-questions-json]');
  var questionStatus = document.getElementById('question_editor_status');
  if (!form || !questionList || !questionsField) return;

  var types = [
    ['multiple_choice', 'Multiple choice'],
    ['multiple_response', 'Select all correct answers'],
    ['true_false', 'True or false'],
    ['short_answer', 'Short answer'],
    ['fill_blank', 'Fill in the blank'],
    ['matching', 'Match the pairs'],
    ['written', 'Written response']
  ];
  var questions = [];
  var initialQuestionsValid = true;
  var bankItems = [];

  function loadOutcomes() {
    if (!outcomeSelect || !outcomeStatus || !classField || !subjectField) return;
    var selectedClass = classField.value;
    var selectedSubject = subjectField.value;
    if (!selectedClass || !selectedSubject) {
      outcomeSelect.replaceChildren(new Option('Optional — choose outcome', ''));
      outcomeStatus.textContent = 'Choose a class and subject to load matching outcomes.';
      return;
    }
    var classOption = classField.options[classField.selectedIndex];
    var params = new URLSearchParams({
      class_id: selectedClass,
      subject_id: selectedSubject,
      grade: classOption ? classOption.dataset.grade : ''
    });
    var previousValue = outcomeSelect.value;
    outcomeStatus.textContent = 'Loading approved outcomes…';
    fetch('/learning/assignments/outcomes?' + params.toString(), {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    }).then(function (response) {
      if (!response.ok) throw new Error('Outcomes unavailable');
      return response.json();
    }).then(function (data) {
      outcomeSelect.replaceChildren(new Option('Optional — choose outcome', ''));
      (data.outcomes || []).forEach(function (item) {
        outcomeSelect.add(new Option(item.item_text, item.id));
      });
      if (Array.prototype.some.call(outcomeSelect.options, function (option) { return option.value === previousValue; })) {
        outcomeSelect.value = previousValue;
      }
      outcomeStatus.textContent = data.outcomes && data.outcomes.length
        ? 'Approved outcomes for this class and subject.'
        : 'No approved outcomes found. You can still create an assignment without linking one.';
    }).catch(function () {
      outcomeStatus.textContent = 'Could not load outcomes. You can still create the assignment without linking one.';
    });
  }

  function accepted(question) {
    if (question.type === 'true_false') return question.acceptedAnswers.slice(0, 1);
    if (question.type === 'short_answer' || question.type === 'fill_blank') {
      return question.acceptedAnswers
        .flatMap(function (answer) { return Array.isArray(answer) ? answer : [answer]; })
        .filter(function (answer) { return typeof answer === 'string'; });
    }
    if (question.type === 'multiple_choice') {
      return question.acceptedAnswers.filter(function (answer) { return typeof answer === 'string'; });
    }
    if (question.type === 'multiple_response') {
      return question.acceptedAnswers.filter(Array.isArray);
    }
    if (question.type === 'matching') {
      return question.acceptedAnswers.filter(function (answer) {
        return answer && typeof answer === 'object' && !Array.isArray(answer);
      });
    }
    return [];
  }

  function normalizeQuestion(value) {
    value = value && typeof value === 'object' ? value : {};
    var type = types.some(function (item) { return item[0] === value.type; }) ? value.type : 'multiple_choice';
    var options = Array.isArray(value.options) ? value.options.map(function (option) {
      return option && typeof option === 'object'
        ? { left: String(option.left || ''), right: String(option.right || '') }
        : String(option || '');
    }) : [];
    if (type === 'matching' && options.length < 2) options = [{ left: '', right: '' }, { left: '', right: '' }];
    if (['multiple_choice', 'multiple_response'].includes(type) && options.length < 2) options = ['', ''];
    return {
      prompt: String(value.prompt || ''),
      type: type,
      options: options,
      acceptedAnswers: Array.isArray(value.acceptedAnswers) ? value.acceptedAnswers : [],
      marks: Number(value.marks) > 0 ? Number(value.marks) : 1,
      explanation: String(value.explanation || '')
    };
  }

  try {
    var initial = JSON.parse(questionsField.value || '[]');
    if (!Array.isArray(initial)) throw new Error('Question data must be a list.');
    questions = initial.map(normalizeQuestion);
  } catch (_error) {
    initialQuestionsValid = false;
    questions = [];
  }

  function createField(labelText, element, className) {
    var wrapper = document.createElement('div');
    wrapper.className = className || 'learning-question-field';
    var label = document.createElement('label');
    var id = 'learning-question-' + Math.random().toString(36).slice(2);
    label.htmlFor = id;
    label.textContent = labelText;
    element.id = id;
    wrapper.append(label, element);
    return wrapper;
  }

  function input(type, value, attributes) {
    var element = document.createElement('input');
    element.type = type;
    element.className = type === 'radio' || type === 'checkbox' ? 'learning-question-check' : 'form-control';
    if (value !== undefined) element.value = value;
    Object.keys(attributes || {}).forEach(function (key) { element.setAttribute(key, attributes[key]); });
    return element;
  }

  function textarea(value, attributes) {
    var element = document.createElement('textarea');
    element.className = 'form-control';
    element.value = value || '';
    Object.keys(attributes || {}).forEach(function (key) { element.setAttribute(key, attributes[key]); });
    return element;
  }

  function button(label, className, action, index) {
    var element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.textContent = label;
    element.dataset.questionAction = action;
    element.dataset.questionIndex = String(index);
    return element;
  }

  function choiceRows(card, question, index) {
    var minOptions = question.type === 'matching' ? 2 : 2;
    var maxOptions = question.type === 'multiple_choice' ? 8 : question.type === 'multiple_response' ? 12 : 10;
    question.options.forEach(function (option, optionIndex) {
      var row = document.createElement('div');
      row.className = 'learning-question-choice';
      var optionText = question.type === 'matching'
        ? input('text', option.left, { maxlength: '250', placeholder: 'Item to match' })
        : input('text', option, { maxlength: '250', placeholder: 'Answer choice' });
      optionText.dataset.questionField = question.type === 'matching' ? 'match-left' : 'option';
      optionText.dataset.questionIndex = String(index);
      optionText.dataset.optionIndex = String(optionIndex);
      optionText.setAttribute('aria-label', question.type === 'matching' ? 'Item ' + (optionIndex + 1) : 'Answer choice ' + (optionIndex + 1));
      row.append(optionText);

      if (question.type === 'matching') {
        var matchText = input('text', option.right, { maxlength: '250', placeholder: 'Matching answer' });
        matchText.dataset.questionField = 'match-right';
        matchText.dataset.questionIndex = String(index);
        matchText.dataset.optionIndex = String(optionIndex);
        matchText.setAttribute('aria-label', 'Matching answer ' + (optionIndex + 1));
        row.append(matchText);
      } else {
        var correct = input(question.type === 'multiple_choice' ? 'radio' : 'checkbox', undefined, {
          name: 'learning-question-correct-' + index
        });
        correct.dataset.questionField = 'correct';
        correct.dataset.questionIndex = String(index);
        correct.dataset.optionIndex = String(optionIndex);
        correct.checked = question.type === 'multiple_choice'
          ? question.acceptedAnswers[0] === option
          : Array.isArray(question.acceptedAnswers[0]) && question.acceptedAnswers[0].includes(option);
        var correctLabel = document.createElement('label');
        correctLabel.className = 'learning-question-correct';
        correctLabel.append(correct);
        correctLabel.append(document.createTextNode(question.type === 'multiple_choice' ? 'Correct answer' : 'Correct'));
        row.append(correctLabel);
      }

      var remove = button('Remove', 'btn btn-secondary btn-sm', 'remove-option', index);
      remove.dataset.optionIndex = String(optionIndex);
      remove.setAttribute('aria-label', 'Remove ' + (question.type === 'matching' ? 'matching pair ' : 'answer choice ') + (optionIndex + 1));
      remove.disabled = question.options.length <= minOptions;
      row.append(remove);
      card.append(row);
    });

    if (question.type === 'multiple_choice' || question.type === 'multiple_response' || question.type === 'matching') {
      var add = button(question.type === 'matching' ? 'Add matching pair' : 'Add answer choice', 'btn btn-secondary btn-sm', 'add-option', index);
      add.disabled = question.options.length >= maxOptions;
      card.append(add);
    }
  }

  function render() {
    questionList.replaceChildren();
    questions.forEach(function (question, index) {
      var card = document.createElement('fieldset');
      card.className = 'learning-question-card';
      var legend = document.createElement('legend');
      legend.textContent = 'Question ' + (index + 1);
      card.append(legend);

      var top = document.createElement('div');
      top.className = 'learning-question-fields';
      var prompt = textarea(question.prompt, { maxlength: '4000', rows: '3', placeholder: 'Write the question learners will answer' });
      prompt.dataset.questionField = 'prompt';
      prompt.dataset.questionIndex = String(index);
      top.append(createField('Question', prompt));

      var typeSelect = document.createElement('select');
      typeSelect.className = 'form-control';
      typeSelect.dataset.questionField = 'type';
      typeSelect.dataset.questionIndex = String(index);
      types.forEach(function (item) {
        var option = new Option(item[1], item[0]);
        option.selected = question.type === item[0];
        typeSelect.add(option);
      });
      top.append(createField('Answer format', typeSelect));

      var marks = input('number', String(question.marks), { min: '0.01', max: '100000', step: '0.01' });
      marks.dataset.questionField = 'marks';
      marks.dataset.questionIndex = String(index);
      top.append(createField('Marks', marks));
      card.append(top);

      if (question.type === 'multiple_choice' || question.type === 'multiple_response') {
        var help = document.createElement('p');
        help.className = 'learning-question-hint';
        help.textContent = question.type === 'multiple_choice'
          ? 'Add at least two choices, then mark the correct one.'
          : 'Add choices and select every correct answer.';
        card.append(help);
        choiceRows(card, question, index);
      } else if (question.type === 'true_false') {
        var answer = document.createElement('select');
        answer.className = 'form-control';
        answer.dataset.questionField = 'true-false-answer';
        answer.dataset.questionIndex = String(index);
        [['', 'Choose the correct answer'], ['true', 'True'], ['false', 'False']].forEach(function (item) {
          var option = new Option(item[1], item[0]);
          option.selected = String(question.acceptedAnswers[0] || '').toLowerCase() === item[0];
          answer.add(option);
        });
        card.append(createField('Correct answer', answer));
      } else if (question.type === 'short_answer' || question.type === 'fill_blank') {
        var acceptedAnswers = question.acceptedAnswers
          .flatMap(function (answer) { return Array.isArray(answer) ? answer : [answer]; })
          .filter(function (answer) { return typeof answer === 'string'; }).join('\n');
        var answers = textarea(acceptedAnswers, {
          rows: '3',
          maxlength: '2000',
          placeholder: 'Enter each accepted answer on a new line'
        });
        answers.dataset.questionField = 'accepted-answers';
        answers.dataset.questionIndex = String(index);
        card.append(createField('Accepted answers', answers));
        var answerHint = document.createElement('small');
        answerHint.className = 'learning-question-hint';
        answerHint.textContent = question.type === 'fill_blank'
          ? 'Use ____ in the question to show where the answer belongs. Add one accepted answer per line.'
          : 'Add alternative accepted answers on separate lines.';
        card.append(answerHint);
      } else if (question.type === 'matching') {
        var matchingHint = document.createElement('p');
        matchingHint.className = 'learning-question-hint';
        matchingHint.textContent = 'Enter each item and its matching answer.';
        card.append(matchingHint);
        choiceRows(card, question, index);
      } else {
        var writtenHint = document.createElement('p');
        writtenHint.className = 'learning-question-hint';
        writtenHint.textContent = 'Learners write their response. A teacher marks this question.';
        card.append(writtenHint);
      }

      var explanation = textarea(question.explanation, {
        rows: '2',
        maxlength: '4000',
        placeholder: 'Optional: explain the correct answer after marking'
      });
      explanation.dataset.questionField = 'explanation';
      explanation.dataset.questionIndex = String(index);
      card.append(createField('Feedback explanation (optional)', explanation));
      card.append(button('Remove question', 'btn btn-secondary btn-sm learning-question-remove', 'remove-question', index));
      questionList.append(card);
    });
    updateSummary();
  }

  function rebuildAccepted(question, card) {
    var selected = Array.prototype.slice.call(card.querySelectorAll('[data-question-field="correct"]:checked'));
    if (question.type === 'multiple_choice') {
      question.acceptedAnswers = selected.length ? [question.options[Number(selected[0].dataset.optionIndex)]] : [];
    } else if (question.type === 'multiple_response') {
      var values = selected.map(function (element) { return question.options[Number(element.dataset.optionIndex)]; }).filter(Boolean);
      question.acceptedAnswers = values.length ? [values] : [];
    } else if (question.type === 'matching') {
      var pairs = {};
      question.options.forEach(function (option) {
        if (option.left.trim() && option.right.trim()) pairs[option.left.trim()] = option.right.trim();
      });
      question.acceptedAnswers = Object.keys(pairs).length ? [pairs] : [];
    }
  }

  function syncHidden() {
    questionsField.value = JSON.stringify(questions.map(function (question) {
      return {
        prompt: question.prompt,
        type: question.type,
        options: question.options,
        acceptedAnswers: accepted(question),
        marks: question.marks,
        explanation: question.explanation
      };
    }));
    initialQuestionsValid = true;
  }

  function updateSummary() {
    var total = questions.reduce(function (sum, question) { return sum + (Number(question.marks) || 0); }, 0);
    var maxMarks = document.getElementById('max_marks');
    if (questions.length && total > 0 && maxMarks) maxMarks.value = String(Number(total.toFixed(2)));
    if (!questionStatus) return;
    questionStatus.textContent = questions.length
      ? questions.length + ' question' + (questions.length === 1 ? '' : 's') + ' · ' + Number(total.toFixed(2)) + ' marks total'
      : initialQuestionsValid ? 'No questions added. Written questions are marked by a teacher.' : 'Previous question data could not be loaded. Add a question to replace it.';
  }

  questionList.addEventListener('input', function (event) {
    var field = event.target.dataset.questionField;
    var index = Number(event.target.dataset.questionIndex);
    var question = questions[index];
    if (!question || !field || field === 'type' || field === 'correct' || field === 'true-false-answer') return;
    var optionIndex = Number(event.target.dataset.optionIndex);
    if (field === 'prompt' || field === 'explanation') question[field] = event.target.value;
    else if (field === 'marks') question.marks = Number(event.target.value);
    else if (field === 'option') question.options[optionIndex] = event.target.value;
    else if (field === 'match-left') question.options[optionIndex].left = event.target.value;
    else if (field === 'match-right') question.options[optionIndex].right = event.target.value;
    else if (field === 'accepted-answers') {
      question.acceptedAnswers = event.target.value.split(/\r?\n/).map(function (answer) { return answer.trim(); }).filter(Boolean);
    }
    rebuildAccepted(question, event.target.closest('.learning-question-card'));
    syncHidden();
    updateSummary();
  });

  questionList.addEventListener('change', function (event) {
    var field = event.target.dataset.questionField;
    var index = Number(event.target.dataset.questionIndex);
    var question = questions[index];
    if (!question || !field) return;
    if (field === 'type') {
      question.type = event.target.value;
      question.acceptedAnswers = [];
      if (question.type === 'matching') question.options = [{ left: '', right: '' }, { left: '', right: '' }];
      else if (question.type === 'multiple_choice' || question.type === 'multiple_response') question.options = ['', ''];
      else question.options = [];
      render();
      syncHidden();
      return;
    }
    if (field === 'true-false-answer') question.acceptedAnswers = event.target.value ? [event.target.value] : [];
    if (field === 'correct') rebuildAccepted(question, event.target.closest('.learning-question-card'));
    syncHidden();
  });

  questionList.addEventListener('click', function (event) {
    var action = event.target.closest('[data-question-action]');
    if (!action) return;
    var index = Number(action.dataset.questionIndex);
    var question = questions[index];
    if (action.dataset.questionAction === 'remove-question') questions.splice(index, 1);
    if (action.dataset.questionAction === 'add-option' && question) {
      question.options.push(question.type === 'matching' ? { left: '', right: '' } : '');
    }
    if (action.dataset.questionAction === 'remove-option' && question) {
      question.options.splice(Number(action.dataset.optionIndex), 1);
    }
    render();
    questions.forEach(function (item, itemIndex) {
      rebuildAccepted(item, questionList.children[itemIndex]);
    });
    syncHidden();
  });

  document.getElementById('add_assignment_question').addEventListener('click', function () {
    questions.push(normalizeQuestion({ type: 'multiple_choice', options: ['', ''], marks: 1 }));
    render();
    syncHidden();
    var prompt = questionList.querySelector('[data-question-field="prompt"]:last-of-type');
    if (prompt) prompt.focus();
  });

  if (bankSelect && bankStatus) {
    function loadQuestionBank() {
      var selectedClass = classField.value;
      var selectedSubject = subjectField.value;
      bankItems = [];
      bankSelect.replaceChildren(new Option('Choose a question', ''));
      if (!selectedClass || !selectedSubject) {
        bankStatus.textContent = 'Choose the class and subject above to load matching questions.';
        return;
      }
      bankStatus.textContent = 'Loading saved questions…';
      var params = new URLSearchParams({ class_id: selectedClass, subject_id: selectedSubject });
      fetch('/learning/question-bank/items?' + params.toString(), {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' }
      }).then(function (response) {
        if (!response.ok) throw new Error('Question bank unavailable');
        return response.json();
      }).then(function (data) {
        bankItems = data.items || [];
        bankItems.forEach(function (item, index) {
          bankSelect.add(new Option(item.prompt.slice(0, 120) + ' · ' + item.marks + ' marks', String(index)));
        });
        bankStatus.textContent = bankItems.length
          ? bankItems.length + ' saved question(s) available for this subject and grade.'
          : 'No saved questions for this subject and grade yet.';
      }).catch(function () {
        bankStatus.textContent = 'Could not load the question bank. You can still add questions above.';
      });
    }

    classField.addEventListener('change', function () {
      var selectedClass = this.value;
      Array.from(subjectField.options).forEach(function (option) {
        option.hidden = !!option.value && option.dataset.class !== selectedClass;
        option.disabled = option.hidden;
        if (option.selected && option.hidden) subjectField.value = '';
      });
      loadOutcomes();
      loadQuestionBank();
    });
    subjectField.addEventListener('change', function () {
      loadOutcomes();
      loadQuestionBank();
    });
    document.getElementById('add_bank_question').addEventListener('click', function () {
      var item = bankItems[Number(bankSelect.value)];
      if (!item) {
        bankStatus.textContent = 'Choose a saved question first.';
        return;
      }
      questions.push(normalizeQuestion({
        prompt: item.prompt,
        type: item.type,
        options: item.options,
        acceptedAnswers: item.acceptedAnswers,
        marks: item.marks,
        explanation: item.explanation
      }));
      render();
      syncHidden();
      bankStatus.textContent = 'Saved question added to this assignment.';
    });
    loadOutcomes();
    if (classField.value && subjectField.value) loadQuestionBank();
  }

  form.addEventListener('submit', function (event) {
    if (!initialQuestionsValid) {
      event.preventDefault();
      document.querySelector('.learning-assignment-optional').open = true;
      questionStatus.textContent = 'Previous question data could not be loaded. Add a question to replace it.';
      return;
    }
    syncHidden();
    if (questions.some(function (question) { return !question.prompt.trim(); })) {
      event.preventDefault();
      document.querySelector('.learning-assignment-optional').open = true;
      var emptyPrompt = questionList.querySelector('[data-question-field="prompt"]');
      if (emptyPrompt) emptyPrompt.focus();
      questionStatus.textContent = 'Add a prompt to every question before saving.';
      return;
    }
    var autoMark = form.querySelector('[name="auto_mark"]');
    if (autoMark && autoMark.checked && (!questions.length || questions.some(function (question) {
      return question.type === 'written' || !accepted(question).length;
    }))) {
      event.preventDefault();
      document.querySelectorAll('.learning-assignment-optional')[1].open = true;
      document.querySelector('.learning-assignment-optional').open = true;
      questionStatus.textContent = 'Automatic marking needs an answer key for every objective question. Written questions must be marked by a teacher.';
    }
  });

  render();
})();
