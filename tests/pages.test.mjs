/**
 * Тесты страниц extension UI (options.html + popup.html) на jsdom:
 * проверяем отрисовку состояния и отправку сообщений в service worker.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const rootDir = path.resolve(import.meta.dirname, '..');
const read = (relative) => fs.readFileSync(path.join(rootDir, relative), 'utf8');
const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

const SPREADSHEET = {
  id: 's1',
  title: 'Мои комментарии',
  url: 'https://docs.google.com/spreadsheets/d/s1/edit',
};

const STATE = {
  settings: { spreadsheet: SPREADSHEET },
  comments: [
    {
      id: 'c1',
      text: 'Москва',
      comment: 'Столица России',
      url: 'https://example.com/page',
      title: 'Пример',
      createdAt: '2026-01-01T10:00:00.000Z',
      row: 2,
    },
  ],
  sync: { at: Date.parse('2026-01-02T12:00:00.000Z'), error: null },
  authorized: true,
  email: 'user@example.com',
  clientConfigured: true,
  auth: {
    extensionId: 'test-extension-id',
    redirectUri: 'https://test-extension-id.chromiumapp.org/',
    manifestClientId: 'chrome-client.apps.googleusercontent.com',
    manifestClientConfigured: true,
    webClientId: 'web-client.apps.googleusercontent.com',
    clientConfigured: true,
  },
  oauth: { webClientId: 'web-client.apps.googleusercontent.com', signedOut: false },
};

/**
 * @param {string} htmlPath
 * @param {string} scriptPath
 * @param {object} [options]
 */
function loadPage(htmlPath, scriptPath, options = {}) {
  const html = read(htmlPath).replace(/<script[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, {
    url: `chrome-extension://test/${htmlPath}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const sent = [];
  const flags = { optionsOpened: false };
  const state = options.state || STATE;
  let authCheck = options.authCheck || { ok: true, apis: { sheets: 'ok', drive: 'ok' } };

  window.confirm = () => true;
  window.prompt = () => 'Тестовая таблица';

  window.chrome = {
    runtime: {
      lastError: undefined,
      id: 'test-extension-id',
      getURL: (relativePath) => `chrome-extension://test-extension-id/${relativePath}`,
      sendMessage: (message, callback) => {
        sent.push(message);
        setTimeout(() => {
          if (message.type === 'cfc:get-state') {
            callback({ ok: true, ...state });
            return;
          }
          if (message.type === 'cfc:list-spreadsheets') {
            callback({
              ok: true,
              items: [
                { id: 's2', name: 'Вторая таблица', modifiedTime: '2026-02-01T10:00:00.000Z' },
              ],
            });
            return;
          }
          if (message.type === 'cfc:auth-check') {
            callback(authCheck);
            return;
          }
          callback({ ok: true, comments: state.comments });
        }, 0);
      },
      openOptionsPage: () => {
        flags.optionsOpened = true;
      },
    },
    storage: { onChanged: { addListener: () => {} } },
    tabs: {
      query: async () => [{ id: 7 }],
      sendMessage: async () => ({ count: 3 }),
    },
  };

  window.eval(read(scriptPath));
  return {
    dom,
    window,
    doc: window.document,
    sent,
    flags,
    setAuthCheck(value) {
      authCheck = value;
    },
  };
}

test('страница настроек показывает таблицу, аккаунт и список комментариев', async () => {
  const { doc } = loadPage('src/options/options.html', 'src/options/options.js');
  await wait();

  assert.equal(doc.getElementById('client-warning').hidden, true);
  assert.equal(doc.getElementById('auth-text').textContent, 'Подключено');
  assert.match(doc.getElementById('auth-email').textContent, /user@example\.com/);

  assert.match(doc.getElementById('sheet-summary').textContent, /Мои комментарии/);
  assert.equal(
    doc.querySelector('#sheet-summary a').href,
    'https://docs.google.com/spreadsheets/d/s1/edit',
  );
  assert.match(doc.getElementById('sync-state').textContent, /Последняя синхронизация/);

  const rows = doc.querySelectorAll('#comments-body tr');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].children[0].textContent, 'Москва');
  assert.equal(rows[0].children[1].textContent, 'Столица России');
  assert.match(rows[0].children[2].textContent, /example\.com/);
  assert.equal(doc.getElementById('comments-count').textContent, '1');
});

test('страница настроек показывает предупреждение без OAuth-клиента', async () => {
  const { doc } = loadPage('src/options/options.html', 'src/options/options.js', {
    state: {
      ...STATE,
      authorized: false,
      email: '',
      clientConfigured: false,
      settings: { spreadsheet: null, oauth: { webClientId: '' } },
      comments: [],
    },
  });
  await wait();

  assert.equal(doc.getElementById('client-warning').hidden, false);
  assert.equal(doc.getElementById('auth-text').textContent, 'Не настроено');
  assert.equal(
    doc.getElementById('redirect-uri-warning').textContent,
    'https://test-extension-id.chromiumapp.org/',
  );
  assert.match(doc.getElementById('sheet-summary').textContent, /Таблица не выбрана/);
  assert.equal(doc.getElementById('comments-empty').hidden, false);
});

test('страница настроек отправляет команды: выбрать, создать, отменить выбор', async () => {
  const { doc, window, sent } = loadPage('src/options/options.html', 'src/options/options.js');
  await wait();

  doc
    .querySelector('[data-action="toggle-picker"]')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(60);

  assert.equal(doc.getElementById('picker').hidden, false);
  const pickerItems = doc.querySelectorAll('.picker__item');
  assert.equal(pickerItems.length, 1);
  assert.match(pickerItems[0].textContent, /Вторая таблица/);

  pickerItems[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(60);
  assert.ok(
    sent.some((message) => message.type === 'cfc:select-spreadsheet' && message.input === 's2'),
  );

  doc
    .querySelector('[data-action="create-sheet"]')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(60);
  assert.ok(
    sent.some(
      (message) =>
        message.type === 'cfc:create-spreadsheet' && message.title === 'Тестовая таблица',
    ),
  );

  doc
    .querySelector('[data-action="clear-sheet"]')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(60);
  assert.ok(sent.some((message) => message.type === 'cfc:clear-spreadsheet'));
});

test('попап показывает состояние и количество подсветок на странице', async () => {
  const { doc } = loadPage('src/popup/popup.html', 'src/popup/popup.js');
  await wait(80);

  assert.equal(doc.getElementById('sheet-name').textContent, 'Мои комментарии');
  assert.equal(doc.getElementById('comments-count').textContent, '1');
  assert.equal(doc.getElementById('marks-count').textContent, '3');
  assert.equal(doc.getElementById('error').hidden, true);
  assert.equal(doc.getElementById('sheet-link').hidden, false);
});

test('попап предлагает выбрать таблицу, если она не подключена', async () => {
  const { doc, window, sent } = loadPage('src/popup/popup.html', 'src/popup/popup.js', {
    state: { ...STATE, settings: { spreadsheet: null }, comments: [] },
  });
  await wait(80);

  assert.equal(doc.getElementById('sheet-name').textContent, 'не выбрана');
  assert.match(doc.getElementById('hint').textContent, /выберите Google Таблицу/);

  doc.getElementById('sync').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(80);
  assert.ok(sent.some((message) => message.type === 'cfc:sync'));
});


test('попап позволяет добавить слово вручную и найти/изменить/удалить его в таблице', async () => {
  const { doc, window, sent } = loadPage('src/popup/popup.html', 'src/popup/popup.js');
  await wait(80);

  doc.getElementById('add-text').value = 'Италия';
  doc.getElementById('add-comment').value = 'Страна';
  doc
    .getElementById('add-word')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(80);

  const addMessage = sent.find((message) => message.type === 'cfc:add-comment');
  assert.ok(addMessage, 'должно уйти сообщение cfc:add-comment');
  assert.equal(addMessage.text, 'Италия');
  assert.equal(addMessage.comment, 'Страна');
  assert.equal(doc.getElementById('add-text').value, '');
  assert.equal(doc.getElementById('add-comment').value, '');

  const search = doc.getElementById('word-search');
  search.value = 'столиц';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  let words = doc.querySelectorAll('.word');
  assert.equal(words.length, 1);
  assert.match(words[0].textContent, /Москва/);

  words[0]
    .querySelector('[data-action="edit"]')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(10);

  const editing = doc.querySelector('.word');
  const textInput = editing.querySelector('[data-role="edit-text"]');
  const commentInput = editing.querySelector('[data-role="edit-comment"]');
  assert.equal(textInput.value, 'Москва');
  assert.equal(commentInput.value, 'Столица России');
  assert.equal(editing.querySelector('[data-role="edit-text"]').tagName, 'INPUT');
  textInput.value = 'Москва';
  commentInput.value = 'Столица мира';
  editing
    .querySelector('[data-action="save"]')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(80);

  const updateMessage = sent.find((message) => message.type === 'cfc:update-comment');
  assert.ok(updateMessage, 'должно уйти сообщение cfc:update-comment');
  assert.equal(updateMessage.id, 'c1');
  assert.equal(updateMessage.text, 'Москва');
  assert.equal(updateMessage.comment, 'Столица мира');

  words = doc.querySelectorAll('.word');
  words[0]
    .querySelector('[data-action="delete"]')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(80);
  const deleteMessage = sent.find((message) => message.type === 'cfc:delete-comment');
  assert.ok(deleteMessage, 'должно уйти сообщение cfc:delete-comment');
  assert.equal(deleteMessage.id, 'c1');
});

test('страница настроек позволяет добавить и изменить комментарий', async () => {
  const { doc, window, sent } = loadPage('src/options/options.html', 'src/options/options.js');
  await wait();

  doc.getElementById('new-comment-text').value = 'Италия';
  doc.getElementById('new-comment-comment').value = 'Страна';
  doc
    .querySelector('[data-action="add-comment"]')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(80);

  const addMessage = sent.find((message) => message.type === 'cfc:add-comment');
  assert.ok(addMessage, 'должно уйти сообщение cfc:add-comment');
  assert.equal(addMessage.text, 'Италия');
  assert.equal(addMessage.comment, 'Страна');

  const editButton = [...doc.querySelectorAll('#comments-body tr .table__actions button')].find(
    (button) => button.textContent === 'Изменить',
  );
  assert.ok(editButton, 'в списке комментариев должна быть кнопка «Изменить»');
  editButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(10);

  const textInput = doc.querySelector('#comments-body [data-role="edit-text"]');
  const commentInput = doc.querySelector('#comments-body [data-role="edit-comment"]');
  assert.ok(textInput && commentInput);
  assert.equal(textInput.value, 'Москва');
  assert.equal(commentInput.value, 'Столица России');

  textInput.value = 'Москва';
  commentInput.value = 'Столица мира';
  doc
    .querySelector('[data-action="save-edit"]')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await wait(80);

  const updateMessage = sent.find((message) => message.type === 'cfc:update-comment');
  assert.ok(updateMessage, 'должно уйти сообщение cfc:update-comment');
  assert.equal(updateMessage.id, 'c1');
  assert.equal(updateMessage.text, 'Москва');
  assert.equal(updateMessage.comment, 'Столица мира');
});

test('страница настроек показывает диагностику Google', async () => {
  const { doc } = loadPage('src/options/options.html', 'src/options/options.js');
  await wait();

  assert.equal(doc.getElementById('diag-extension-id').textContent, 'test-extension-id');
  assert.equal(
    doc.getElementById('diag-client-id').textContent,
    'chrome-client.apps.googleusercontent.com',
  );
  assert.equal(
    doc.getElementById('diag-web-client-id').textContent,
    'web-client.apps.googleusercontent.com',
  );
  assert.equal(
    doc.getElementById('diag-redirect').textContent,
    'https://test-extension-id.chromiumapp.org/',
  );
  assert.equal(doc.getElementById('diag-redirect-2').textContent, 'https://test-extension-id.chromiumapp.org/');
});

test('страница настроек сохраняет Web client_id', async () => {
  const { doc, window, sent } = loadPage('src/options/options.html', 'src/options/options.js');
  await wait();

  doc.getElementById('web-client-id').value = 'new-client.apps.googleusercontent.com';
  doc
    .querySelector('[data-action="save-oauth"]')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

  await wait(80);

  const message = sent.find((item) => item.type === 'cfc:set-oauth-settings');
  assert.ok(message, 'должно уйти сообщение cfc:set-oauth-settings');
  assert.equal(message.webClientId, 'new-client.apps.googleusercontent.com');
});

test('«Проверить доступ» показывает инструкцию при bad client id', async () => {
  const env = loadPage('src/options/options.html', 'src/options/options.js');
  await wait();

  env.setAuthCheck({
    ok: false,
    code: 'bad-client',
    error: 'Google отклонил OAuth-клиент расширения: «bad client id: {0}». Проверьте тип клиента.',
  });

  env.doc
    .querySelector('[data-action="check-auth"]')
    .dispatchEvent(new env.window.MouseEvent('click', { bubbles: true }));
  await wait(100);

  const result = env.doc.getElementById('diag-result');
  assert.equal(result.hidden, false);
  assert.match(result.textContent, /bad client id/);
  assert.equal(env.doc.getElementById('diag').open, true);
});

test('«Проверить доступ» сообщает об успехе', async () => {
  const env = loadPage('src/options/options.html', 'src/options/options.js');
  await wait();

  env.doc
    .querySelector('[data-action="check-auth"]')
    .dispatchEvent(new env.window.MouseEvent('click', { bubbles: true }));
  await wait(100);

  const result = env.doc.getElementById('diag-result');
  assert.equal(result.hidden, false);
  assert.match(result.textContent, /Токен Google получен/);
  assert.match(result.textContent, /Google Sheets API: включён/);
  assert.match(result.textContent, /Google Drive API: включён/);
  assert.match(result.className, /diag-result--ok/);
});

test('«Проверить доступ» показывает ссылку на включение выключенного API', async () => {
  const env = loadPage('src/options/options.html', 'src/options/options.js');
  await wait();

  env.setAuthCheck({
    ok: true,
    apis: {
      sheets: 'disabled',
      drive: 'ok',
      sheetsError: 'Google Sheets API отключён в вашем проекте Google Cloud.',
    },
  });

  env.doc
    .querySelector('[data-action="check-auth"]')
    .dispatchEvent(new env.window.MouseEvent('click', { bubbles: true }));
  await wait(100);

  const result = env.doc.getElementById('diag-result');
  assert.equal(result.hidden, false);
  assert.match(result.textContent, /Google Sheets API: не включён/);
  assert.match(result.textContent, /apis\/library\/sheets\.googleapis\.com/);
  assert.match(result.textContent, /Google Drive API: включён/);
  assert.doesNotMatch(result.className, /diag-result--ok/);
});

test('в диагностике есть прямые ссылки на включение API', async () => {
  const { doc } = loadPage('src/options/options.html', 'src/options/options.js');
  await wait();

  const links = [...doc.querySelectorAll('#diag-links a')].map((link) => link.getAttribute('href'));
  assert.ok(links.includes('https://console.cloud.google.com/apis/library/sheets.googleapis.com'));
  assert.ok(links.includes('https://console.cloud.google.com/apis/library/drive.googleapis.com'));
  assert.ok(links.includes('https://console.cloud.google.com/auth/clients'));
});

