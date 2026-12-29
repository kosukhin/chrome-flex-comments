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
    const win = options.window || doc.defaultView || null;
    const markSelector = `[${MARK_ATTR}]`;
    /** Записи о подсвеченных текстовых узлах — чтобы снимать подсветку вне экрана. */
    const records = new Set();
    /** Фрагменты, созданные самой подсветкой: их не нужно обрабатывать повторно. */
    let generatedNodes = new WeakSet();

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
     * Текущая видимая область окна. null — если размеры ещё неизвестны
     * (например, в окружении без вёрстки): тогда фильтрация не применяется.
     * @returns {{left: number, top: number, right: number, bottom: number}|null}
     */
    function viewportBounds() {
      const width = Number(win?.innerWidth) || 0;
      const height = Number(win?.innerHeight) || 0;
      if (width <= 0 || height <= 0) return null;
      return { left: 0, top: 0, right: width, bottom: height };
    }

    /**
     * @param {{left: number, top: number, right: number, bottom: number}} rect
     * @param {{left: number, top: number, right: number, bottom: number}} viewport
     * @returns {boolean}
     */
    function rectIntersects(rect, viewport) {
      return (
        rect.right > viewport.left &&
        rect.left < viewport.right &&
        rect.bottom > viewport.top &&
        rect.top < viewport.bottom
      );
    }

    /**
     * Проверяет, попадает ли текстовый узел в видимую область.
     * Сначала используем быстрый кэш по родительскому элементу, а для
     * элементов без собственного размера (display: contents, height: 0 и т. п.)
     * проверяем фактические прямоугольники строк текста через Range.
     * @param {Text} node
     * @param {{left: number, top: number, right: number, bottom: number}|null} viewport
     * @param {Map<Element, boolean>} cache
     * @returns {boolean}
     */
    function isTextNodeVisible(node, viewport, cache) {
      if (!viewport) return true;
      const parent = node.parentElement;
      if (!parent) return false;

      if (cache.has(parent)) {
        const cached = cache.get(parent);
        if (cached === true || cached === false) return cached;
        if (cached === null) return true;
      }

      let rect = null;
      try {
        rect = parent.getBoundingClientRect();
      } catch {
        cache.set(parent, null);
        return true;
      }

      if (rect && rect.width > 0 && rect.height > 0) {
        const visible = rectIntersects(rect, viewport);
        cache.set(parent, visible);
        return visible;
      }

      // Родитель нулевого размера или display: contents — проверяем сам текст.
      try {
        const range = doc.createRange();
        range.selectNodeContents(node);
        const rects = Array.from(range.getClientRects());
        return rects.some(
          (item) =>
            item.width > 0 &&
            item.height > 0 &&
            rectIntersects(item, viewport),
        );
      } catch {
        cache.set(parent, null);
        return true;
      }
    }

    /**
     * @param {Node} scope
     * @returns {Text[]}
     */
    function collectTextNodes(scope) {
      const nodes = [];
      if (!scope) return nodes;
      if (scope.nodeType === 3) {
        if (scope.nodeValue && !generatedNodes.has(scope)) nodes.push(scope);
        return nodes;
      }

      const walker = doc.createTreeWalker(scope, 4 /* NodeFilter.SHOW_TEXT */, {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return 2; /* REJECT */
          if (generatedNodes.has(node)) return 2;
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
     * Собирает текстовые узлы только в видимой области. Поддеревья, целиком
     * находящиеся за пределами экрана, пропускаются без обхода.
     * @param {Node} scope
     * @param {{left: number, top: number, right: number, bottom: number}|null} viewport
     * @param {{visible: Map<Element, boolean>, subtree: Map<Element, boolean>}} caches
     * @returns {Text[]}
     */
    function collectVisibleTextNodes(scope, viewport, caches) {
      const nodes = [];
      if (!scope) return nodes;

      const stack = [scope];
      while (stack.length) {
        const node = stack.pop();
        if (!node) continue;

        if (node.nodeType === 3) {
          if (!node.nodeValue || !node.nodeValue.trim()) continue;
          if (generatedNodes.has(node)) continue;
          const parent = node.parentElement;
          if (!parent || isSkippable(parent)) continue;
          if (viewport && !isTextNodeVisible(node, viewport, caches.visible)) continue;
          nodes.push(node);
          continue;
        }

        if (node.nodeType === 1) {
          if (isSkippable(node)) continue;
        }

        const children = node.childNodes;
        if (!children) continue;
        for (let index = children.length - 1; index >= 0; index -= 1) {
          stack.push(children[index]);
        }
      }
      return nodes;
    }

    /**
     * @param {Text} node
     * @param {Array<{start: number, end: number, ids: string[]}>} intervals
     * @returns {{original: Text, parent: Node, nodes: Node[], marks: Element[], text: string}|null}
     */
    function wrapNode(node, intervals) {
      const value = node.nodeValue || '';
      const parent = node.parentNode;
      if (!parent) return null;

      const fragment = doc.createDocumentFragment();
      const marks = [];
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
          marks.push(mark);
          fragment.appendChild(mark);
        }
        cursor = Math.max(cursor, end);
      }

      if (cursor < value.length) {
        fragment.appendChild(doc.createTextNode(value.slice(cursor)));
      }

      const nodes = Array.from(fragment.childNodes);
      for (const child of nodes) {
        if (child.nodeType === 3) generatedNodes.add(child);
      }
      parent.replaceChild(fragment, node);
      if (!marks.length) return null;
      return { original: node, parent, nodes, marks, text: value };
    }

    /**
     * Возвращает исходный текстовый узел на место подсвеченных фрагментов.
     * @param {{original: Text, nodes: Node[]}} record
     * @returns {boolean}
     */
    function restoreRecord(record) {
      const { original, nodes } = record || {};
      if (!original || !Array.isArray(nodes) || !nodes.length) return false;
      const first = nodes[0];
      const parent = first?.parentNode;
      if (!parent) return false;
      if (nodes.some((node) => node.parentNode !== parent)) return false;
      parent.insertBefore(original, first);
      for (const node of nodes) {
        if (node.nodeType === 3) generatedNodes.delete(node);
        if (node.parentNode === parent) parent.removeChild(node);
      }
      return true;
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
     * @param {Text[]} nodes
     * @param {{left: number, top: number, right: number, bottom: number}|null} viewport
     * @param {Map<Element, boolean>|null} visibleCache
     * @returns {number}
     */
    function highlightNodeList(nodes, viewport, visibleCache) {
      let touched = 0;
      for (const node of nodes) {
        if (!node.parentNode) continue;
        const parent = node.parentElement;
        if (!parent) continue;
        if (viewport && visibleCache && !isTextNodeVisible(node, viewport, visibleCache)) {
          continue;
        }
        const intervals = matcher.findMatches(node.nodeValue || '');
        if (!intervals.length) continue;
        if (
          checkVisibility &&
          !viewport &&
          typeof parent.getClientRects === 'function' &&
          parent.getClientRects().length === 0
        ) {
          continue;
        }
        const record = wrapNode(node, intervals);
        if (record) records.add(record);
        touched += 1;
      }
      return touched;
    }

    /**
     * Подсвечивает совпадения внутри узла (или документа).
     * @param {Node} scope
     * @param {{visibleOnly?: boolean}} [options]
     * @returns {number} количество изменённых текстовых узлов
     */
    function highlightRoot(scope, options = {}) {
      if (!matcher || !matcher.size) return 0;
      const visibleOnly = Boolean(options.visibleOnly);
      const viewport = visibleOnly ? viewportBounds() : null;
      const caches = { visible: new Map(), subtree: new Map() };
      const nodes = visibleOnly
        ? collectVisibleTextNodes(scope, viewport, caches)
        : collectTextNodes(scope);
      if (!nodes.length) return 0;
      ensureHoverStyle();
      return highlightNodeList(nodes, visibleOnly ? viewport : null, caches.visible);
    }

    /**
     * @returns {number}
     */
    function highlightAll() {
      return highlightRoot(doc.body || doc.documentElement);
    }

    /**
     * Обновляет подсветку под текущую видимую область: снимает подсветку
     * с ушедших за экран узлов и подсвечивает попавшие в экран.
     * @returns {number}
     */
    function refreshVisible() {
      if (!matcher || !matcher.size) return 0;
      const viewport = viewportBounds();

      for (const record of Array.from(records)) {
        const connected = record.marks.some((mark) => mark.isConnected);
        if (!connected) {
          records.delete(record);
          continue;
        }
        let visible = !viewport;
        if (viewport) {
          for (const mark of record.marks) {
            if (!mark.isConnected) continue;
            let rect = null;
            try {
              rect = mark.getBoundingClientRect();
            } catch {
              rect = null;
            }
            if (
              !rect ||
              (rect.width === 0 && rect.height === 0) ||
              rectIntersects(rect, viewport)
            ) {
              visible = true;
              break;
            }
          }
        }
        if (visible) continue;
        restoreRecord(record);
        records.delete(record);
      }

      const caches = { visible: new Map(), subtree: new Map() };
      const nodes = collectVisibleTextNodes(doc.body || doc.documentElement, viewport, caches);
      if (!nodes.length) return 0;
      ensureHoverStyle();
      return highlightNodeList(nodes, viewport, caches.visible);
    }

    /**
     * @returns {number} количество снятых подсветок
     */
    function unhighlightAll() {
      records.clear();
      // После снятия подсветки нормализация может объединить новые текстовые
      // узлы с ранее созданными фрагментами. Старый WeakSet помнил бы их как
      // «сгенерированные» и пропустил бы при следующей подсветке, поэтому
      // начинаем с чистого набора.
      generatedNodes = new WeakSet();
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
      refreshVisible,
      unhighlightAll,
      getIds,
      count,
      collectTextNodes,
      collectVisibleTextNodes,
      isSkippable,
    };
  }

  return { createHighlighter, MARK_ATTR, IDS_ATTR, MARK_STYLES };
});

