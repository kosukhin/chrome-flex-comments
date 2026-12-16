/**
 * Подсветка вхождений: оборачивает найденный текст в <span data-cfc-mark>
 * со штриховым подчёркиванием и хранит идентификаторы комментариев в
 * атрибуте data-cfc-ids.
 *
 * Файл подключается как обычный content-скрипт, но также экспортируется через
 * module.exports для тестов (tests/highlight.test.js).
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CfcHighlight = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MARK_ATTR = 'data-cfc-mark';
  const IDS_ATTR = 'data-cfc-ids';
  const HOVER_STYLE_ID = 'cfc-mark-hover-style';
  const HTML_NS = 'http://www.w3.org/1999/xhtml';

  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'TEXTAREA',
    'INPUT',
    'SELECT',
    'OPTION',
    'IFRAME',
    'OBJECT',
    'EMBED',
    'CANVAS',
    'VIDEO',
    'AUDIO',
    'HEAD',
    'TITLE',
    'META',
    'LINK',
  ]);

  const MARK_STYLES = {
    'text-decoration-line': 'underline',
    'text-decoration-style': 'dashed',
    'text-decoration-color': 'rgb(222, 106, 0)',
    'text-decoration-thickness': '2px',
    'text-underline-offset': '3px',
    'background-color': 'rgba(247, 169, 59, 0.12)',
    'border-radius': '2px',
    cursor: 'help',
  };

  const HOVER_CSS = `[${MARK_ATTR}]:hover{background-color:rgba(247,169,59,0.35) !important;}`;

  /**
   * @param {object} options
   * @param {Document} options.document
   * @param {{size: number, findMatches: Function}} options.matcher
   * @param {string} [options.hostSelector] селектор собственного интерфейса
   * @param {boolean} [options.checkVisibility] пропускать невидимые блоки
   */
  function createHighlighter(options) {
    const doc = options.document;
    const matcher = options.matcher;
    const hostSelector = options.hostSelector || '';
    const checkVisibility = options.checkVisibility !== false;
    const markSelector = `[${MARK_ATTR}]`;

    /**
     * @param {Element} element
     * @returns {boolean}
     */
    function isSkippable(element) {
      if (!element || element.nodeType !== 1) return true;
      if (element.namespaceURI && element.namespaceURI !== HTML_NS) return true;
      if (SKIP_TAGS.has(element.tagName)) return true;
      if (element.isContentEditable) return true;
      if (element.closest(markSelector)) return true;
      if (hostSelector && element.closest(hostSelector)) return true;
      return false;
    }

    /**
     * @param {Node} scope
     * @returns {Text[]}
     */
    function collectTextNodes(scope) {
      const nodes = [];
      if (!scope) return nodes;
      if (scope.nodeType === 3) {
        if (scope.nodeValue) nodes.push(scope);
        return nodes;
      }

      const walker = doc.createTreeWalker(scope, 4 /* NodeFilter.SHOW_TEXT */, {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return 2; /* REJECT */
          const parent = node.parentElement;
          if (!parent || isSkippable(parent)) return 2;
          return 1; /* ACCEPT */
        },
      });

      let current = walker.nextNode();
      while (current) {
        nodes.push(current);
        current = walker.nextNode();
      }
      return nodes;
    }

    /**
     * @param {Text} node
     * @param {Array<{start: number, end: number, ids: string[]}>} intervals
     */
    function wrapNode(node, intervals) {
      const value = node.nodeValue || '';
      const parent = node.parentNode;
      if (!parent) return;

      const fragment = doc.createDocumentFragment();
      let cursor = 0;

      for (const interval of intervals) {
        const start = Math.max(0, Math.min(interval.start, value.length));
        const end = Math.max(start, Math.min(interval.end, value.length));
        if (start > cursor) {
          fragment.appendChild(doc.createTextNode(value.slice(cursor, start)));
        }
        if (end > start) {
          const mark = doc.createElement('span');
          mark.setAttribute(MARK_ATTR, '1');
          mark.setAttribute(IDS_ATTR, interval.ids.join(','));
          for (const [property, styleValue] of Object.entries(MARK_STYLES)) {
            mark.style.setProperty(property, styleValue, 'important');
          }
          mark.textContent = value.slice(start, end);
          fragment.appendChild(mark);
        }
        cursor = Math.max(cursor, end);
      }

      if (cursor < value.length) {
        fragment.appendChild(doc.createTextNode(value.slice(cursor)));
      }

      parent.replaceChild(fragment, node);
    }

    let hoverStyleApplied = false;

    /**
     * Стиль для состояния :hover. Constructable stylesheet не попадает под CSP
     * страницы, поэтому используется в первую очередь.
     */
    function ensureHoverStyle() {
      if (hoverStyleApplied) return;
      hoverStyleApplied = true;

      try {
        if (typeof CSSStyleSheet === 'function') {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(HOVER_CSS);
          const adopted = Array.isArray(doc.adoptedStyleSheets) ? doc.adoptedStyleSheets : [];
          doc.adoptedStyleSheets = [...adopted, sheet];
          return;
        }
      } catch {
        /* переходим к обычному <style> */
      }

      const container = doc.head || doc.documentElement;
      if (!container) return;
      const style = doc.createElement('style');
      style.id = HOVER_STYLE_ID;
      style.textContent = HOVER_CSS;
      container.appendChild(style);
    }

    /**
     * Подсвечивает совпадения внутри узла (или документа).
     * @param {Node} scope
     * @returns {number} количество изменённых текстовых узлов
     */
    function highlightRoot(scope) {
      if (!matcher || !matcher.size) return 0;
      const nodes = collectTextNodes(scope);
      if (!nodes.length) return 0;
      ensureHoverStyle();

      let touched = 0;
      for (const node of nodes) {
        if (!node.parentNode) continue;
        const parent = node.parentElement;
        if (!parent) continue;
        const intervals = matcher.findMatches(node.nodeValue || '');
        if (!intervals.length) continue;
        if (
          checkVisibility &&
          typeof parent.getClientRects === 'function' &&
          parent.getClientRects().length === 0
        ) {
          continue;
        }
        wrapNode(node, intervals);
        touched += 1;
      }
      return touched;
    }

    /**
     * @returns {number}
     */
    function highlightAll() {
      return highlightRoot(doc.body || doc.documentElement);
    }

    /**
     * @returns {number} количество снятых подсветок
     */
    function unhighlightAll() {
      const marks = Array.from(doc.querySelectorAll(markSelector));
      const parents = new Set();
      for (const mark of marks) {
        const parent = mark.parentNode;
        if (!parent) continue;
        parents.add(parent);
        parent.replaceChild(doc.createTextNode(mark.textContent || ''), mark);
      }
      for (const parent of parents) {
        if (typeof parent.normalize === 'function') parent.normalize();
      }
      return marks.length;
    }

    /**
     * @param {Element} mark
     * @returns {string[]}
     */
    function getIds(mark) {
      const raw = mark?.getAttribute?.(IDS_ATTR) || '';
      return raw
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
    }

    /**
     * @returns {number}
     */
    function count() {
      return doc.querySelectorAll(markSelector).length;
    }

    return {
      markSelector,
      highlightRoot,
      highlightAll,
      unhighlightAll,
      getIds,
      count,
      collectTextNodes,
      isSkippable,
    };
  }

  return { createHighlighter, MARK_ATTR, IDS_ATTR, MARK_STYLES };
});

