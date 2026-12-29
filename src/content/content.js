/**
 * Content-скрипт: подсветка сохранённых текстов, всплывающая подсказка с
 * комментарием и диалог добавления нового комментария.
 *
 * Все элементы интерфейса живут в Shadow DOM, чтобы стили страницы им не
 * мешали. Скрипт подключается в каждый фрейм (all_frames).
 */
(function () {
  'use strict';

  if (window.__cfcContentLoaded) return;
  window.__cfcContentLoaded = true;

  // ВАЖНО: значение совпадает со STORAGE_KEYS.comments из src/lib/constants.js
  const STORAGE_KEY = 'cfc_comments';
  const HOST_ID = 'cfc-comments-root';
  const MARK_ATTR = 'data-cfc-mark';
  const MARK_SELECTOR = `[${MARK_ATTR}]`;
  const MAX_PENDING_NODES = 400;
  const HIDE_DELAY = 220;

  const matchApi = globalThis.CfcMatch;
  const highlightApi = globalThis.CfcHighlight;
  if (!matchApi || !highlightApi) return;

  const state = {
    commentById: new Map(),
    matcher: null,
    signature: '',
    highlighter: null,
    applying: false,
    activeMark: null,
    hideTimer: null,
    pendingNodes: new Set(),
    flushTimer: null,
    viewportTimer: null,
    dialog: { open: false, text: '', hasSheet: false },
  };

  let host = null;
  let shadow = null;
  const refs = {};

  const styles = `
    *, *::before, *::after { box-sizing: border-box; }

    .layer {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 14px;
      line-height: 1.45;
      color: #1f2328;
      pointer-events: none;
    }

    .tip {
      position: fixed;
      top: 0;
      left: 0;
      z-index: 2147483647;
      max-width: 360px;
      max-height: 280px;
      overflow: auto;
      padding: 10px 12px;
      border-radius: 10px;
      background: #111827;
      color: #f9fafb;
      box-shadow: 0 12px 32px rgba(16, 24, 40, 0.35);
      pointer-events: auto;
      font-size: 13px;
    }
    .tip[hidden] { display: none; }
    .tip__item + .tip__item {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid rgba(255, 255, 255, 0.14);
    }
    .tip__quote {
      margin-bottom: 6px;
      padding: 4px 8px;
      border-left: 3px solid #e8710a;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.08);
      color: #ffd7b0;
      font-size: 12.5px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .tip__comment { white-space: pre-wrap; word-break: break-word; }
    .tip__meta { margin-top: 6px; font-size: 11.5px; color: #c7cdd8; word-break: break-word; }
    .tip__link { display: inline-block; margin-top: 6px; font-size: 11.5px; color: #9ec5ff; text-decoration: underline; }
    .tip__actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .tip__edit {
      padding: 4px 10px;
      border: 1px solid rgba(255, 255, 255, 0.28);
      border-radius: 7px;
      background: rgba(255, 255, 255, 0.12);
      color: #ffffff;
      font: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .tip__edit:hover { background: rgba(255, 255, 255, 0.22); }

    .overlay {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      background: rgba(16, 24, 40, 0.45);
      pointer-events: auto;
    }
    .overlay[hidden] { display: none; }

    .dialog {
      width: min(460px, calc(100vw - 32px));
      max-height: calc(100vh - 32px);
      overflow: auto;
      padding: 20px;
      border-radius: 16px;
      background: #ffffff;
      color: #1f2328;
      box-shadow: 0 24px 64px rgba(16, 24, 40, 0.32);
    }
    .dialog__title { margin: 0 0 12px; font-size: 17px; font-weight: 650; }
    .dialog__quote {
      max-height: 96px;
      overflow: auto;
      margin-bottom: 12px;
      padding: 8px 12px;
      border-left: 3px solid #e8710a;
      border-radius: 8px;
      background: #f6f7f9;
      color: #5f6b7a;
      font-size: 13px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .dialog__quote[hidden] { display: none; }
    .dialog__field { display: block; margin-bottom: 12px; }
    .dialog__field[hidden] { display: none; }
    .dialog__label {
      display: block;
      margin-bottom: 5px;
      font-size: 12.5px;
      font-weight: 600;
      color: #475467;
    }
    .dialog__text {
      width: 100%;
      padding: 9px 12px;
      border: 1px solid #d0d5dd;
      border-radius: 10px;
      font: inherit;
      color: inherit;
      background: #ffffff;
    }
    .dialog__text:focus {
      outline: none;
      border-color: #e8710a;
      box-shadow: 0 0 0 3px rgba(232, 113, 10, 0.18);
    }
    .dialog__input {
      width: 100%;
      min-height: 96px;
      padding: 10px 12px;
      border: 1px solid #d0d5dd;
      border-radius: 10px;
      font: inherit;
      color: inherit;
      background: #ffffff;
      resize: vertical;
    }
    .dialog__input:focus {
      outline: none;
      border-color: #e8710a;
      box-shadow: 0 0 0 3px rgba(232, 113, 10, 0.18);
    }
    .dialog__note { margin-top: 10px; font-size: 12.5px; color: #667085; }
    .dialog__note--warn { color: #b54708; }
    .dialog__error { margin-top: 10px; font-size: 13px; color: #b42318; white-space: pre-line; }
    .dialog__error[hidden] { display: none; }
    .dialog__actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      justify-content: flex-end;
      align-items: center;
      margin-top: 16px;
    }
    .dialog__spacer { flex: 1 1 auto; }

    .btn {
      padding: 8px 14px;
      border: 1px solid transparent;
      border-radius: 10px;
      background: #f2f4f7;
      color: #344054;
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .btn:hover { background: #e8ebf0; }
    .btn:disabled { opacity: 0.6; cursor: default; }
    .btn--primary { background: #e8710a; color: #ffffff; }
    .btn--primary:hover { background: #cf5f00; }
    .btn--link {
      padding: 8px 4px;
      border: 0;
      background: none;
      color: #b54708;
      text-decoration: underline;
    }
    .btn--link:hover { background: none; }
    .btn--link[hidden] { display: none; }

    .toast {
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 2147483647;
      max-width: 340px;
      padding: 10px 14px;
      border-radius: 10px;
      background: #111827;
      color: #ffffff;
      box-shadow: 0 12px 32px rgba(16, 24, 40, 0.35);
      font-size: 13px;
      pointer-events: none;
    }
    .toast[hidden] { display: none; }
    .toast--error { background: #7a271a; }
    .toast--success { background: #054f31; }
  `;

  /**
   * Создаёт элемент интерфейса.
   * @param {string} tag
   * @param {string} [className]
   * @param {string} [text]
   * @returns {HTMLElement}
   */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /**
   * Подключает стили интерфейса. Constructable stylesheet не попадает под CSP
   * страницы, поэтому используется в первую очередь.
   * @param {ShadowRoot} root
   */
  function attachStyles(root) {
    try {
      if (typeof CSSStyleSheet === 'function') {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(styles);
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
        return;
      }
    } catch {
      /* переходим к обычному <style> */
    }
    const style = document.createElement('style');
    style.textContent = styles;
    root.appendChild(style);
  }

  /**
   * Создаёт (один раз) корневой элемент интерфейса в Shadow DOM.
   * @returns {boolean}
   */
  function ensureSurface() {
    if (shadow) return true;
    const container = document.documentElement || document.body;
    if (!container) return false;

    host = document.createElement('cfc-comments-root');
    host.id = HOST_ID;
    host.style.setProperty('position', 'fixed', 'important');
    host.style.setProperty('top', '0', 'important');
    host.style.setProperty('left', '0', 'important');
    host.style.setProperty('width', '0', 'important');
    host.style.setProperty('height', '0', 'important');
    host.style.setProperty('z-index', '2147483647', 'important');
    host.style.setProperty('pointer-events', 'none', 'important');

    shadow = host.attachShadow({ mode: 'open' });
    attachStyles(shadow);

    const layer = el('div', 'layer');

    refs.tip = el('div', 'tip');
    refs.tip.hidden = true;
    layer.appendChild(refs.tip);

    refs.overlay = el('div', 'overlay');
    refs.overlay.hidden = true;

    const dialog = el('div', 'dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'Новый комментарий');
    refs.dialog = dialog;

    refs.dialogTitle = el('h2', 'dialog__title', 'Новый комментарий');
    dialog.appendChild(refs.dialogTitle);

    refs.quote = el('div', 'dialog__quote');
    refs.quote.setAttribute('data-ref', 'quote');
    dialog.appendChild(refs.quote);

    refs.textField = el('label', 'dialog__field');
    refs.textField.hidden = true;
    refs.textField.appendChild(el('span', 'dialog__label', 'Слово или фраза'));
    refs.textInput = el('input', 'dialog__text');
    refs.textInput.type = 'text';
    refs.textInput.setAttribute('data-ref', 'text-input');
    refs.textInput.placeholder = 'Слово или фраза';
    refs.textInput.autocomplete = 'off';
    refs.textField.appendChild(refs.textInput);
    dialog.appendChild(refs.textField);

    refs.input = el('textarea', 'dialog__input');
    refs.input.setAttribute('data-ref', 'input');
    refs.input.placeholder = 'Что вы думаете об этом фрагменте?';
    dialog.appendChild(refs.input);

    refs.note = el('div', 'dialog__note');
    refs.note.setAttribute('data-ref', 'note');
    dialog.appendChild(refs.note);

    refs.error = el('div', 'dialog__error');
    refs.error.setAttribute('data-ref', 'error');
    refs.error.hidden = true;
    dialog.appendChild(refs.error);

    const actions = el('div', 'dialog__actions');

    refs.optionsButton = el('button', 'btn btn--link', 'Открыть настройки');
    refs.optionsButton.type = 'button';
    refs.optionsButton.setAttribute('data-action', 'options');
    refs.optionsButton.hidden = true;
    actions.appendChild(refs.optionsButton);

    actions.appendChild(el('span', 'dialog__spacer'));

    refs.cancelButton = el('button', 'btn', 'Отмена');
    refs.cancelButton.type = 'button';
    refs.cancelButton.setAttribute('data-action', 'cancel');
    actions.appendChild(refs.cancelButton);

    refs.saveButton = el('button', 'btn btn--primary', 'Сохранить');
    refs.saveButton.type = 'button';
    refs.saveButton.setAttribute('data-action', 'save');
    actions.appendChild(refs.saveButton);

    dialog.appendChild(actions);
    refs.overlay.appendChild(dialog);
    layer.appendChild(refs.overlay);

    refs.toast = el('div', 'toast');
    refs.toast.hidden = true;
    layer.appendChild(refs.toast);

    shadow.appendChild(layer);

    refs.saveButton.addEventListener('click', () => void submitDialog());
    refs.cancelButton.addEventListener('click', () => closeDialog());
    refs.optionsButton.addEventListener('click', () => {
      void sendToBackground({ type: 'cfc:open-options' });
      closeDialog();
    });
    refs.overlay.addEventListener('click', (event) => {
      if (event.target === refs.overlay) closeDialog();
    });
    const onDialogKeydown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDialog();
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        void submitDialog();
      }
    };
    refs.input.addEventListener('keydown', onDialogKeydown);
    refs.textInput.addEventListener('keydown', onDialogKeydown);

    container.appendChild(host);
    return true;
  }

  /**
   * @param {object} message
   * @returns {Promise<any>}
   */
  function sendToBackground(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          void chrome.runtime.lastError;
          resolve(response || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  /**
   * @param {string} value ISO-дата
   * @returns {string}
   */
  function formatDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    try {
      return date.toLocaleDateString('ru-RU', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    } catch {
      return '';
    }
  }

  let toastTimer = null;

  /**
   * @param {string} text
   * @param {'success'|'error'|undefined} kind
   */
  function showToast(text, kind) {
    if (!text || !ensureSurface()) return;
    refs.toast.textContent = text;
    refs.toast.className = 'toast';
    if (kind === 'error') refs.toast.classList.add('toast--error');
    if (kind === 'success') refs.toast.classList.add('toast--success');
    refs.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (refs.toast) refs.toast.hidden = true;
      toastTimer = null;
    }, 4000);
  }

  /* ---------------------------------------------------------------- */
  /* Подсказка с комментарием                                         */
  /* ---------------------------------------------------------------- */

  function hideTooltip() {
    cancelHide();
    state.activeMark = null;
    if (refs.tip) {
      refs.tip.hidden = true;
      refs.tip.textContent = '';
    }
  }

  function cancelHide() {
    if (state.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
  }

  function scheduleHide() {
    if (!refs.tip || refs.tip.hidden) return;
    cancelHide();
    state.hideTimer = setTimeout(() => {
      state.hideTimer = null;
      hideTooltip();
    }, HIDE_DELAY);
  }

  /**
   * @param {Element} mark
   * @returns {Element|null}
   */
  function findMark(target) {
    if (!target || typeof target.closest !== 'function') return null;
    return target.closest(MARK_SELECTOR);
  }

  function onMouseOver(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (refs.tip && path.includes(refs.tip)) {
      cancelHide();
      return;
    }
    // Во время выделения мышью не строим подсказки — это ускоряет выделение.
    if (event.buttons) return;
    const mark = findMark(event.target);
    if (mark) {
      showTooltip(mark);
      return;
    }
    if (refs.tip && !refs.tip.hidden) scheduleHide();
  }

  function onMouseOut(event) {
    if (findMark(event.target)) scheduleHide();
  }

  /**
   * @param {Element} mark
   */
  function showTooltip(mark) {
    if (!ensureSurface()) return;
    const ids = state.highlighter ? state.highlighter.getIds(mark) : [];
    const items = ids.map((id) => state.commentById.get(id)).filter(Boolean);
    if (!items.length) return;
    if (state.activeMark === mark && !refs.tip.hidden) return;

    cancelHide();
    state.activeMark = mark;
    refs.tip.textContent = '';

    for (const item of items) {
      const block = document.createElement('div');
      block.className = 'tip__item';

      const quoteText = String(item.text || mark.textContent || '').trim();
      if (quoteText) {
        const quote = document.createElement('div');
        quote.className = 'tip__quote';
        quote.textContent = quoteText;
        block.appendChild(quote);
      }

      const comment = document.createElement('div');
      comment.className = 'tip__comment';
      comment.textContent = item.comment;
      block.appendChild(comment);

      const metaParts = [];
      if (item.title) metaParts.push(item.title);
      else if (item.url) metaParts.push(item.url);
      const date = formatDate(item.createdAt);
      if (date) metaParts.push(date);
      if (metaParts.length) {
        const meta = document.createElement('div');
        meta.className = 'tip__meta';
        meta.textContent = metaParts.join(' · ');
        block.appendChild(meta);
      }

      if (item.url) {
        const link = document.createElement('a');
        link.className = 'tip__link';
        link.href = item.url;
        link.target = '_blank';
        link.rel = 'noreferrer noopener';
        link.textContent = 'Открыть страницу с комментарием';
        block.appendChild(link);
      }

      const actions = document.createElement('div');
      actions.className = 'tip__actions';
      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.className = 'tip__edit';
      editButton.setAttribute('data-action', 'edit');
      editButton.setAttribute('data-id', String(item.id));
      editButton.textContent = 'Редактировать';
      editButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        hideTooltip();
        openEditDialog(item);
      });
      actions.appendChild(editButton);
      block.appendChild(actions);

      refs.tip.appendChild(block);
    }

    refs.tip.hidden = false;
    refs.tip.style.visibility = 'hidden';
    refs.tip.style.left = '0px';
    refs.tip.style.top = '0px';

    const anchor = mark.getBoundingClientRect();
    const box = refs.tip.getBoundingClientRect();
    const margin = 8;
    let left = anchor.left + anchor.width / 2 - box.width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - box.width - margin));
    let top = anchor.top - box.height - 10;
    if (top < margin) {
      top = Math.min(anchor.bottom + 10, window.innerHeight - box.height - margin);
    }
    refs.tip.style.left = `${Math.round(left)}px`;
    refs.tip.style.top = `${Math.round(Math.max(margin, top))}px`;
    refs.tip.style.visibility = 'visible';
  }

  /* ---------------------------------------------------------------- */
  /* Диалог добавления и редактирования комментария                    */
  /* ---------------------------------------------------------------- */

  /**
   * @param {{text: string, hasSheet?: boolean, sheetTitle?: string}} payload
   * @returns {boolean} удалось ли показать диалог
   */
  function openDialog(payload) {
    if (!ensureSurface()) return false;
    const text = String(payload?.text || '').trim();
    if (!text) return false;

    state.dialog = {
      open: true,
      mode: 'add',
      id: null,
      text,
      hasSheet: Boolean(payload?.hasSheet),
      saving: false,
    };

    refs.dialogTitle.textContent = 'Новый комментарий';
    refs.dialog.setAttribute('aria-label', 'Новый комментарий');
    refs.quote.textContent = text;
    refs.quote.hidden = false;
    refs.textField.hidden = true;
    refs.textInput.value = text;
    refs.textInput.disabled = false;
    refs.input.value = '';
    refs.input.placeholder = 'Что вы думаете об этом фрагменте?';
    refs.input.disabled = false;
    refs.saveButton.disabled = false;
    refs.saveButton.textContent = 'Сохранить';
    refs.cancelButton.disabled = false;
    refs.note.className = 'dialog__note';
    refs.note.textContent = payload?.hasSheet
      ? `Комментарий сохранится в Google Таблицу «${payload.sheetTitle || 'без названия'}».`
      : 'Google Таблица не выбрана — комментарий пока некуда сохранить.';
    if (!payload?.hasSheet) refs.note.classList.add('dialog__note--warn');
    refs.error.hidden = true;
    refs.error.textContent = '';
    refs.optionsButton.hidden = Boolean(payload?.hasSheet);
    refs.overlay.hidden = false;
    setTimeout(() => {
      try {
        refs.input.focus();
      } catch {
        /* фокус не критичен */
      }
    }, 0);
    return true;
  }

  /**
   * Открывает диалог редактирования сохранённого слова и его перевода.
   * @param {{id: string, text: string, comment: string}} item
   */
  function openEditDialog(item) {
    if (!ensureSurface() || !item) return;
    const text = String(item.text || '').trim();
    if (!text) return;

    state.dialog = {
      open: true,
      mode: 'edit',
      id: String(item.id),
      text,
      hasSheet: true,
      saving: false,
    };

    refs.dialogTitle.textContent = 'Редактировать комментарий';
    refs.dialog.setAttribute('aria-label', 'Редактировать комментарий');
    refs.quote.hidden = true;
    refs.quote.textContent = text;
    refs.textField.hidden = false;
    refs.textInput.value = text;
    refs.textInput.disabled = false;
    refs.input.value = String(item.comment || '');
    refs.input.placeholder = 'Перевод или комментарий';
    refs.input.disabled = false;
    refs.saveButton.disabled = false;
    refs.saveButton.textContent = 'Сохранить';
    refs.cancelButton.disabled = false;
    refs.note.className = 'dialog__note';
    refs.note.textContent = 'Изменения сохранятся в Google Таблицу.';
    refs.error.hidden = true;
    refs.error.textContent = '';
    refs.optionsButton.hidden = true;
    refs.overlay.hidden = false;
    setTimeout(() => {
      try {
        if (state.dialog.mode === 'edit') refs.textInput.focus();
        else refs.input.focus();
      } catch {
        /* фокус не критичен */
      }
    }, 0);
  }

  function closeDialog() {
    if (!state.dialog.open) return;
    state.dialog.open = false;
    if (refs.overlay) refs.overlay.hidden = true;
  }

  /**
   * @param {string} message
   */
  function showDialogError(message) {
    if (!refs.error) return;
    refs.error.textContent = message || '';
    refs.error.hidden = !message;
  }

  /**
   * @param {boolean} saving
   */
  function setSaving(saving) {
    state.dialog.saving = saving;
    if (refs.saveButton) {
      refs.saveButton.disabled = saving;
      refs.saveButton.textContent = saving ? 'Сохранение…' : 'Сохранить';
    }
    if (refs.cancelButton) refs.cancelButton.disabled = saving;
    if (refs.input) refs.input.disabled = saving;
    if (refs.textInput) refs.textInput.disabled = saving;
  }

  async function submitDialog() {
    if (!state.dialog.open || state.dialog.saving) return;
    const editing = state.dialog.mode === 'edit';

    if (editing) {
      const text = refs.textInput.value.trim();
      const comment = refs.input.value.trim();
      if (!text) {
        showDialogError('Введите слово или фразу.');
        refs.textInput.focus();
        return;
      }
      if (!comment) {
        showDialogError('Введите перевод или комментарий.');
        refs.input.focus();
        return;
      }

      showDialogError('');
      setSaving(true);
      const response = await sendToBackground({
        type: 'cfc:update-comment',
        id: state.dialog.id,
        text,
        comment,
      });
      setSaving(false);

      if (!response) {
        showDialogError('Расширение не отвечает. Обновите страницу и попробуйте снова.');
        return;
      }
      if (!response.ok) {
        showDialogError(response.error || 'Не удалось сохранить изменения.');
        if (response.code === 'no-sheet') refs.optionsButton.hidden = false;
        return;
      }

      closeDialog();
      showToast('Комментарий обновлён.', 'success');
      if (Array.isArray(response.comments)) applyComments(response.comments);
      return;
    }

    const comment = refs.input.value.trim();
    if (!comment) {
      showDialogError('Введите текст комментария.');
      refs.input.focus();
      return;
    }

    const text = state.dialog.text;
    showDialogError('');
    setSaving(true);

    const response = await sendToBackground({
      type: 'cfc:add-comment',
      text,
      comment,
      url: location.href,
      title: document.title || location.hostname || '',
    });

    setSaving(false);

    if (!response) {
      showDialogError('Расширение не отвечает. Обновите страницу и попробуйте снова.');
      return;
    }
    if (!response.ok) {
      showDialogError(response.error || 'Не удалось сохранить комментарий.');
      if (response.code === 'no-sheet') refs.optionsButton.hidden = false;
      return;
    }

    closeDialog();
    showToast('Комментарий сохранён, текст подчёркнут на странице.', 'success');
    if (Array.isArray(response.comments)) applyComments(response.comments);
  }

  /* ---------------------------------------------------------------- */
  /* Подсветка совпадений                                              */
  /* ---------------------------------------------------------------- */

  const matcherProxy = {
    get size() {
      return state.matcher ? state.matcher.size : 0;
    },
    findMatches(text) {
      return state.matcher ? state.matcher.findMatches(text) : [];
    },
  };

  /**
   * Применяет новый список комментариев и перерисовывает подсветку.
   * @param {Array<object>} list
   */
  function applyComments(list) {
    const comments = (Array.isArray(list) ? list : []).filter(
      (item) => item && item.text && item.comment,
    );
    const signature = comments
      .map((item) => `${item.id}|${item.text}|${item.comment}`)
      .join('\n');

    state.commentById = new Map(comments.map((item) => [String(item.id), item]));
    if (signature === state.signature && state.highlighter) return;

    state.signature = signature;
    state.matcher = matchApi.createMatcher(
      comments.map((item) => ({ id: String(item.id), text: item.text })),
    );
    rebuildHighlights();
  }

  function rebuildHighlights() {
    if (!state.highlighter) return;
    hideTooltip();
    state.applying = true;
    try {
      state.highlighter.unhighlightAll();
      if (matcherProxy.size) state.highlighter.refreshVisible();
    } finally {
      state.applying = false;
    }
  }

  /**
   * Обновляет подсветку под текущую видимую часть страницы.
   * Вызывается только после остановки прокрутки, чтобы не нагружать её.
   */
  function refreshViewport() {
    if (!state.highlighter || !state.matcher || !state.matcher.size) return;
    state.applying = true;
    try {
      state.highlighter.refreshVisible();
    } catch {
      /* подсветка не должна ломать страницу */
    } finally {
      state.applying = false;
    }
  }

  /**
   * Откладывает обновление подсветки до остановки прокрутки/изменения размера.
   * Сам обработчик прокрутки остаётся предельно дешёвым.
   * @param {number} [delay]
   */
  function scheduleViewportRefresh(delay = 160) {
    if (state.viewportTimer) clearTimeout(state.viewportTimer);
    state.viewportTimer = setTimeout(() => {
      state.viewportTimer = null;
      refreshViewport();
    }, delay);
  }

  function onScroll() {
    if (refs.tip && !refs.tip.hidden) hideTooltip();
    scheduleViewportRefresh();
  }

  function onResize() {
    hideTooltip();
    scheduleViewportRefresh(120);
  }

  /**
   * @param {Element|null} element
   * @returns {boolean}
   */
  function isOwnElement(element) {
    if (!host || !element) return false;
    return element === host || host.contains(element);
  }

  /**
   * Нужно ли обрабатывать добавленный узел.
   * @param {Node} node
   * @returns {boolean}
   */
  function isRelevantNode(node) {
    if (!node) return false;
    if (node.nodeType === 3) {
      const parent = node.parentElement;
      if (!parent) return false;
      if (parent.closest(MARK_SELECTOR)) return false;
      return !isOwnElement(parent);
    }
    if (node.nodeType !== 1) return false;
    if (isOwnElement(node)) return false;
    if (node.hasAttribute && node.hasAttribute(MARK_ATTR)) return false;
    if (node.closest && node.closest(MARK_SELECTOR)) return false;
    return true;
  }

  function flushPending() {
    state.flushTimer = null;
    const nodes = Array.from(state.pendingNodes);
    state.pendingNodes.clear();
    if (!state.highlighter || !state.matcher || !state.matcher.size) return;

    state.applying = true;
    try {
      for (const node of nodes) {
        if (!node || !node.isConnected) continue;
        state.highlighter.highlightRoot(node, { visibleOnly: true });
      }
    } finally {
      state.applying = false;
    }
  }

  /**
   * @param {Node} node
   */
  function queueNode(node) {
    if (!node) return;
    state.pendingNodes.add(node);
    if (state.pendingNodes.size > MAX_PENDING_NODES) {
      state.pendingNodes.clear();
      rebuildHighlights();
      return;
    }
    if (state.flushTimer) return;
    state.flushTimer = setTimeout(flushPending, 250);
  }

  function startObserver() {
    if (typeof MutationObserver !== 'function' || !document.documentElement) return;
    const observer = new MutationObserver((mutations) => {
      if (state.applying) return;
      for (const mutation of mutations) {
        if (mutation.type === 'childList') {
          for (const node of mutation.addedNodes) {
            if (isRelevantNode(node)) queueNode(node);
          }
        } else if (mutation.type === 'characterData') {
          const parent = mutation.target.parentElement;
          if (parent && !parent.closest(MARK_SELECTOR) && !isOwnElement(parent)) {
            queueNode(parent);
          }
        }
        if (state.pendingNodes.size > MAX_PENDING_NODES) break;
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  /* ---------------------------------------------------------------- */
  /* Запуск                                                           */
  /* ---------------------------------------------------------------- */

  function init() {
    try {
      state.highlighter = highlightApi.createHighlighter({
        document,
        matcher: matcherProxy,
        hostSelector: `#${HOST_ID}`,
      });

      document.addEventListener('mouseover', onMouseOver, true);
      document.addEventListener('mouseout', onMouseOut, true);
      document.addEventListener(
        'keydown',
        (event) => {
          if (event.key === 'Escape' && state.dialog.open) closeDialog();
        },
        true,
      );
      window.addEventListener('scroll', onScroll, { capture: true, passive: true });
      window.addEventListener('resize', onResize, { passive: true });
      startObserver();

      if (chrome?.storage?.onChanged) {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area !== 'local' || !changes || !changes[STORAGE_KEY]) return;
          applyComments(changes[STORAGE_KEY].newValue || []);
        });
      }

      if (chrome?.storage?.local) {
        chrome.storage.local.get(STORAGE_KEY, (data) => {
          void chrome.runtime.lastError;
          applyComments(data?.[STORAGE_KEY] || []);
        });
      }
    } catch (error) {
      console.warn('[Flex Comments] Не удалось запустить подсветку:', error);
    }
  }

  if (chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!message || typeof message.type !== 'string') return undefined;

      if (message.type === 'cfc:open-dialog') {
        const shown = window.top === window ? openDialog(message.payload) : false;
        sendResponse({ shown });
        return undefined;
      }

      if (message.type === 'cfc:show-toast') {
        showToast(message.text, message.kind);
        sendResponse({ ok: true });
        return undefined;
      }

      if (message.type === 'cfc:count-marks') {
        sendResponse({ count: state.highlighter ? state.highlighter.count() : 0 });
        return undefined;
      }

      if (message.type === 'cfc:ping') {
        sendResponse({ ok: true });
        return undefined;
      }

      return undefined;
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();





