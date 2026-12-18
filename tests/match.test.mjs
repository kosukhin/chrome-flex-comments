/**
 * Тесты поиска вхождений (src/content/match.js).
 * Запуск: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import '../src/content/match.js';

const { createMatcher, buildPattern, mergeIntervals, escapeRegExp } = globalThis.CfcMatch;

/**
 * @param {string} text
 * @param {Array<{start: number, end: number}>} matches
 * @returns {string[]}
 */
function slices(text, matches) {
  return matches.map((match) => text.slice(match.start, match.end));
}

test('находит вхождения без учёта регистра для кириллицы', () => {
  const matcher = createMatcher([{ id: 'c1', text: 'Москва' }]);
  const text = 'Москва, МОСКВА и москва!';
  const matches = matcher.findMatches(text);

  assert.equal(matches.length, 3);
  assert.deepEqual(slices(text, matches), ['Москва', 'МОСКВА', 'москва']);
  assert.deepEqual(matches[0].ids, ['c1']);
});

test('фраза совпадает при любых пробелах и переносах строк', () => {
  const matcher = createMatcher([{ id: 'c1', text: 'новый комментарий' }]);
  const text = 'Это новый\n   комментарий в тексте';
  const matches = matcher.findMatches(text);

  assert.equal(matches.length, 1);
  assert.equal(text.slice(matches[0].start, matches[0].end), 'новый\n   комментарий');
});

test('подсвечивает вхождение с начала слова (кот в «котлете»)', () => {
  const matcher = createMatcher([{ id: 'c1', text: 'кот' }]);
  const text = 'кот и котлета, а ещё кот.';
  const matches = matcher.findMatches(text);

  assert.deepEqual(slices(text, matches), ['кот', 'кот', 'кот']);
});

test('экранирует спецсимволы регулярного выражения', () => {
  assert.equal(escapeRegExp('a+b'), 'a\\+b');
  const matcher = createMatcher([{ id: 'c1', text: 'цена 100$ (скидка)' }]);
  const text = 'Найдено: цена 100$ (скидка) — правда';
  const matches = matcher.findMatches(text);

  assert.equal(matches.length, 1);
  assert.equal(text.slice(matches[0].start, matches[0].end), 'цена 100$ (скидка)');
  assert.equal(matcher.findMatches('цена 1000$ скидка').length, 0);
});

test('объединяет пересекающиеся вхождения и собирает оба идентификатора', () => {
  const matcher = createMatcher([
    { id: 'short', text: 'дом' },
    { id: 'long', text: 'красный дом' },
  ]);
  const text = 'На холме стоит красный дом';
  const matches = matcher.findMatches(text);

  assert.equal(matches.length, 1);
  assert.equal(text.slice(matches[0].start, matches[0].end), 'красный дом');
  assert.deepEqual(matches[0].ids, ['long', 'short']);
});

test('возвращает несколько непересекающихся интервалов в порядке позиции', () => {
  const matcher = createMatcher([{ id: 'c1', text: 'Италия' }]);
  const text = 'Италия и снова Италия';
  const matches = matcher.findMatches(text);

  assert.equal(matches.length, 2);
  assert.ok(matches[0].start < matches[1].start);
  assert.ok(matches[0].end <= matches[1].start);
});

test('игнорирует пустые и дублирующиеся записи', () => {
  const matcher = createMatcher([
    { id: '', text: 'текст' },
    { id: 'c1', text: '   ' },
    { id: 'c2', text: 'дубль' },
    { id: 'c2', text: 'дубль' },
  ]);

  assert.equal(matcher.size, 1);
  assert.deepEqual(matcher.findMatches('дубль'), [{ start: 0, end: 5, ids: ['c2'] }]);
});

test('пустой список комментариев ничего не находит', () => {
  const matcher = createMatcher([]);
  assert.equal(matcher.size, 0);
  assert.deepEqual(matcher.findMatches('любой текст'), []);
});

test('mergeIntervals склеивает касающиеся и вложенные интервалы', () => {
  assert.deepEqual(
    mergeIntervals([
      { start: 0, end: 5, id: 'a' },
      { start: 3, end: 8, id: 'b' },
      { start: 20, end: 25, id: 'a' },
    ]),
    [
      { start: 0, end: 8, ids: ['a', 'b'] },
      { start: 20, end: 25, ids: ['a'] },
    ],
  );
});

test('совпадение начинается на границе слова', () => {
  assert.equal(buildPattern('слово'), '(?:слово)');

  const matcher = createMatcher([{ id: 'c1', text: 'слово' }]);
  assert.equal(matcher.findMatches('слово').length, 1);
  assert.equal(matcher.findMatches('словосочетание').length, 1);
  assert.equal(matcher.findMatches('полуслово').length, 0);
  assert.equal(matcher.findMatches('полу-слово').length, 1);
});


test('находит часть слова: convict внутри convicts и convicted', () => {
  const matcher = createMatcher([{ id: 'c1', text: 'convict' }]);
  const text = 'He convicts the innocent and convicts the convicted.';
  const matches = matcher.findMatches(text);

  assert.deepEqual(slices(text, matches), ['convict', 'convict', 'convict']);
  assert.equal(text.slice(matches[0].start, matches[0].end), 'convict');
});

test('подсвечивает только с начала слова: rack в racking, но не в tracking', () => {
  const matcher = createMatcher([{ id: 'c1', text: 'rack' }]);

  assert.deepEqual(slices('racking', matcher.findMatches('racking')), ['rack']);
  assert.equal(matcher.findMatches('tracking').length, 0);
  assert.equal(matcher.findMatches('rack').length, 1);

  const text = 'racking and tracking';
  assert.deepEqual(slices(text, matcher.findMatches(text)), ['rack']);
});
