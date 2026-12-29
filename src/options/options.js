/**
 * Логика страницы настроек: подключение аккаунта Google, выбор таблицы,
 * просмотр и удаление комментариев.
 */

const refs = {
  clientWarning: document.getElementById('client-warning'),
  extensionIdWarning: document.getElementById('extension-id-warning'),
  authStatus: document.getElementById('auth-status'),
  authText: document.getElementById('auth-text'),
  authEmail: document.getElementById('auth-email'),
  sheetSummary: document.getElementById('sheet-summary'),
  syncState: document.getElementById('sync-state'),
  picker: document.getElementById('picker'),
  pickerSearch: document.getElementById('picker-search'),
  pickerList: document.getElementById('picker-list'),
  pickerManual: document.getElementById('picker-manual'),
  commentsCount: document.getElementById('comments-count'),
  commentsFilter: document.getElementById('comments-filter'),
  commentsBody: document.getElementById('comments-body'),
  commentsEmpty: document.getElementById('comments-empty'),
  newCommentText: document.getElementById('new-comment-text'),
  newCommentComment: document.getElementById('new-comment-comment'),
  diagResult: document.getElementById('diag-result'),
  diagExtensionId: document.getElementById('diag-extension-id'),
  diagClientId: document.getElementById('diag-client-id'),
  diagWebClientId: document.getElementById('diag-web-client-id'),
  diagRedirect: document.getElementById('diag-redirect'),
  diagRedirect2: document.getElementById('diag-redirect-2'),
  redirectUriWarning: document.getElementById('redirect-uri-warning'),
  webClientId: document.getElementById('web-client-id'),
  toast: document.getElementById('toast'),
};

const state = {
  settings: { spreadsheet: null, oauth: { webClientId: '', signedOut: false } },
  comments: [],
  sync: { at: null, error: null },
  authorized: false,
  email: '',
  clientConfigured: false,
  auth: {
    extensionId: '',
    redirectUri: '',
    manifestClientId: '',
    manifestClientConfigured: false,
    webClientId: '',
    clientConfigured: false,
  },
  filter: '',
  busy: false,
};

/**
 * @param {object} message
 * @returns {Promise<any>}
 */
function send(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        resolve({ ok: false, error: error.message });
        return;
      }
      resolve(response || { ok: false, error: 'Расширение не ответило на запрос.' });
    });
  });
}

let toastTimer = null;

/**
 * @param {string} text
 * @param {'success'|'error'|undefined} kind
 */
function showToast(text, kind) {
  if (!text) return;
  refs.toast.textContent = text;
  refs.toast.className = 'toast';
  if (kind === 'error') refs.toast.classList.add('toast--error');
  if (kind === 'success') refs.toast.classList.add('toast--success');
  refs.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    refs.toast.hidden = true;
    toastTimer = null;
  }, 4500);
}

/**
 * @param {string} value
 * @returns {string}
 */
function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return date.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

/**
 * @param {string} value
 * @returns {string}
 */
function hostOf(value) {
  if (!value) return '';
  try {
    return new URL(value).hostname.replace(/^www\./, '');
  } catch {
    return value;
  }
}

/**
 * Выполняет асинхронное действие с блокировкой кнопок и показом ошибок.
 * @param {string} label
 * @param {() => Promise<void>} task
 */
async function runTask(label, task) {
  if (state.busy) return;
  state.busy = true;
  document.body.style.cursor = 'progress';
  try {
    await task();
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), 'error');
  } finally {
    state.busy = false;
    document.body.style.cursor = '';
  }
}

function renderAuth() {
  const { authorized, email, clientConfigured } = state;
  refs.clientWarning.hidden = clientConfigured;
  if (refs.redirectUriWarning) {
    refs.redirectUriWarning.textContent = state.auth.redirectUri || '—';
  }
  if (refs.extensionIdWarning) {
    refs.extensionIdWarning.textContent = state.auth.extensionId || chrome.runtime.id || '—';
  }

  refs.authStatus.className = 'status';
  if (!clientConfigured) {
    refs.authText.textContent = 'Не настроено';
    refs.authStatus.classList.add('status--warn');
  } else if (authorized) {
    refs.authText.textContent = 'Подключено';
    refs.authStatus.classList.add('status--ok');
  } else {
    refs.authText.textContent = 'Не подключено';
    refs.authStatus.classList.add('status--warn');
  }

  refs.authEmail.textContent = authorized
    ? email
      ? `Аккаунт: ${email}`
      : 'Доступ к Google выдан, но Chrome не сообщил адрес аккаунта.'
    : '';

  renderDiagnostics();
}

function renderDiagnostics() {
  const auth = state.auth || {};
  const extensionId = auth.extensionId || chrome.runtime.id || '';
  const redirectUri = auth.redirectUri || '';
  const oauth = state.settings.oauth || { webClientId: '' };
  const manifestClientId = auth.manifestClientId || '';
  const webClientId = oauth.webClientId || auth.webClientId || '';

  if (refs.diagExtensionId) refs.diagExtensionId.textContent = extensionId || '—';
  if (refs.diagClientId) {
    refs.diagClientId.textContent = manifestClientId || 'не задан (заглушка)';
  }
  if (refs.diagWebClientId) {
    refs.diagWebClientId.textContent = webClientId || 'не указан';
  }
  if (refs.diagRedirect) refs.diagRedirect.textContent = redirectUri || '—';
  if (refs.diagRedirect2) refs.diagRedirect2.textContent = redirectUri || '—';

  if (refs.webClientId && document.activeElement !== refs.webClientId) {
    refs.webClientId.value = oauth.webClientId || '';
  }
}

/**
 * @param {string} text
 * @param {'error'|'ok'|undefined} kind
 */
function showDiagResult(text, kind) {
  if (!refs.diagResult) return;
  refs.diagResult.hidden = !text;
  refs.diagResult.textContent = text || '';
  refs.diagResult.className = kind === 'ok' ? 'diag-result diag-result--ok' : 'diag-result';
  if (text) {
    const details = document.getElementById('diag');
    if (details) details.open = true;
  }
}

/**
 * @param {string} text
 * @param {string} label
 */
async function copyText(text, label) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label} скопирован.`, 'success');
  } catch {
    showToast(`Не удалось скопировать ${label.toLowerCase()}.`, 'error');
  }
}

function renderSheet() {
  const spreadsheet = state.settings.spreadsheet;
  refs.sheetSummary.textContent = '';

  if (!spreadsheet) {
    const message = document.createElement('span');
    message.className = 'muted';
    message.textContent = 'Таблица не выбрана — выберите её ниже, чтобы загрузить комментарии.';
    refs.sheetSummary.appendChild(message);
  } else {
    const name = document.createElement('span');
    name.className = 'sheet__name';
    name.textContent = spreadsheet.title || spreadsheet.id;
    refs.sheetSummary.appendChild(name);

    const link = document.createElement('a');
    link.className = 'sheet__link';
    link.href = spreadsheet.url || `https://docs.google.com/spreadsheets/d/${spreadsheet.id}/edit`;
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    link.textContent = 'Открыть в Google Таблицах';
    refs.sheetSummary.appendChild(link);
  }

  if (state.sync?.error) {
    refs.syncState.textContent = `Ошибка синхронизации: ${state.sync.error}`;
    refs.syncState.style.color = '#b42318';
  } else if (state.sync?.at) {
    refs.syncState.textContent = `Последняя синхронизация: ${formatDateTime(
      new Date(state.sync.at).toISOString(),
    )}`;
    refs.syncState.style.color = '';
  } else {
    refs.syncState.textContent = '';
    refs.syncState.style.color = '';
  }
}

function renderComments() {
  const filter = state.filter.trim().toLowerCase();
  const comments = state.comments.filter((item) => {
    if (!filter) return true;
    return (
      String(item.text || '').toLowerCase().includes(filter) ||
      String(item.comment || '').toLowerCase().includes(filter) ||
      String(item.title || '').toLowerCase().includes(filter)
    );
  });

  refs.commentsCount.textContent = String(state.comments.length);
  refs.commentsBody.textContent = '';

  for (const item of comments) {
    const row = document.createElement('tr');

    const textCell = document.createElement('td');
    textCell.className = 'table__text';
    textCell.textContent = item.text;
    row.appendChild(textCell);

    const commentCell = document.createElement('td');
    commentCell.textContent = item.comment;
    row.appendChild(commentCell);

    const pageCell = document.createElement('td');
    if (item.url) {
      const link = document.createElement('a');
      link.className = 'table__link';
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noreferrer noopener';
      link.textContent = hostOf(item.url) || item.url;
      link.title = item.title || item.url;
      pageCell.appendChild(link);
    } else if (item.title) {
      pageCell.textContent = item.title;
    } else {
      pageCell.textContent = '—';
    }
    row.appendChild(pageCell);

    const dateCell = document.createElement('td');
    dateCell.textContent = formatDateTime(item.createdAt);
    row.appendChild(dateCell);

    const actionCell = document.createElement('td');
    const actions = document.createElement('div');
    actions.className = 'table__actions';

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn btn--small';
    edit.textContent = 'Изменить';
    edit.addEventListener('click', () => startEditComment(item, row));
    actions.appendChild(edit);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn--small btn--danger';
    remove.textContent = 'Удалить';
    remove.addEventListener('click', () => void removeComment(item));
    actions.appendChild(remove);

    actionCell.appendChild(actions);
    row.appendChild(actionCell);

    refs.commentsBody.appendChild(row);
  }

  refs.commentsEmpty.hidden = comments.length > 0;
  if (!comments.length) {
    refs.commentsEmpty.textContent = state.comments.length
      ? 'Ничего не найдено по фильтру.'
      : 'Комментариев пока нет. Добавьте первый через контекстное меню на любой странице.';
  }
}

/**
 * Переводит строку таблицы комментариев в режим редактирования.
 * @param {{id: string, text: string, comment: string}} item
 * @param {HTMLTableRowElement} row
 */
function startEditComment(item, row) {
  row.textContent = '';

  const textCell = document.createElement('td');
  textCell.className = 'table__text';
  const textInput = document.createElement('input');
  textInput.type = 'text';
  textInput.className = 'input input--cell';
  textInput.value = item.text || '';
  textInput.setAttribute('data-role', 'edit-text');
  textInput.setAttribute('aria-label', 'Слово или фраза');
  textCell.appendChild(textInput);
  row.appendChild(textCell);

  const commentCell = document.createElement('td');
  const commentInput = document.createElement('textarea');
  commentInput.className = 'input input--cell';
  commentInput.value = item.comment || '';
  commentInput.setAttribute('data-role', 'edit-comment');
  commentInput.setAttribute('aria-label', 'Перевод или комментарий');
  commentCell.appendChild(commentInput);
  row.appendChild(commentCell);

  const pageCell = document.createElement('td');
  pageCell.textContent = item.url ? hostOf(item.url) : item.title || '—';
  row.appendChild(pageCell);

  const dateCell = document.createElement('td');
  dateCell.textContent = formatDateTime(item.createdAt);
  row.appendChild(dateCell);

  const actionCell = document.createElement('td');
  const actions = document.createElement('div');
  actions.className = 'table__actions';

  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'btn btn--small btn--primary';
  save.textContent = 'Сохранить';
  save.setAttribute('data-action', 'save-edit');
  save.addEventListener('click', () => void saveComment(item, textInput, commentInput, save));
  actions.appendChild(save);

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn--small';
  cancel.textContent = 'Отмена';
  cancel.addEventListener('click', () => renderComments());
  actions.appendChild(cancel);

  actionCell.appendChild(actions);
  row.appendChild(actionCell);

  textInput.focus();
}

/**
 * @param {{id: string}} item
 * @param {HTMLInputElement} textInput
 * @param {HTMLTextAreaElement} commentInput
 * @param {HTMLButtonElement} saveButton
 */
async function saveComment(item, textInput, commentInput, saveButton) {
  const text = textInput.value.trim();
  const comment = commentInput.value.trim();
  if (!text) {
    showToast('Введите слово или фразу.', 'error');
    textInput.focus();
    return;
  }
  if (!comment) {
    showToast('Введите перевод или комментарий.', 'error');
    commentInput.focus();
    return;
  }
  await runTask('update', async () => {
    saveButton.disabled = true;
    const response = await send({
      type: 'cfc:update-comment',
      id: item.id,
      text,
      comment,
    });
    saveButton.disabled = false;
    if (!response.ok) throw new Error(response.error || 'Не удалось изменить комментарий.');
    state.comments = response.comments || [];
    renderComments();
    showToast('Комментарий обновлён.', 'success');
  });
}

/**
 * Добавляет слово и перевод вручную, без выделения текста на странице.
 */
async function addManualComment() {
  const text = refs.newCommentText ? refs.newCommentText.value.trim() : '';
  const comment = refs.newCommentComment ? refs.newCommentComment.value.trim() : '';
  if (!text) {
    showToast('Введите слово или фразу.', 'error');
    if (refs.newCommentText) refs.newCommentText.focus();
    return;
  }
  if (!comment) {
    showToast('Введите перевод или комментарий.', 'error');
    if (refs.newCommentComment) refs.newCommentComment.focus();
    return;
  }
  await runTask('add', async () => {
    const response = await send({ type: 'cfc:add-comment', text, comment, url: '', title: '' });
    if (!response.ok) throw new Error(response.error || 'Не удалось добавить слово.');
    state.comments = response.comments || [];
    if (refs.newCommentText) refs.newCommentText.value = '';
    if (refs.newCommentComment) refs.newCommentComment.value = '';
    renderComments();
    showToast('Слово добавлено.', 'success');
  });
}

/**
 * @param {{id: string, text: string}} item
 */
async function removeComment(item) {
  if (!window.confirm(`Удалить комментарий к тексту «${item.text.slice(0, 80)}»?`)) return;
  await runTask('delete', async () => {
    const response = await send({ type: 'cfc:delete-comment', id: item.id });
    if (!response.ok) throw new Error(response.error || 'Не удалось удалить комментарий.');
    state.comments = response.comments || [];
    renderComments();
    showToast('Комментарий удалён.', 'success');
  });
}

/**
 * @param {{silent?: boolean}} [options]
 */
async function loadState(options = {}) {
  const response = await send({ type: 'cfc:get-state' });
  if (!response.ok) {
    if (!options.silent) showToast(response.error || 'Не удалось получить состояние.', 'error');
    return;
  }
  state.settings = response.settings || {
    spreadsheet: null,
    oauth: { webClientId: '', signedOut: false },
  };
  state.comments = Array.isArray(response.comments) ? response.comments : [];
  state.sync = response.sync || { at: null, error: null };
  state.authorized = Boolean(response.authorized);
  state.email = response.email || '';
  state.clientConfigured = Boolean(response.clientConfigured);
  state.auth = response.auth || {
    extensionId: chrome.runtime.id,
    redirectUri: '',
    manifestClientId: '',
    manifestClientConfigured: false,
    webClientId: '',
    clientConfigured: false,
  };

  renderAuth();
  renderSheet();
  renderComments();
}

function togglePicker(force) {
  const open = typeof force === 'boolean' ? force : refs.picker.hidden;
  refs.picker.hidden = !open;
  if (open) {
    refs.pickerSearch.focus();
    void loadPickerList();
  }
}

/**
 * @param {string} [query]
 */
async function loadPickerList(query = '') {
  refs.pickerList.textContent = '';
  const placeholder = document.createElement('p');
  placeholder.className = 'empty';
  placeholder.textContent = 'Загружаем список таблиц…';
  refs.pickerList.appendChild(placeholder);

  const response = await send({ type: 'cfc:list-spreadsheets', query });
  refs.pickerList.textContent = '';

  if (!response.ok) {
    const error = document.createElement('p');
    error.className = 'empty';
    error.textContent = response.error || 'Не удалось получить список таблиц.';
    error.style.color = '#b42318';
    refs.pickerList.appendChild(error);
    return;
  }

  const items = Array.isArray(response.items) ? response.items : [];
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = query
      ? 'Таблицы с таким названием не найдены.'
      : 'На Диске не найдено таблиц. Создайте новую или вставьте ссылку ниже.';
    refs.pickerList.appendChild(empty);
    return;
  }

  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'picker__item';

    const left = document.createElement('span');
    const title = document.createElement('span');
    title.className = 'picker__item-title';
    title.textContent = item.name || 'Без названия';
    left.appendChild(title);

    const meta = document.createElement('span');
    meta.className = 'picker__item-meta';
    meta.textContent = item.modifiedTime
      ? `Изменена ${formatDateTime(item.modifiedTime)}`
      : '';
    left.appendChild(meta);
    button.appendChild(left);

    button.addEventListener('click', () => void attachSpreadsheet(item.id));
    refs.pickerList.appendChild(button);
  }
}


/**
 * @param {string} input ссылка или идентификатор таблицы
 */
async function attachSpreadsheet(input) {
  await runTask('attach', async () => {
    const response = await send({ type: 'cfc:select-spreadsheet', input });
    if (!response.ok) throw new Error(response.error || 'Не удалось подключить таблицу.');
    state.settings = { spreadsheet: response.spreadsheet };
    state.comments = response.comments || [];
    togglePicker(false);
    renderSheet();
    renderComments();
    showToast('Таблица подключена, комментарии загружены.', 'success');
  });
}

async function createSpreadsheet() {
  const title = window.prompt('Название новой Google Таблицы', 'Flex Comments');
  if (title === null) return;
  await runTask('create', async () => {
    const response = await send({ type: 'cfc:create-spreadsheet', title: title.trim() });
    if (!response.ok) throw new Error(response.error || 'Не удалось создать таблицу.');
    state.settings = { spreadsheet: response.spreadsheet };
    state.comments = response.comments || [];
    togglePicker(false);
    renderSheet();
    renderComments();
    showToast('Таблица создана на Google Диске.', 'success');
  });
}

async function clearSpreadsheet() {
  if (!window.confirm('Отменить выбор таблицы? Подсветка комментариев на страницах исчезнет.')) {
    return;
  }
  await runTask('clear', async () => {
    const response = await send({ type: 'cfc:clear-spreadsheet' });
    if (!response.ok) throw new Error(response.error || 'Не удалось отменить выбор таблицы.');
    state.settings = { spreadsheet: null };
    state.comments = [];
    state.sync = { at: null, error: null };
    renderSheet();
    renderComments();
    showToast('Таблица отключена. Можно выбрать другую.', 'success');
  });
}

async function syncNow() {
  await runTask('sync', async () => {
    const response = await send({ type: 'cfc:sync' });
    if (!response.ok) throw new Error(response.error || 'Не удалось синхронизировать.');
    state.comments = response.comments || [];
    const fresh = await send({ type: 'cfc:get-state' });
    if (fresh.ok) state.sync = fresh.sync || state.sync;
    renderComments();
    renderSheet();
    showToast(`Загружено комментариев: ${state.comments.length}.`, 'success');
  });
}

async function login() {
  await runTask('login', async () => {
    const response = await send({ type: 'cfc:auth-login' });
    if (!response.ok) throw new Error(response.error || 'Не удалось подключить Google.');
    showToast('Google подключён.', 'success');
    await loadState({ silent: true });
  });
}

async function logout() {
  await runTask('logout', async () => {
    const response = await send({ type: 'cfc:auth-logout' });
    if (!response.ok) throw new Error(response.error || 'Не удалось выйти из аккаунта.');
    state.authorized = false;
    state.email = '';
    renderAuth();
    showToast('Токены Google сброшены. Можно подключить аккаунт заново.', 'success');
  });
}

const API_LINKS = {
  sheets: 'https://console.cloud.google.com/apis/library/sheets.googleapis.com',
  drive: 'https://console.cloud.google.com/apis/library/drive.googleapis.com',
};

/**
 * @param {string} name
 * @param {'ok'|'disabled'|'error'} [status]
 * @param {string} [error]
 * @param {string} url
 * @returns {string}
 */
function describeApi(name, status, error, url) {
  if (status === 'ok') return `✔ ${name}: включён и отвечает.`;
  if (status === 'disabled') return `✖ ${name}: не включён. Включите здесь — ${url}`;
  const first = String(error || '').split('\n')[0];
  return `? ${name}: не удалось проверить${first ? ` — ${first}` : ''}`;
}

async function checkAuth() {
  showDiagResult('');
  await runTask('check-auth', async () => {
    const response = await send({ type: 'cfc:auth-check' });
    if (!response.ok) {
      showDiagResult(response.error || 'Не удалось получить доступ к Google.');
      showToast('Проверка не удалась — подробности в диагностике.', 'error');
      return;
    }

    const apis = response.apis || {};
    const allOk = apis.sheets === 'ok' && apis.drive === 'ok';
    showDiagResult(
      [
        'Токен Google получен — OAuth-клиент настроен верно.',
        describeApi('Google Sheets API', apis.sheets, apis.sheetsError, API_LINKS.sheets),
        describeApi('Google Drive API', apis.drive, apis.driveError, API_LINKS.drive),
        allOk
          ? 'Всё готово: можно выбирать таблицу и писать комментарии.'
          : 'Включите отмеченные API в Google Cloud Console (тот же проект, где создан OAuth-клиент), подождите 1–2 минуты и нажмите «Проверить доступ» ещё раз.',
      ].join('\n'),
      allOk ? 'ok' : undefined,
    );
    showToast(
      allOk ? 'Доступ к Google и нужные API работают.' : 'Токен получен, но нужные API выключены.',
      allOk ? 'success' : 'error',
    );
    await loadState({ silent: true });
  });
}

async function saveOauthSettings() {
  const webClientId = refs.webClientId ? refs.webClientId.value.trim() : '';
  await runTask('save-oauth', async () => {
    const response = await send({ type: 'cfc:set-oauth-settings', webClientId });
    if (!response.ok) throw new Error(response.error || 'Не удалось сохранить настройки входа.');
    if (response.settings) state.settings = response.settings;
    renderDiagnostics();
    showToast('Client ID сохранён.', 'success');
  });
}

const actions = {
  login: () => login(),
  logout: () => logout(),
  'check-auth': () => checkAuth(),
  'save-oauth': () => saveOauthSettings(),
  'copy-extension-id': () =>
    copyText(refs.diagExtensionId?.textContent?.trim() || '', 'ID расширения'),
  'copy-client-id': () => copyText(refs.diagClientId?.textContent?.trim() || '', 'client_id'),
  'copy-web-client-id': () =>
    copyText(refs.diagWebClientId?.textContent?.trim() || '', 'client_id Web-клиента'),
  'copy-redirect': () => copyText(refs.diagRedirect?.textContent?.trim() || '', 'redirect URI'),
  sync: () => syncNow(),
  'add-comment': () => addManualComment(),
  'create-sheet': () => createSpreadsheet(),
  'clear-sheet': () => clearSpreadsheet(),
  'toggle-picker': () => togglePicker(),
  'attach-manual': () => {
    const value = refs.pickerManual.value.trim();
    if (!value) {
      showToast('Вставьте ссылку на Google Таблицу.', 'error');
      return;
    }
    void attachSpreadsheet(value);
  },
  search: () => void loadPickerList(refs.pickerSearch.value.trim()),
  list: () => {
    refs.pickerSearch.value = '';
    void loadPickerList('');
  },
};

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
  if (!target) return;
  const handler = actions[target.dataset.action];
  if (!handler) return;
  event.preventDefault();
  handler();
});

refs.pickerSearch.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void loadPickerList(refs.pickerSearch.value.trim());
  }
});

refs.commentsFilter.addEventListener('input', () => {
  state.filter = refs.commentsFilter.value;
  renderComments();
});

let storageRefreshTimer = null;
if (chrome?.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (!changes || (!changes.cfc_comments && !changes.cfc_settings)) return;
    if (storageRefreshTimer) return;
    storageRefreshTimer = setTimeout(() => {
      storageRefreshTimer = null;
      void loadState({ silent: true });
    }, 400);
  });
}

void loadState();

