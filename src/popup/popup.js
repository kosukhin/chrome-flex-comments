/**
 * Попап: краткое состояние расширения на текущей вкладке.
 */

const refs = {
  sheetName: document.getElementById('sheet-name'),
  sheetLink: document.getElementById('sheet-link'),
  commentsCount: document.getElementById('comments-count'),
  marksCount: document.getElementById('marks-count'),
  hint: document.getElementById('hint'),
  error: document.getElementById('error'),
  sync: document.getElementById('sync'),
  options: document.getElementById('options'),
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

async function refresh() {
  const response = await send({ type: 'cfc:get-state' });
  if (!response.ok) {
    showError(response.error || 'Не удалось получить состояние расширения.');
    return;
  }

  const spreadsheet = response.settings?.spreadsheet || null;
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
