/**
 * Тесты подсветки DOM (src/content/highlight.js) на jsdom.
 * Запуск: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import '../src/content/match.js';
import '../src/content/highlight.js';

const { createMatcher } = globalThis.CfcMatch;
const { createHighlighter } = globalThis.CfcHighlight;

/**
 * @param {string} bodyHtml
 * @param {Array<{id: string, text: string}>} comments
 * @param {object} [options]
 */
function setup(bodyHtml, comments, options = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><head><title>t</title></head><body>${bodyHtml}</body></html>`,
    { url: 'https://example.com/page' },
  );
  const doc = dom.window.document;
  const matcher = createMatcher(comments);
  const highlighter = createHighlighter({
    document: doc,
    matcher,
    hostSelector: options.hostSelector,
    checkVisibility: false,
  });
  return { dom, doc, highlighter, matcher };
}

test('оборачивает все вхождения в span с идентификаторами комментариев', () => {
  const { doc, highlighter } = setup(
    '<p>Первый абзац: Москва.</p><p>И второй — снова Москва.</p>',
    [{ id: 'c1', text: 'Москва' }],
  );

  highlighter.highlightAll();
  const marks = doc.querySelectorAll(highlighter.markSelector);

  assert.equal(marks.length, 2);
  assert.equal(marks[0].textContent, 'Москва');
  assert.equal(marks[0].getAttribute('data-cfc-ids'), 'c1');
  assert.equal(marks[1].textContent, 'Москва');

  const style = marks[0].getAttribute('style');
  assert.match(style, /underline/);
  assert.match(style, /dashed/);
  assert.match(style, /!important/);
});

test('не меняет видимый текст страницы', () => {
  const html = '<p>Дом стоит на холме, дом большой.</p>';
  const { doc, highlighter } = setup(html, [{ id: 'c1', text: 'дом' }]);
  const before = doc.body.textContent;

  highlighter.highlightAll();

  assert.equal(doc.body.textContent, before);
  assert.equal(doc.querySelectorAll(highlighter.markSelector).length, 2);
});

test('повторный запуск не создаёт вложенные подсветки', () => {
  const { doc, highlighter } = setup('<p>Дом и дом</p>', [{ id: 'c1', text: 'дом' }]);

  highlighter.highlightAll();
  const first = doc.querySelectorAll(highlighter.markSelector).length;
  highlighter.highlightAll();
  const second = doc.querySelectorAll(highlighter.markSelector).length;

  assert.equal(first, 2);
  assert.equal(second, 2);
  assert.equal(doc.querySelectorAll(`${highlighter.markSelector} ${highlighter.markSelector}`).length, 0);
});

test('unhighlightAll возвращает исходный DOM', () => {
  const { doc, highlighter } = setup(
    '<p>Дом <b>и</b> дом</p>',
    [{ id: 'c1', text: 'дом' }],
  );
  const before = doc.body.innerHTML;

  highlighter.highlightAll();
  assert.ok(doc.querySelectorAll(highlighter.markSelector).length > 0);

  const removed = highlighter.unhighlightAll();

  assert.equal(removed, 2);
  assert.equal(doc.querySelectorAll(highlighter.markSelector).length, 0);
  assert.equal(doc.body.innerHTML, before);
});

test('пересекающиеся комментарии объединяются в одну подсветку с двумя id', () => {
  const { doc, highlighter } = setup(
    '<p>На холме стоит красный дом.</p>',
    [
      { id: 'short', text: 'дом' },
      { id: 'long', text: 'красный дом' },
    ],
  );

  highlighter.highlightAll();
  const marks = doc.querySelectorAll(highlighter.markSelector);

  assert.equal(marks.length, 1);
  assert.equal(marks[0].textContent, 'красный дом');
  assert.deepEqual(highlighter.getIds(marks[0]).sort(), ['long', 'short']);
});

test('пропускает script, style и textarea', () => {
  const { doc, highlighter } = setup(
    '<script>var x = "дом";</script><style>.дом{}</style><textarea>дом</textarea><p>дом</p>',
    [{ id: 'c1', text: 'дом' }],
  );

  highlighter.highlightAll();
  const marks = doc.querySelectorAll(highlighter.markSelector);

  assert.equal(marks.length, 1);
  assert.equal(marks[0].parentElement.tagName, 'P');
});

test('пропускает собственный интерфейс расширения', () => {
  const { doc, highlighter } = setup(
    '<div id="cfc-comments-root"><p>дом</p></div><p>дом</p>',
    [{ id: 'c1', text: 'дом' }],
    { hostSelector: '#cfc-comments-root' },
  );

  highlighter.highlightAll();
  const marks = doc.querySelectorAll(highlighter.markSelector);

  assert.equal(marks.length, 1);
  assert.equal(marks[0].parentElement.tagName, 'P');
  assert.equal(doc.querySelector('#cfc-comments-root').textContent, 'дом');
});

test('подсветка внутри ссылок и заголовков сохраняет структуру', () => {
  const { doc, highlighter } = setup(
    '<h2>Заголовок про <a href="/x">Италию</a></h2>',
    [{ id: 'c1', text: 'италию' }],
  );

  highlighter.highlightAll();

  const mark = doc.querySelector(highlighter.markSelector);
  assert.ok(mark);
  assert.equal(mark.textContent, 'Италию');
  assert.equal(mark.parentElement.tagName, 'A');
});

test('highlightRoot работает с фрагментом, добавленным позже', () => {
  const { doc, highlighter } = setup('<div id="host"></div>', [{ id: 'c1', text: 'динамика' }]);

  highlighter.highlightAll();
  assert.equal(doc.querySelectorAll(highlighter.markSelector).length, 0);

  const added = doc.createElement('p');
  added.textContent = 'Здесь появилась динамика';
  doc.getElementById('host').appendChild(added);

  highlighter.highlightRoot(added);
  const marks = doc.querySelectorAll(highlighter.markSelector);
  assert.equal(marks.length, 1);
  assert.equal(marks[0].textContent, 'динамика');
});

test('добавляет стиль для наведения мыши', () => {
  const { doc, highlighter } = setup('<p>дом</p>', [{ id: 'c1', text: 'дом' }]);
  highlighter.highlightAll();

  const hasStyleElement = Boolean(doc.getElementById('cfc-mark-hover-style'));
  const hasAdopted = Array.isArray(doc.adoptedStyleSheets) && doc.adoptedStyleSheets.length > 0;
  assert.ok(hasStyleElement || hasAdopted, 'стиль :hover должен быть добавлен');
});

test('пустой список комментариев не меняет DOM', () => {
  const { doc, highlighter } = setup('<p>дом</p>', []);
  const before = doc.body.innerHTML;

  assert.equal(highlighter.highlightAll(), 0);
  assert.equal(doc.body.innerHTML, before);
});

test('refreshVisible подсвечивает только видимую область и обновляется при прокрутке', () => {
  const dom = new JSDOM(
    '<!doctype html><html><body><p id="first">Москва — столица.</p><p id="second">Москва — город.</p></body></html>',
    { url: 'https://example.com/page', pretendToBeVisual: true },
  );
  const { window } = dom;
  const doc = window.document;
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

  function rectFor(element) {
    if (element && element.nodeType === 1) {
      const paragraph =
        element.id === 'first' || element.id === 'second'
          ? element
          : element.closest?.('p');
      if (paragraph) {
        const base = (paragraph.id === 'first' ? 10 : 900) - scrollY;
        return makeRect(base);
      }
    }
    return { top: 0, bottom: 768, left: 0, right: 1024, width: 1024, height: 768, x: 0, y: 0 };
  }

  window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
    return rectFor(this);
  };
  window.Element.prototype.getClientRects = function getClientRects() {
    return [rectFor(this)];
  };

  const matcher = createMatcher([{ id: 'c1', text: 'Москва' }]);
  const highlighter = createHighlighter({
    document: doc,
    matcher,
    window,
  });

  highlighter.refreshVisible();
  assert.equal(doc.querySelectorAll('[data-cfc-mark]').length, 1);
  assert.equal(doc.querySelector('#first [data-cfc-mark]').textContent, 'Москва');
  assert.equal(doc.querySelector('#second [data-cfc-mark]'), null);

  scrollY = 880;
  highlighter.refreshVisible();
  assert.equal(doc.querySelectorAll('[data-cfc-mark]').length, 1);
  assert.equal(doc.querySelector('#first [data-cfc-mark]'), null);
  assert.equal(doc.querySelector('#first').textContent, 'Москва — столица.');
  assert.equal(doc.querySelector('#second [data-cfc-mark]').textContent, 'Москва');

  scrollY = 0;
  highlighter.refreshVisible();
  assert.equal(doc.querySelectorAll('[data-cfc-mark]').length, 1);
  assert.equal(doc.querySelector('#first [data-cfc-mark]').textContent, 'Москва');
  assert.equal(doc.querySelector('#second [data-cfc-mark]'), null);
});

test('подсвечивает видимый текст внутри контейнера нулевой высоты', () => {
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="zero"><div id="absolute">Москва</div></div></body></html>',
    { url: 'https://example.com/page', pretendToBeVisual: true },
  );
  const { window } = dom;
  const doc = window.document;

  function rectFor(element) {
    if (element && element.nodeType === 1) {
      const absolute = element.closest?.('#absolute');
      if (absolute) {
        return { top: 10, bottom: 30, left: 10, right: 210, width: 200, height: 20, x: 10, y: 10 };
      }
      if (element.id === 'zero') {
        return { top: 0, bottom: 0, left: 0, right: 800, width: 800, height: 0, x: 0, y: 0 };
      }
    }
    return { top: 0, bottom: 768, left: 0, right: 1024, width: 1024, height: 768, x: 0, y: 0 };
  }

  window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
    return rectFor(this);
  };
  window.Element.prototype.getClientRects = function getClientRects() {
    return [rectFor(this)];
  };

  const matcher = createMatcher([{ id: 'c1', text: 'Москва' }]);
  const highlighter = createHighlighter({ document: doc, matcher, window });
  highlighter.refreshVisible();

  const found = doc.querySelectorAll('[data-cfc-mark]');
  assert.equal(found.length, 1);
  assert.equal(found[0].textContent, 'Москва');
});

test('после unhighlightAll подсветка в середине текста не теряется', () => {
  const dom = new JSDOM(
    '<!doctype html><html><body><p id="text">Это Москва — столица.</p></body></html>',
    { url: 'https://example.com/page', pretendToBeVisual: true },
  );
  const { window } = dom;
  const doc = window.document;
  const rect = { top: 10, bottom: 30, left: 10, right: 210, width: 200, height: 20, x: 10, y: 10 };
  window.Element.prototype.getBoundingClientRect = () => rect;
  window.Element.prototype.getClientRects = () => [rect];

  const matcher = createMatcher([{ id: 'c1', text: 'Москва' }]);
  const highlighter = createHighlighter({ document: doc, matcher, window });

  highlighter.refreshVisible();
  assert.equal(doc.querySelectorAll('[data-cfc-mark]').length, 1);

  highlighter.unhighlightAll();
  highlighter.refreshVisible();

  const found = doc.querySelectorAll('[data-cfc-mark]');
  assert.equal(found.length, 1);
  assert.equal(found[0].textContent, 'Москва');
  assert.equal(found[0].getAttribute('data-cfc-ids'), 'c1');
  assert.equal(doc.getElementById('text').textContent, 'Это Москва — столица.');
});

test('повторное обновление не подсвечивает остаток слова как отдельное совпадение', () => {
  const dom = new JSDOM('<!doctype html><html><body><p>домик</p></body></html>', {
    url: 'https://example.com/page',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const doc = window.document;
  const rect = { top: 10, bottom: 30, left: 10, right: 110, width: 100, height: 20, x: 10, y: 10 };
  window.Element.prototype.getBoundingClientRect = () => rect;
  window.Element.prototype.getClientRects = () => [rect];

  const matcher = createMatcher([
    { id: 'c1', text: 'дом' },
    { id: 'c2', text: 'ик' },
  ]);
  const highlighter = createHighlighter({ document: doc, matcher, window });

  highlighter.refreshVisible();
  highlighter.refreshVisible();

  const found = doc.querySelectorAll('[data-cfc-mark]');
  assert.equal(found.length, 1);
  assert.equal(found[0].textContent, 'дом');
  assert.equal(doc.body.textContent, 'домик');
});
