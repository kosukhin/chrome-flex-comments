/**
 * Smoke-тест в настоящем Chrome: загружает расширение, подкладывает
 * комментарии в chrome.storage, открывает тестовую страницу и проверяет
 * подсветку, подсказку, диалог и попап.
 *
 * Требуется установленный Google Chrome и puppeteer-core.
 * Запуск: npm run smoke
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const extensionArg = process.argv.find((value) => value.startsWith('--extension='));
const EXTENSION_PATH = extensionArg
  ? path.resolve(extensionArg.slice('--extension='.length))
  : path.resolve(import.meta.dirname, '..');
const CHROME_BIN =
  process.env.CHROME_BIN ||
  ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find((bin) =>
    fs.existsSync(bin),
  );

const log = (message) => console.log(`→ ${message}`);

/**
 * @returns {Promise<number>}
 */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * @param {number} port
 * @param {number} [timeoutMs]
 */
async function waitForDevtools(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {
      /* Chrome ещё стартует */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Chrome DevTools не ответил за отведённое время');
}

const TEST_HTML = `<!doctype html>
<html lang="ru">
  <head><meta charset="utf-8" /><title>Тестовая страница</title></head>
  <body>
    <h1>Проверка подсветки</h1>
    <p id="first">Москва — столица России.</p>
    <p id="second">Ещё раз Москва и всё.</p>
  </body>
</html>`;

/**
 * @returns {Promise<{url: string, close: () => Promise<void>}>}
 */
function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      if (request.url === '/favicon.ico') {
        response.writeHead(204).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(TEST_HTML);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

const COMMENTS = [
  {
    id: 'smoke-1',
    text: 'Москва',
    comment: 'Столица России',
    url: 'https://example.com/page',
    title: 'Пример страницы',
    createdAt: '2026-01-01T10:00:00.000Z',
    row: 2,
  },
];

const SETTINGS = {
  spreadsheet: {
    id: 'fake-spreadsheet-id',
    title: 'Тестовая таблица',
    url: 'https://docs.google.com/spreadsheets/d/fake-spreadsheet-id/edit',
  },
};

if (!CHROME_BIN) {
  console.error('Не найден Google Chrome. Укажите путь через переменную CHROME_BIN.');
  process.exit(1);
}

const profileDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cfc-smoke-'));
const debugPort = await freePort();
const testServer = await startServer();

const chrome = spawn(
  CHROME_BIN,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--enable-unsafe-extension-debugging',
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${debugPort}`,
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

let chromeStderr = '';
chrome.stderr.on('data', (chunk) => {
  chromeStderr += chunk.toString();
});

let browser = null;

async function cleanup() {
  try {
    if (browser) {
      browser.disconnect();
      browser = null;
    }
  } catch {
    /* ignore */
  }
  chrome.kill('SIGTERM');
  await testServer.close();
  await fsp.rm(profileDir, { recursive: true, force: true }).catch(() => {});
}

try {
  log('ждём запуска Chrome');
  await waitForDevtools(debugPort);
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${debugPort}` });

  log('загружаем распакованное расширение');
  log(`путь: ${EXTENSION_PATH}`);
  const browserSession = await browser.target().createCDPSession();
  const loaded = await browserSession.send('Extensions.loadUnpacked', { path: EXTENSION_PATH });
  const extensionId = loaded.id;
  assert.match(extensionId, /^[a-p]{32}$/, 'Chrome должен вернуть идентификатор расширения');
  log(`расширение загружено: ${extensionId}`);

  const workerTarget = await browser.waitForTarget(
    (target) => target.type() === 'service_worker' && target.url().includes('/src/background.js'),
    { timeout: 15000 },
  );
  const worker = await workerTarget.worker();

  /**
   * @param {string} expression
   * @returns {Promise<any>}
   */
  async function workerEval(expression) {
    return worker.evaluate(expression);
  }

  log('проверяем, что service worker отвечает на сообщения (через страницу настроек)');
  const optionsPage = await browser.newPage();
  await optionsPage.goto(`chrome-extension://${extensionId}/src/options/options.html`, {
    waitUntil: 'domcontentloaded',
  });
  const state = await optionsPage.evaluate(
    () =>
      new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'cfc:get-state' }, (response) => resolve(response));
      }),
  );
  assert.equal(state.ok, true, 'service worker должен отвечать на cfc:get-state');
  assert.equal(state.settings.spreadsheet, null);
  assert.equal(typeof state.clientConfigured, 'boolean');

  log('проверяем блок диагностики на странице настроек');
  const diagnostics = await optionsPage.evaluate(() => ({
    extensionId: document.getElementById('diag-extension-id').textContent,
    redirectUri: document.getElementById('diag-redirect').textContent,
    redirectWarn: document.getElementById('redirect-uri-warning').textContent,
    hasAuthHint: document.getElementById('client-warning').hidden === false,
    links: [...document.querySelectorAll('#diag-links a')].map((link) => link.getAttribute('href')),
  }));
  assert.equal(diagnostics.extensionId, extensionId);
  assert.equal(diagnostics.redirectUri, `https://${extensionId}.chromiumapp.org/`);
  assert.equal(diagnostics.redirectWarn, `https://${extensionId}.chromiumapp.org/`);
  assert.equal(diagnostics.hasAuthHint, true, 'без client_id должен быть баннер настройки OAuth');
  assert.ok(
    diagnostics.links.includes('https://console.cloud.google.com/apis/library/sheets.googleapis.com'),
    'в диагностике должна быть ссылка на включение Sheets API',
  );
  assert.ok(
    diagnostics.links.includes('https://console.cloud.google.com/apis/library/drive.googleapis.com'),
    'в диагностике должна быть ссылка на включение Drive API',
  );

  log('подкладываем комментарии и настройки в chrome.storage');
  await workerEval(`chrome.storage.local.set({
    cfc_comments: ${JSON.stringify(COMMENTS)},
    cfc_settings: ${JSON.stringify(SETTINGS)}
  })`);

  const pageErrors = [];
  const page = await browser.newPage();
  page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(`console.error: ${message.text()}`);
  });

  log('открываем тестовую страницу');
  await page.goto(testServer.url, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelectorAll('[data-cfc-mark]').length === 2, {
    timeout: 10000,
  });

  const marks = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-cfc-mark]')).map((mark) => {
      const style = getComputedStyle(mark);
      return {
        text: mark.textContent,
        ids: mark.getAttribute('data-cfc-ids'),
        decorationStyle: style.textDecorationStyle,
        decorationLine: style.textDecorationLine,
      };
    }),
  );
  assert.equal(marks.length, 2);
  assert.deepEqual(
    marks.map((mark) => mark.text),
    ['Москва', 'Москва'],
  );
  assert.equal(marks[0].ids, 'smoke-1');
  assert.equal(marks[0].decorationLine, 'underline');
  assert.equal(marks[0].decorationStyle, 'dashed');
  log('подсветка: 2 вхождения, штриховое подчёркивание');

  log('проверяем подсказку при наведении');
  await page.evaluate(() => {
    document
      .querySelector('[data-cfc-mark]')
      .dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  });
  await page.waitForFunction(
    () => {
      const host = document.getElementById('cfc-comments-root');
      const tip = host && host.shadowRoot && host.shadowRoot.querySelector('.tip');
      return Boolean(tip && !tip.hidden);
    },
    { timeout: 5000 },
  );
  const tipText = await page.evaluate(() => {
    const host = document.getElementById('cfc-comments-root');
    return host.shadowRoot.querySelector('.tip').textContent;
  });
  assert.match(tipText, /Столица России/);
  assert.match(tipText, /Пример страницы/);
  log('подсказка показывает комментарий и источник');

  log('открываем диалог через service worker');
  const opened = await workerEval(`(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return { error: 'tab-not-found' };
    const response = await chrome.tabs.sendMessage(tab.id, {
      type: 'cfc:open-dialog',
      payload: { text: 'Москва', hasSheet: true, sheetTitle: 'Тестовая таблица' }
    }, { frameId: 0 });
    return { response, tabId: tab.id };
  })()`);
  assert.equal(opened.response?.shown, true, `диалог не открылся: ${JSON.stringify(opened)}`);

  const dialog = await page.evaluate(() => {
    const root = document.getElementById('cfc-comments-root').shadowRoot;
    return {
      overlayHidden: root.querySelector('.overlay').hidden,
      quote: root.querySelector('[data-ref="quote"]').textContent,
      note: root.querySelector('[data-ref="note"]').textContent,
    };
  });
  assert.equal(dialog.overlayHidden, false);
  assert.equal(dialog.quote, 'Москва');
  assert.match(dialog.note, /Тестовая таблица/);
  log('диалог показывает выделенный текст и таблицу');

  log('проверяем обработку ошибки авторизации при сохранении');
  await page.evaluate(() => {
    const root = document.getElementById('cfc-comments-root').shadowRoot;
    root.querySelector('[data-ref="input"]').value = 'Проверка сохранения';
    root.querySelector('[data-action="save"]').click();
  });
  await page.waitForFunction(
    () => {
      const root = document.getElementById('cfc-comments-root').shadowRoot;
      const error = root.querySelector('[data-ref="error"]');
      return Boolean(error && !error.hidden && error.textContent.trim());
    },
    { timeout: 20000 },
  );
  const dialogError = await page.evaluate(() => {
    const root = document.getElementById('cfc-comments-root').shadowRoot;
    return {
      error: root.querySelector('[data-ref="error"]').textContent,
      overlayHidden: root.querySelector('.overlay').hidden,
    };
  });
  assert.match(dialogError.error, /OAuth|Google/i);
  assert.equal(dialogError.overlayHidden, false, 'диалог остаётся открытым при ошибке');
  log(`ошибка показана в диалоге: ${dialogError.error.slice(0, 90)}`);

  log('проверяем попап');
  const popup = await browser.newPage();
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, {
    waitUntil: 'domcontentloaded',
  });
  await popup.waitForFunction(
    () => document.getElementById('sheet-name').textContent === 'Тестовая таблица',
    { timeout: 10000 },
  );
  const popupState = await popup.evaluate(() => ({
    sheet: document.getElementById('sheet-name').textContent,
    count: document.getElementById('comments-count').textContent,
  }));
  assert.equal(popupState.sheet, 'Тестовая таблица');
  assert.equal(popupState.count, '1');
  log('попап показывает подключённую таблицу и число комментариев');

  assert.deepEqual(pageErrors, [], `в консоли страницы есть ошибки: ${pageErrors.join(' | ')}`);
  log('ошибок в консоли страницы нет');

  console.log('\nSmoke-тест пройден ✔');
} catch (error) {
  console.error('\nSmoke-тест не пройден ✖');
  console.error(error);
  if (chromeStderr) console.error('\nChrome stderr:\n', chromeStderr.slice(-3000));
  process.exitCode = 1;
} finally {
  await cleanup();
}

