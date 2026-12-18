/**
 * Поиск вхождений сохранённых текстов внутри текстовых узлов страницы.
 *
 * Файл не использует ES-модули, потому что подключается как обычный
 * content-скрипт (см. manifest.json). Модуль также экспортируется через
 * module.exports, чтобы его можно было покрыть тестами в Node (tests/).
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CfcMatch = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX_MATCHES_PER_ENTRY = 100;

  /**
   * Символ слова: буквы (в т.ч. Unicode), цифры, подчёркивание. Совпадение
   * засчитывается только если символ ПЕРЕД ним таким не является — то есть слово
   * совпадает с начала слова: «rack» подсветит «racking», но не «tracking».
   */
  const WORD_CHAR = /[\p{L}\p{N}_]/u;

  /**
   * @param {string} value
   * @returns {string}
   */
  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Собирает регулярное выражение для фразы: пробелы внутри фразы могут быть
   * любыми (переносы строк, множественные пробелы). Возвращает «сырое» тело без
   * проверки границ; совпадение должно начинаться на границе слова — эта
   * проверка выполняется в findMatches.
   * @param {string} text
   * @returns {string} исходник регулярного выражения ('' если текста нет)
   */
  function buildPattern(text) {
    const normalized = String(text || '').replace(/\s+/g, ' ').trim();
    if (!normalized) return '';
    const body = normalized.split(' ').map(escapeRegExp).join('\\s+');
    return `(?:${body})`;
  }

  /**
   * Первое слово в нижнем регистре — быстрый фильтр перед регуляркой.
   * @param {string} text
   * @returns {string}
   */
  function buildProbe(text) {
    const first = String(text || '').replace(/\s+/g, ' ').trim().split(' ')[0] || '';
    return first.toLowerCase();
  }

  /**
   * Сливает пересекающиеся совпадения в один интервал, объединяя id.
   * @param {Array<{start: number, end: number, id: string}>} found
   * @returns {Array<{start: number, end: number, ids: string[]}>}
   */
  function mergeIntervals(found) {
    const sorted = found
      .filter((item) => item.end > item.start)
      .sort((a, b) => a.start - b.start || b.end - a.end);
    const merged = [];
    for (const item of sorted) {
      const last = merged[merged.length - 1];
      if (last && item.start < last.end) {
        last.end = Math.max(last.end, item.end);
        if (!last.ids.includes(item.id)) last.ids.push(item.id);
      } else {
        merged.push({ start: item.start, end: item.end, ids: [item.id] });
      }
    }
    return merged;
  }

  /**
   * @param {Array<{id: string, text: string}>} entries комментарии
   * @returns {{size: number, findMatches: (nodeText: string) => Array<{start: number, end: number, ids: string[]}>, texts: Array<{id: string, text: string}>}}
   */
  function createMatcher(entries) {
    const prepared = [];
    const seen = new Set();

    for (const entry of Array.isArray(entries) ? entries : []) {
      const id = String(entry?.id ?? '').trim();
      const source = String(entry?.text ?? '').replace(/\s+/g, ' ').trim();
      if (!id || !source || seen.has(id)) continue;

      const pattern = buildPattern(source);
      if (!pattern) continue;

      let regex = null;
      try {
        regex = new RegExp(pattern, 'giu');
      } catch {
        try {
          regex = new RegExp(pattern, 'gi');
        } catch {
          regex = null;
        }
      }
      if (!regex) continue;

      seen.add(id);
      prepared.push({ id, text: source, regex, probe: buildProbe(source) });
    }

    // Длинные фразы обрабатываются первыми — они дают более точную подсветку.
    prepared.sort((a, b) => b.text.length - a.text.length);

    return {
      size: prepared.length,
      texts: prepared.map((item) => ({ id: item.id, text: item.text })),

      /**
       * @param {string} nodeText
       * @returns {Array<{start: number, end: number, ids: string[]}>}
       */
      findMatches(nodeText) {
        const text = String(nodeText || '');
        if (!text || !prepared.length) return [];
        const lower = text.toLowerCase();
        const found = [];

        for (const entry of prepared) {
          if (!lower.includes(entry.probe)) continue;
          entry.regex.lastIndex = 0;
          let match;
          let guard = 0;
          while ((match = entry.regex.exec(text)) !== null) {
            if (!match[0].length) {
              entry.regex.lastIndex += 1;
              continue;
            }
            // Только совпадение с начала слова: символ перед ним не должен быть
            // буквой/цифрой/подчёркиванием («rack» в «racking», но не в «tracking»).
            if (match.index > 0 && WORD_CHAR.test(text[match.index - 1])) {
              continue;
            }
            found.push({
              start: match.index,
              end: match.index + match[0].length,
              id: entry.id,
            });
            guard += 1;
            if (guard >= MAX_MATCHES_PER_ENTRY) break;
          }
        }

        return mergeIntervals(found);
      },
    };
  }

  return { createMatcher, buildPattern, buildProbe, mergeIntervals, escapeRegExp };
});
