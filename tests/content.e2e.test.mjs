/**
 * Интеграционный тест content-скрипта: загрузка комментариев из хранилища,
 * диалог добавления, всплывающая подсказка и реакция на изменения хранилища.
 *
 * chrome.* API замокан, DOM — jsdom.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const rootDir = path.resolve(import.meta.dirname, '..');

/**
 * @param {string} relative
 * @returns {string}
 */
function read(relative) {
  return fs.readFileSync(path.join(rootDir, relative), 'utf8');
}

const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{comments?: Array<object>, html?: string}} [options]
 */
function createEnv(options = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><head><title>Тестовая страница</title></head><body>${
      options.html || '<p id="text">Москва — столица России.</p>'
    }</body></html>`,
    { url: 'https://example.com/page', runScripts: 'outside-only', pretendToBeVisual: true },
  );
  const { window } = dom;

  // jsdom не считает размеры — подменяем, иначе content-скрипт считает текст невидимым.
  if (typeof options.rect === 'function') {
    window.Element.prototype.getClientRects = function getClientRects() {
      return [options.rect(this)];
    };
    window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
      return options.rect(this);
    };
  } else {
    window.Element.prototype.getClientRects = function getClientRects() {
      return [{ width: 120, height: 16, top: 12, left: 12, right: 132, bottom: 28, x: 12, y: 12 }];
    };
    window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
      return { width: 120, height: 16, top: 12, left: 12, right: 132, bottom: 28, x: 12, y: 12 };
    };
  }

  const storageData = { cfc_comments: options.comments || [] };
  const runtimeListeners = [];
  const storageListeners = [];
  const sent = [];
  let addResponse = () => ({ ok: true, comments: [] });

  window.chrome = {
    runtime: {
      lastError: undefined,
      id: 'test-extension-id',
      onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
      sendMessage: (message, callback) => {
        sent.push(message);
        setTimeout(() => callback(addResponse(message)), 0);
      },
    },
    storage: {
      local: {
        get: (key, callback) => {
          setTimeout(() => callback({ [key]: storageData[key] }), 0);
        },
      },
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
    },
  };

  window.eval(read('src/content/match.js'));
  window.eval(read('src/content/highlight.js'));
  window.eval(read('src/content/content.js'));

  const doc = window.document;

  return {
    dom,
    window,
    doc,
    storageData,
    sent,
    setAddResponse(fn) {
      addResponse = fn;
    },
    /**
     * @param {object} message
     * @returns {any} ответ, который вернул content-скрипт
     */
    sendMessage(message) {
      let response;
      for (const listener of runtimeListeners) {
        listener(message, { id: 'test-extension-id' }, (value) => {
          response = value;
        });
      }
      return response;
    },
    /**
     * @param {object} changes
     */
    changeStorage(changes) {
      for (const listener of storageListeners) listener(changes, 'local');
    },
    getShadow() {
      const host = doc.getElementById('cfc-comments-root');
      return host ? host.shadowRoot : null;
    },
  };
}

const marks = (doc) => doc.querySelectorAll('[data-cfc-mark]');

test('подсвечивает комментарии, уже сохранённые в хранилище', async () => {
  const env = createEnv({
    comments: [
      { id: 'c1', text: 'Москва', comment: 'Столица', url: 'https://example.com', createdAt: '' },
    ],
  });
  await wait();

  const found = marks(env.doc);
  assert.equal(found.length, 1);
  assert.equal(found[0].textContent, 'Москва');
  assert.equal(env.sendMessage({ type: 'cfc:count-marks' }).count, 1);
});

test('диалог из контекстного меню сохраняет комментарий и подсвечивает текст', async () => {
  const env = createEnv({ comments: [] });
  await wait();
  assert.equal(marks(env.doc).length, 0);

  const response = env.sendMessage({
    type: 'cfc:open-dialog',
    payload: { text: 'Москва', hasSheet: true, sheetTitle: 'Мои комментарии' },
  });
  assert.equal(response.shown, true);

  const shadow = env.getShadow();
  assert.ok(shadow, 'интерфейс должен быть создан в Shadow DOM');

  const overlay = shadow.querySelector('.overlay');
  assert.equal(overlay.hidden, false);
  assert.equal(shadow.querySelector('[data-ref="quote"]').textContent, 'Москва');
  assert.match(shadow.querySelector('[data-ref="note"]').textContent, /Мои комментарии/);

  env.setAddResponse((message) => {
    assert.equal(message.type, 'cfc:add-comment');
    assert.equal(message.text, 'Москва');
    assert.equal(message.comment, 'Новый комментарий');
    assert.equal(message.url, 'https://example.com/page');
    return {
      ok: true,
      comments: [
        {
          id: 'c2',
          text: message.text,
          comment: message.comment,
          url: message.url,
          title: message.title,
          createdAt: '2026-01-01T10:00:00.000Z',
        },
      ],
    };
  });

  shadow.querySelector('[data-ref="input"]').value = 'Новый комментарий';
  shadow
    .querySelector('[data-action="save"]')
    .dispatchEvent(new env.window.MouseEvent('click', { bubbles: true }));

  await wait(80);

  assert.equal(overlay.hidden, true, 'диалог должен закрыться после сохранения');
  const found = marks(env.doc);
  assert.equal(found.length, 1);
  assert.equal(found[0].getAttribute('data-cfc-ids'), 'c2');
});

test('добавление новой записи не сбрасывает подсветку старых', async () => {
  const oldComment = {
    id: 'c1',
    text: 'Москва',
    comment: 'Столица',
    url: '',
    createdAt: '',
  };
  const env = createEnv({
    html: '<p id="text">Это Москва — столица. А Питер — город.</p>',
    comments: [oldComment],
  });
  await wait();
  assert.equal(marks(env.doc).length, 1);
  assert.equal(marks(env.doc)[0].getAttribute('data-cfc-ids'), 'c1');

  env.sendMessage({
    type: 'cfc:open-dialog',
    payload: { text: 'Питер', hasSheet: true, sheetTitle: 'Мои комментарии' },
  });
  const shadow = env.getShadow();
  env.setAddResponse((message) => ({
    ok: true,
    comments: [
      oldComment,
      {
        id: 'c2',
        text: message.text,
        comment: message.comment,
        url: message.url,
        title: message.title,
        createdAt: '2026-01-01T10:00:00.000Z',
      },
    ],
  }));

  shadow.querySelector('[data-ref="input"]').value = 'Город';
  shadow
    .querySelector('[data-action="save"]')
    .dispatchEvent(new env.window.MouseEvent('click', { bubbles: true }));
  await wait(80);

  const found = Array.from(marks(env.doc));
  assert.equal(found.length, 2);
  assert.deepEqual(
    found.map((mark) => [mark.textContent, mark.getAttribute('data-cfc-ids')]),
    [
      ['Москва', 'c1'],
      ['Питер', 'c2'],
    ],
  );
});

test('диалог показывает ошибку, если таблица не выбрана', async () => {
  const env = createEnv({ comments: [] });
  await wait();

  env.sendMessage({
    type: 'cfc:open-dialog',
    payload: { text: 'Москва', hasSheet: false, sheetTitle: '' },
  });

  const shadow = env.getShadow();
  assert.equal(shadow.querySelector('[data-action="options"]').hidden, false);

  env.setAddResponse(() => ({
    ok: false,
    code: 'no-sheet',
    error: 'Сначала выберите Google Таблицу',
  }));

  shadow.querySelector('[data-ref="input"]').value = 'Комментарий';
  shadow
    .querySelector('[data-action="save"]')
    .dispatchEvent(new env.window.MouseEvent('click', { bubbles: true }));

  await wait(80);

  const error = shadow.querySelector('[data-ref="error"]');
  assert.equal(error.hidden, false);
  assert.match(error.textContent, /Сначала выберите Google Таблицу/);
  assert.equal(marks(env.doc).length, 0);
});

test('подсказка появляется при наведении на подсвеченный текст', async () => {
  const env = createEnv({
    comments: [
      {
        id: 'c1',
        text: 'Москва',
        comment: 'Столица России',
        url: 'https://example.com/source',
        title: 'Источник',
        createdAt: '2026-01-01T10:00:00.000Z',
      },
    ],
  });
  await wait();

  const mark = marks(env.doc)[0];
  mark.dispatchEvent(new env.window.MouseEvent('mouseover', { bubbles: true }));
  await wait(20);

  const tip = env.getShadow().querySelector('.tip');
  assert.equal(tip.hidden, false);
  assert.equal(tip.querySelector('.tip__quote').textContent, 'Москва');
  assert.equal(tip.querySelector('.tip__comment').textContent, 'Столица России');
  assert.match(tip.textContent, /Источник/);
  assert.equal(tip.querySelector('a').href, 'https://example.com/source');
});

test('кнопка редактировать в подсказке открывает диалог и сохраняет изменения', async () => {
  const env = createEnv({
    comments: [
      {
        id: 'c1',
        text: 'Москва',
        comment: 'Столица',
        url: 'https://example.com/source',
        title: 'Источник',
        createdAt: '2026-01-01T10:00:00.000Z',
      },
    ],
  });
  await wait();

  const mark = marks(env.doc)[0];
  mark.dispatchEvent(new env.window.MouseEvent('mouseover', { bubbles: true }));
  await wait(20);

  const shadow = env.getShadow();
  const editButton = shadow.querySelector('.tip__edit');
  assert.ok(editButton, 'в подсказке должна быть кнопка редактирования');
  assert.equal(editButton.textContent, 'Редактировать');

  editButton.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await wait(10);

  const overlay = shadow.querySelector('.overlay');
  assert.equal(overlay.hidden, false);
  assert.equal(shadow.querySelector('.dialog__title').textContent, 'Редактировать комментарий');
  assert.equal(shadow.querySelector('[data-ref="quote"]').hidden, true);

  const textInput = shadow.querySelector('[data-ref="text-input"]');
  const commentInput = shadow.querySelector('[data-ref="input"]');
  assert.equal(textInput.value, 'Москва');
  assert.equal(commentInput.value, 'Столица');

  env.setAddResponse((message) => {
    assert.equal(message.type, 'cfc:update-comment');
    assert.equal(message.id, 'c1');
    assert.equal(message.text, 'столица');
    assert.equal(message.comment, 'Главный город');
    return {
      ok: true,
      comments: [
        {
          id: 'c1',
          text: message.text,
          comment: message.comment,
          url: 'https://example.com/source',
          title: 'Источник',
          createdAt: '2026-01-01T10:00:00.000Z',
        },
      ],
    };
  });

  textInput.value = 'столица';
  commentInput.value = 'Главный город';
  shadow
    .querySelector('[data-action="save"]')
    .dispatchEvent(new env.window.MouseEvent('click', { bubbles: true }));

  await wait(80);

  assert.equal(overlay.hidden, true, 'диалог должен закрыться после сохранения');
  const found = marks(env.doc);
  assert.equal(found.length, 1);
  assert.equal(found[0].textContent, 'столица');
  assert.equal(found[0].getAttribute('data-cfc-ids'), 'c1');
});

test('изменение хранилища перерисовывает подсветку', async () => {
  const env = createEnv({ comments: [] });
  await wait();
  assert.equal(marks(env.doc).length, 0);

  env.changeStorage({
    cfc_comments: {
      newValue: [{ id: 'c9', text: 'столица', comment: 'Главный город', url: '', createdAt: '' }],
    },
  });
  await wait(20);

  const found = marks(env.doc);
  assert.equal(found.length, 1);
  assert.equal(found[0].textContent, 'столица');
  assert.equal(found[0].getAttribute('data-cfc-ids'), 'c9');

  env.changeStorage({ cfc_comments: { newValue: [] } });
  await wait(20);
  assert.equal(marks(env.doc).length, 0);
  assert.match(env.doc.getElementById('text').textContent, /столица/);
});

test('подсветка ограничена видимой частью и обновляется после остановки прокрутки', async () => {
  let scrollY = 0;
  const makeRect = (top) => ({
    top,
    bottom: top + 20,
    left: 10,
    right: 210,
    width: 200,
    height: 20,
    x: 10,
    y: top,
  });

  const env = createEnv({
    html: '<p id="first">Москва — столица.</p><p id="second">Москва — город.</p>',
    comments: [{ id: 'c1', text: 'Москва', comment: 'Столица', url: '', createdAt: '' }],
    rect(element) {
      if (element && element.nodeType === 1) {
        const paragraph =
          element.id === 'first' || element.id === 'second'
            ? element
            : element.closest?.('p');
        if (paragraph) {
          return makeRect((paragraph.id === 'first' ? 10 : 900) - scrollY);
        }
      }
      return { top: 0, bottom: 768, left: 0, right: 1024, width: 1024, height: 768, x: 0, y: 0 };
    },
  });
  await wait();

  assert.equal(marks(env.doc).length, 1);
  assert.ok(env.doc.querySelector('#first [data-cfc-mark]'));
  assert.equal(env.doc.querySelector('#second [data-cfc-mark]'), null);

  scrollY = 880;
  env.window.dispatchEvent(new env.window.Event('scroll'));
  await wait(30);
  assert.equal(
    env.doc.querySelector('#second [data-cfc-mark]'),
    null,
    'во время прокрутки тяжёлая перерисовка не запускается',
  );

  await wait(220);
  assert.equal(marks(env.doc).length, 1);
  assert.equal(env.doc.querySelector('#first [data-cfc-mark]'), null);
  assert.equal(env.doc.querySelector('#first').textContent, 'Москва — столица.');
  assert.equal(env.doc.querySelector('#second [data-cfc-mark]').textContent, 'Москва');
});

test('динамически добавленный текст подсвечивается наблюдателем', async () => {
  const env = createEnv({
    comments: [{ id: 'c1', text: 'Москва', comment: 'Столица', url: '', createdAt: '' }],
  });
  await wait();
  assert.equal(marks(env.doc).length, 1);

  const paragraph = env.doc.createElement('p');
  paragraph.textContent = 'Ещё абзац: Москва и Москва-река.';
  env.doc.body.appendChild(paragraph);

  await wait(420);

  // «Москва» в первом абзаце + два вхождения в добавленном абзаце
  assert.equal(env.sendMessage({ type: 'cfc:count-marks' }).count, 3);
});

