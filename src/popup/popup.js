/**
 * Попап: краткое состояние расширения на текущей вкладке, ручное добавление
 * слов и поиск/редактирование/удаление записей в подключённой таблице.
 */

const refs = {
  sheetName: document.getElementById('sheet-name'),
  sheetLink: document.getElementById('sheet-link'),
  commentsCount: document.getElementById('comments-count'),
  marksCount: document.getElementById('marks-count'),
  hint: document.getElementById('hint'),
  error: document.getElementById('error'),
  addText: document.getElementById('add-text'),
  addComment: document.getElementById('add-comment'),
  addWord: document.getElementById('add-word'),
  wordSearch: document.getElementById('word-search'),
  wordsList: document.getElementById('words-list'),
  wordsEmpty: document.getElementById('words-empty'),
  sync: document.getElementById('sync'),
  options: document.getElementById('options'),
};

const state = {
  comments: [],
  search: '',
  spreadsheet: null,
};

/**
 * @param {object} message
 * @returns {Promise<any>}
 */
function send(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      resolve(error ? { ok: false, error: error.message } : response || { ok: false });
    });
  });
}

/**
 * @param {string} message
 */
function showError(message) {
  refs.error.textContent = message;
  refs.error.hidden = !message;
}

function hideError() {
  refs.error.hidden = true;
  refs.error.textContent = '';
}

/**
 * @returns {Promise<chrome.tabs.Tab|null>}
 */
async function getActiveTab() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return Array.isArray(tabs) && tabs[0] ? tabs[0] : null;
  } catch {
    return null;
  }
}

/**
 * Спрашивает у content-скрипта количество подсветок на странице.
 * @param {number|undefined} tabId
 * @returns {Promise<number|null>}
 */
async function countMarks(tabId) {
  if (typeof tabId !== 'number') return null;
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: 'cfc:count-marks' });
    return typeof response?.count === 'number' ? response.count : null;
  } catch {
    return null;
  }
}

/**
 * @param {HTMLElement} tag
 * @param {string} className
 * @param {string} [text]
 * @returns {HTMLElement}
 */
function create(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * @param {Array<object>} comments
 */
function renderWords(comments = state.comments) {
  state.comments = Array.isArray(comments) ? comments : [];
  const query = state.search.trim().toLowerCase();
  const filtered = state.comments.filter((item) => {
    if (!query) return true;
    return (
      String(item.text || '').toLowerCase().includes(query) ||
      String(item.comment || '').toLowerCase().includes(query)
    );
  });

  refs.wordsList.textContent = '';
  for (const item of filtered) {
    const block = create('div', 'word');
    block.setAttribute('data-id', String(item.id));
    block.appendChild(create('div', 'word__text', item.text || ''));
    block.appendChild(create('div', 'word__comment', item.comment || ''));

    const actions = create('div', 'word__actions');
    const editButton = create('button', 'btn btn--small', 'Изменить');
    editButton.type = 'button';
    editButton.setAttribute('data-action', 'edit');
    editButton.addEventListener('click', () => startEditWord(item, block));
    actions.appendChild(editButton);

    const deleteButton = create('button', 'btn btn--small btn--danger', 'Удалить');
    deleteButton.type = 'button';
    deleteButton.setAttribute('data-action', 'delete');
    deleteButton.addEventListener('click', () => void removeWord(item, deleteButton));
    actions.appendChild(deleteButton);

    block.appendChild(actions);
    refs.wordsList.appendChild(block);
  }

  refs.wordsEmpty.hidden = filtered.length > 0;
  if (!filtered.length) {
    refs.wordsEmpty.textContent = state.comments.length
      ? 'Ничего не найдено по запросу.'
      : 'В таблице пока нет слов.';
  }
}

/**
 * @param {object} item
 * @param {HTMLElement} block
 */
function startEditWord(item, block) {
  block.textContent = '';

  const textInput = create('input', 'input');
  textInput.type = 'text';
  textInput.value = item.text || '';
  textInput.placeholder = 'Слово или фраза';
  textInput.autocomplete = 'off';
  textInput.setAttribute('data-role', 'edit-text');
  block.appendChild(textInput);

  const commentInput = create('textarea', 'input input--area');
  commentInput.value = item.comment || '';
  commentInput.placeholder = 'Перевод или комментарий';
  commentInput.setAttribute('data-role', 'edit-comment');
  block.appendChild(commentInput);

  const actions = create('div', 'word__actions');
  const cancelButton = create('button', 'btn btn--small', 'Отмена');
  cancelButton.type = 'button';
  cancelButton.addEventListener('click', () => renderWords());
  actions.appendChild(cancelButton);

  const saveButton = create('button', 'btn btn--small btn--primary', 'Сохранить');
  saveButton.type = 'button';
  saveButton.setAttribute('data-action', 'save');
  saveButton.addEventListener('click', async () => {
    const text = textInput.value.trim();
    const comment = commentInput.value.trim();
    if (!text) {
      showError('Введите слово или фразу.');
      textInput.focus();
      return;
    }
    if (!comment) {
      showError('Введите перевод или комментарий.');
      commentInput.focus();
      return;
    }
    hideError();
    saveButton.disabled = true;
    saveButton.textContent = 'Сохранение…';
    const response = await send({
      type: 'cfc:update-comment',
      id: item.id,
      text,
      comment,
    });
    if (!response.ok) {
      saveButton.disabled = false;
      saveButton.textContent = 'Сохранить';
      showError(response.error || 'Не удалось изменить слово.');
      return;
    }
    if (Array.isArray(response.comments)) renderWords(response.comments);
    else renderWords();
    refs.commentsCount.textContent = String(state.comments.length);
  });
  actions.appendChild(saveButton);
  block.appendChild(actions);

  textInput.focus();
}

/**
 * @param {object} item
 * @param {HTMLButtonElement} button
 */
async function removeWord(item, button) {
  if (!window.confirm(`Удалить слово «${String(item.text || '').slice(0, 80)}» из таблицы?`)) {
    return;
  }
  hideError();
  button.disabled = true;
  const response = await send({ type: 'cfc:delete-comment', id: item.id });
  if (!response.ok) {
    button.disabled = false;
    showError(response.error || 'Не удалось удалить слово.');
    return;
  }
  if (Array.isArray(response.comments)) renderWords(response.comments);
  else renderWords();
  refs.commentsCount.textContent = String(state.comments.length);
}

async function addWord() {
  const text = refs.addText.value.trim();
  const comment = refs.addComment.value.trim();
  if (!text) {
    showError('Введите слово или фразу.');
    refs.addText.focus();
    return;
  }
  if (!comment) {
    showError('Введите перевод или комментарий.');
    refs.addComment.focus();
    return;
  }
  hideError();
  refs.addWord.disabled = true;
  refs.addWord.textContent = 'Добавляем…';

  const tab = await getActiveTab();
  const response = await send({
    type: 'cfc:add-comment',
    text,
    comment,
    url: tab?.url || '',
    title: tab?.title || '',
  });

  refs.addWord.disabled = false;
  refs.addWord.textContent = 'Добавить';
  if (!response.ok) {
    showError(response.error || 'Не удалось добавить слово.');
    return;
  }
  refs.addText.value = '';
  refs.addComment.value = '';
  if (Array.isArray(response.comments)) renderWords(response.comments);
  refs.commentsCount.textContent = String(state.comments.length);
}

async function refresh() {
  const response = await send({ type: 'cfc:get-state' });
  if (!response.ok) {
    showError(response.error || 'Не удалось получить состояние расширения.');
    return;
  }

  const spreadsheet = response.settings?.spreadsheet || null;
  state.spreadsheet = spreadsheet;
  refs.sheetName.textContent = spreadsheet
    ? spreadsheet.title || spreadsheet.id
    : 'не выбрана';
  refs.sheetLink.hidden = !spreadsheet;
  if (spreadsheet) {
    refs.sheetLink.href =
      spreadsheet.url || `https://docs.google.com/spreadsheets/d/${spreadsheet.id}/edit`;
  }

  const comments = Array.isArray(response.comments) ? response.comments : [];
  refs.commentsCount.textContent = String(comments.length);
  renderWords(comments);

  if (!response.clientConfigured) {
    showError('Client ID Google не задан. Откройте «Настройки» → «Диагностика подключения к Google».');
  } else if (!response.authorized) {
    showError(
      'Аккаунт Google не подключён. «Настройки» → «Подключить Google». Если вход не удался — откройте «Диагностику».',
    );
  } else if (response.sync?.error) {
    showError(`Ошибка синхронизации: ${response.sync.error}`);
  } else {
    hideError();
  }

  refs.hint.textContent = spreadsheet
    ? 'Выделите текст на странице, нажмите правую кнопку мыши и выберите «Добавить комментарий».'
    : 'Сначала выберите Google Таблицу в настройках — из неё расширение загрузит комментарии.';

  const tab = await getActiveTab();
  const marks = await countMarks(tab?.id);
  refs.marksCount.textContent = marks === null ? '—' : String(marks);
}

refs.addWord.addEventListener('click', () => void addWord());

refs.wordSearch.addEventListener('input', () => {
  state.search = refs.wordSearch.value;
  renderWords();
});

refs.sync.addEventListener('click', async () => {
  refs.sync.disabled = true;
  refs.sync.textContent = 'Обновляем…';
  const response = await send({ type: 'cfc:sync' });
  refs.sync.disabled = false;
  refs.sync.textContent = 'Синхронизировать';
  if (!response.ok) showError(response.error || 'Не удалось синхронизировать.');
  await refresh();
});

refs.options.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

void refresh();
