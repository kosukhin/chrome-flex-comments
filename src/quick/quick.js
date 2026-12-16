/**
 * Отдельное окно ввода комментария. Используется, когда на странице нельзя
 * показать встроенный диалог (PDF-вьюер, chrome://, магазин расширений и т. п.).
 */

const params = new URLSearchParams(location.search);
const selectedText = (params.get('text') || '').trim();
const pageUrl = params.get('pageUrl') || '';
const pageTitle = params.get('pageTitle') || '';

const refs = {
  pageTitle: document.getElementById('page-title'),
  quote: document.getElementById('quote'),
  input: document.getElementById('input'),
  note: document.getElementById('note'),
  error: document.getElementById('error'),
  save: document.getElementById('save'),
  cancel: document.getElementById('cancel'),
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

function showError(message) {
  refs.error.textContent = message || '';
  refs.error.hidden = !message;
}

function setNote(text, warn) {
  refs.note.textContent = text;
  refs.note.className = warn ? 'note note--warn' : 'note';
}

function setSaving(saving) {
  refs.save.disabled = saving;
  refs.save.textContent = saving ? 'Сохранение…' : 'Сохранить';
  refs.cancel.disabled = saving;
  refs.input.disabled = saving;
}

async function init() {
  refs.pageTitle.textContent = pageTitle || pageUrl;
  refs.pageTitle.title = pageUrl;
  refs.quote.textContent = selectedText;

  if (!selectedText) {
    showError('Текст не передан — выделите фрагмент и вызовите пункт меню заново.');
    refs.save.disabled = true;
    return;
  }

  const state = await send({ type: 'cfc:get-state' });
  if (!state.ok) {
    showError(state.error || 'Не удалось получить состояние расширения.');
    return;
  }
  const spreadsheet = state.settings?.spreadsheet;
  if (spreadsheet) {
    setNote(`Комментарий сохранится в Google Таблицу «${spreadsheet.title || 'без названия'}».`, false);
    refs.save.disabled = false;
  } else {
    setNote('Google Таблица не выбрана — комментарий пока некуда сохранить.', true);
    refs.save.disabled = true;
  }

  refs.input.focus();
}

async function submit() {
  const comment = refs.input.value.trim();
  if (!comment) {
    showError('Введите текст комментария.');
    refs.input.focus();
    return;
  }

  showError('');
  setSaving(true);

  const response = await send({
    type: 'cfc:add-comment',
    text: selectedText,
    comment,
    url: pageUrl,
    title: pageTitle,
  });

  if (!response.ok) {
    setSaving(false);
    showError(response.error || 'Не удалось сохранить комментарий.');
    return;
  }

  setSaving(false);
  refs.note.textContent = 'Комментарий сохранён. Окно закроется автоматически.';
  setTimeout(() => window.close(), 900);
}

refs.save.addEventListener('click', () => void submit());
refs.cancel.addEventListener('click', () => window.close());
refs.input.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.close();
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void submit();
});

void init();
