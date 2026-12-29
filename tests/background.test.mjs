/**
 * Интеграционные тесты service worker: OAuth, Google Sheets/Drive API,
 * обработчики сообщений. chrome.* и fetch замоканы.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

/* ------------------------------------------------------------------ */
/* Мок chrome.*                                                        */
/* ------------------------------------------------------------------ */

const storage = new Map();
const menus = [];
const messageListeners = [];
const installedListeners = [];
const contextMenuListeners = [];
const tabMessages = [];
const quickWindows = [];
const requests = [];
let optionsOpened = false;
let tabSendShouldFail = false;

const spreadsheetState = new Map();

/**
 * @param {string} id
 * @param {string} [title]
 */
function ensureSpreadsheet(id, title) {
  if (!spreadsheetState.has(id)) {
    spreadsheetState.set(id, {
      title: title || 'Мои комментарии',
      sheets: [{ sheetId: 1, title: 'Comments' }],
      header: [],
      rows: [],
      nextSheetId: 2,
    });
  }
  return spreadsheetState.get(id);
}

globalThis.chrome = {
  runtime: {
    lastError: undefined,
    id: 'test-extension-id',
    getManifest: () => ({
      oauth2: { client_id: 'test-client.apps.googleusercontent.com', scopes: [] },
    }),
    onInstalled: { addListener: (fn) => installedListeners.push(fn) },
    onStartup: { addListener: () => {} },
    onMessage: { addListener: (fn) => messageListeners.push(fn) },
    openOptionsPage: () => {
      optionsOpened = true;
    },
    getURL: (relativePath) => `chrome-extension://test-extension-id/${relativePath}`,
  },
  identity: {
    getAuthToken: (options, callback) => {
      setTimeout(() => callback('fake-token'), 0);
    },
    getRedirectURL: () => 'https://test-extension-id.chromiumapp.org/',
    removeCachedAuthToken: async () => {},
    clearAllCachedAuthTokens: async () => {},
    launchWebAuthFlow: async () =>
      'https://test-extension-id.chromiumapp.org/#access_token=fake-web-token&expires_in=3600',
    getProfileUserInfo: (options, callback) => callback({ email: 'user@example.com' }),
  },
  storage: {
    local: {
      get: async (key) => ({ [key]: storage.get(key) }),
      set: async (values) => {
        for (const [key, value] of Object.entries(values)) storage.set(key, value);
      },
      remove: async (keys) => {
        for (const key of Array.isArray(keys) ? keys : [keys]) storage.delete(key);
      },
    },
  },
  contextMenus: {
    removeAll: (callback) => callback(),
    create: (properties, callback) => {
      menus.push(properties);
      if (callback) callback();
    },
    onClicked: { addListener: (fn) => contextMenuListeners.push(fn) },
  },
  tabs: {
    sendMessage: async (tabId, message, options) => {
      tabMessages.push({ tabId, message, options });
      if (tabSendShouldFail) throw new Error('Could not establish connection');
      return { shown: true };
    },
  },
  windows: {
    create: (options) => {
      quickWindows.push(options);
    },
  },
};

/* ------------------------------------------------------------------ */
/* Мок Google API                                                      */
/* ------------------------------------------------------------------ */

/**
 * @param {any} body
 * @param {number} [status]
 */
function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
    async text() {
      return JSON.stringify(body);
    },
  };
}

/**
 * @param {string} url
 * @param {{method?: string, body?: string}} [init]
 */
async function fakeFetch(url, init = {}) {
  const method = (init.method || 'GET').toUpperCase();
  const requestUrl = new URL(String(url));
  const rawPath = requestUrl.pathname;
  const payload = init.body ? JSON.parse(init.body) : null;
  requests.push({ url: String(url), method, body: payload });

  if (requestUrl.hostname === 'www.googleapis.com' && rawPath === '/drive/v3/files') {
    return jsonResponse({
      files: [
        {
          id: 'sheet-1',
          name: 'Мои комментарии',
          modifiedTime: '2026-01-01T10:00:00.000Z',
          webViewLink: 'https://docs.google.com/spreadsheets/d/sheet-1/edit',
        },
      ],
    });
  }

  if (requestUrl.hostname !== 'sheets.googleapis.com') {
    return jsonResponse({ error: { message: 'unknown host' } }, 404);
  }

  if (method === 'POST' && rawPath === '/v4/spreadsheets') {
    const state = ensureSpreadsheet('created-id', payload?.properties?.title);
    state.sheets = [];
    return jsonResponse({
      spreadsheetId: 'created-id',
      properties: { title: payload?.properties?.title || 'Flex Comments' },
      spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/created-id/edit',
    });
  }

  const metaMatch = rawPath.match(/^\/v4\/spreadsheets\/([^/:]+)$/);
  if (method === 'GET' && metaMatch) {
    const id = decodeURIComponent(metaMatch[1]);
    const state = ensureSpreadsheet(id);
    return jsonResponse({
      properties: { title: state.title },
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${id}/edit`,
      sheets: state.sheets.map((sheet, index) => ({ properties: { ...sheet, index } })),
    });
  }

  const batchMatch = rawPath.match(/^\/v4\/spreadsheets\/([^/:]+):batchUpdate$/);
  if (method === 'POST' && batchMatch) {
    const state = ensureSpreadsheet(decodeURIComponent(batchMatch[1]));
    for (const request of payload?.requests || []) {
      if (request.addSheet) {
        state.sheets.push({
          sheetId: state.nextSheetId++,
          title: request.addSheet.properties.title,
        });
      }
      if (request.deleteDimension) {
        state.rows.splice(request.deleteDimension.range.startIndex - 1, 1);
      }
    }
    return jsonResponse({ replies: [{}] });
  }

  const appendMatch = rawPath.match(/^\/v4\/spreadsheets\/([^/:]+)\/values\/(.+):append$/);
  if (method === 'POST' && appendMatch) {
    const state = ensureSpreadsheet(decodeURIComponent(appendMatch[1]));
    state.rows.push(payload?.values?.[0] || []);
    return jsonResponse({ updates: { updatedRange: 'Comments!A2:F2' } });
  }

  const valuesMatch = rawPath.match(/^\/v4\/spreadsheets\/([^/:]+)\/values\/(.+)$/);
  if (valuesMatch) {
    const state = ensureSpreadsheet(decodeURIComponent(valuesMatch[1]));
    const range = decodeURIComponent(valuesMatch[2]);

    if (method === 'GET') {
      if (range.includes('!A1:F1')) {
        return jsonResponse({ values: state.header.length ? [state.header] : [] });
      }
      return jsonResponse({ values: state.rows });
    }
    if (method === 'PUT') {
      if (range.includes('!A1:F1')) {
        state.header = payload?.values?.[0] || [];
      } else {
        const rowMatch = range.match(/!A(\d+):F\1$/);
        if (rowMatch) {
          const rowNumber = Number(rowMatch[1]);
          state.rows[rowNumber - 2] = payload?.values?.[0] || [];
        }
      }
      return jsonResponse({ updatedRows: 1 });
    }
  }

  return jsonResponse({ error: { message: `unhandled ${method} ${rawPath}` } }, 404);
}

globalThis.fetch = fakeFetch;

await import('../src/background.js');

/**
 * Вызывает обработчик сообщений service worker.
 * @param {object} message
 * @returns {Promise<any>}
 */
function call(message) {
  return new Promise((resolve, reject) => {
    const listener = messageListeners[0];
    assert.ok(listener, 'service worker должен зарегистрировать onMessage');
    const keepAlive = listener(message, { id: 'test-extension-id' }, resolve);
    if (keepAlive !== true) reject(new Error(`Обработчик ${message.type} не вернул true`));
  });
}


/* ------------------------------------------------------------------ */
/* Сценарии                                                            */
/* ------------------------------------------------------------------ */

test('cfc:set-oauth-settings сохраняет Web client_id и проверяет формат', async () => {
  const bad = await call({ type: 'cfc:set-oauth-settings', webClientId: 'не-client-id' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'bad-input');

  const saved = await call({
    type: 'cfc:set-oauth-settings',
    webClientId: 'web-client.apps.googleusercontent.com',
  });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.settings.oauth, {
    webClientId: 'web-client.apps.googleusercontent.com',
    signedOut: false,
  });
  assert.equal(
    storage.get('cfc_settings').oauth.webClientId,
    'web-client.apps.googleusercontent.com',
  );
});

test('get-state: расширение стартует без выбранной таблицы', async () => {
  const result = await call({ type: 'cfc:get-state' });

  assert.equal(result.ok, true);
  assert.equal(result.clientConfigured, true);
  assert.equal(result.authorized, true);
  assert.equal(result.email, 'user@example.com');
  assert.equal(result.settings.spreadsheet, null);
  assert.deepEqual(result.comments, []);
});

test('get-state сообщает о ненастроенном OAuth-клиенте', async () => {
  const original = chrome.runtime.getManifest;
  chrome.runtime.getManifest = () => ({
    oauth2: { client_id: 'YOUR_CLIENT_ID.apps.googleusercontent.com', scopes: [] },
  });
  await call({ type: 'cfc:set-oauth-settings', webClientId: '' });
  try {
    const result = await call({ type: 'cfc:get-state' });
    assert.equal(result.clientConfigured, false);
    assert.equal(result.authorized, false);
  } finally {
    chrome.runtime.getManifest = original;
    await call({ type: 'cfc:set-oauth-settings', webClientId: 'web-client.apps.googleusercontent.com' });
  }
});

test('list-spreadsheets возвращает таблицы с Google Диска', async () => {
  const result = await call({ type: 'cfc:list-spreadsheets', query: '' });

  assert.equal(result.ok, true);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].name, 'Мои комментарии');

  const lastRequest = requests.filter((item) => item.url.includes('/drive/v3/files')).at(-1);
  assert.ok(lastRequest);
  assert.match(
    decodeURIComponent(lastRequest.url),
    /mimeType='application\/vnd\.google-apps\.spreadsheet'/,
  );
});

test('add-comment без таблицы возвращает код no-sheet', async () => {
  const result = await call({ type: 'cfc:add-comment', text: 'Москва', comment: 'Столица' });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'no-sheet');
});

test('select-spreadsheet подключает таблицу и создаёт шапку листа', async () => {
  const result = await call({
    type: 'cfc:select-spreadsheet',
    input: 'https://docs.google.com/spreadsheets/d/sheet-1/edit#gid=0',
  });

  assert.equal(result.ok, true);
  assert.equal(result.spreadsheet.id, 'sheet-1');
  assert.equal(result.spreadsheet.title, 'Мои комментарии');
  assert.deepEqual(result.comments, []);

  const state = spreadsheetState.get('sheet-1');
  assert.deepEqual(state.header, ['id', 'text', 'comment', 'url', 'title', 'createdAt']);
  assert.equal(storage.get('cfc_settings').spreadsheet.id, 'sheet-1');
});

test('select-spreadsheet отклоняет некорректную ссылку', async () => {
  const result = await call({ type: 'cfc:select-spreadsheet', input: 'не ссылка' });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'bad-input');
});

test('add-comment пишет строку в таблицу и обновляет кеш', async () => {
  const result = await call({
    type: 'cfc:add-comment',
    text: 'Москва',
    comment: 'Столица России',
    url: 'https://example.com/page',
    title: 'Тестовая страница',
  });

  assert.equal(result.ok, true);
  assert.equal(result.comments.length, 1);
  assert.equal(result.comments[0].text, 'Москва');
  assert.equal(result.comments[0].comment, 'Столица России');
  assert.equal(result.comments[0].row, 2);
  assert.ok(result.comments[0].id);

  const state = spreadsheetState.get('sheet-1');
  assert.equal(state.rows.length, 1);
  assert.equal(state.rows[0][1], 'Москва');
  assert.equal(state.rows[0][2], 'Столица России');
  assert.equal(state.rows[0][3], 'https://example.com/page');

  assert.equal(storage.get('cfc_comments').length, 1);
  assert.equal((await call({ type: 'cfc:get-state' })).comments.length, 1);
});

test('add-comment не принимает пустой текст комментария', async () => {
  const result = await call({ type: 'cfc:add-comment', text: 'Москва', comment: '   ' });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'empty-comment');
});


test('update-comment меняет слово и перевод в таблице и обновляет кеш', async () => {
  const before = await call({ type: 'cfc:get-state' });
  const target = before.comments[0];

  const result = await call({
    type: 'cfc:update-comment',
    id: target.id,
    text: 'Россия',
    comment: 'Страна',
  });

  assert.equal(result.ok, true);
  assert.equal(result.comments.length, 1);
  assert.equal(result.comments[0].id, target.id);
  assert.equal(result.comments[0].text, 'Россия');
  assert.equal(result.comments[0].comment, 'Страна');
  assert.equal(result.comments[0].url, target.url);
  assert.equal(result.comments[0].title, target.title);

  const state = spreadsheetState.get('sheet-1');
  assert.equal(state.rows[0][0], target.id);
  assert.equal(state.rows[0][1], 'Россия');
  assert.equal(state.rows[0][2], 'Страна');
});

test('update-comment проверяет входные данные и наличие записи', async () => {
  const before = await call({ type: 'cfc:get-state' });
  const target = before.comments[0];

  const noText = await call({
    type: 'cfc:update-comment',
    id: target.id,
    text: '   ',
    comment: 'Перевод',
  });
  assert.equal(noText.ok, false);
  assert.equal(noText.code, 'no-text');

  const noComment = await call({
    type: 'cfc:update-comment',
    id: target.id,
    text: 'Слово',
    comment: '',
  });
  assert.equal(noComment.ok, false);
  assert.equal(noComment.code, 'empty-comment');

  const missing = await call({
    type: 'cfc:update-comment',
    id: 'does-not-exist',
    text: 'Слово',
    comment: 'Перевод',
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'not-found');
});

test('delete-comment удаляет строку из таблицы', async () => {
  const before = await call({ type: 'cfc:get-state' });
  const target = before.comments[0];

  const result = await call({ type: 'cfc:delete-comment', id: target.id });

  assert.equal(result.ok, true);
  assert.deepEqual(result.comments, []);
  assert.equal(spreadsheetState.get('sheet-1').rows.length, 0);

  const deleteRequest = requests.find(
    (item) => item.body && JSON.stringify(item.body).includes('deleteDimension'),
  );
  assert.ok(deleteRequest, 'должен быть запрос deleteDimension');
});

test('create-spreadsheet создаёт таблицу, лист и шапку', async () => {
  const result = await call({ type: 'cfc:create-spreadsheet', title: 'Комментарии проекта' });

  assert.equal(result.ok, true);
  assert.equal(result.spreadsheet.id, 'created-id');
  assert.equal(result.spreadsheet.title, 'Комментарии проекта');

  const state = spreadsheetState.get('created-id');
  assert.equal(state.sheets.length, 1);
  assert.equal(state.sheets[0].title, 'Comments');
  assert.deepEqual(state.header, ['id', 'text', 'comment', 'url', 'title', 'createdAt']);
  assert.equal(storage.get('cfc_settings').spreadsheet.id, 'created-id');
});

test('clear-spreadsheet отключает таблицу и очищает кеш', async () => {
  const result = await call({ type: 'cfc:clear-spreadsheet' });

  assert.equal(result.ok, true);
  assert.equal(storage.get('cfc_settings').spreadsheet, null);
  assert.deepEqual(storage.get('cfc_comments'), []);

  const after = await call({ type: 'cfc:get-state' });
  assert.equal(after.settings.spreadsheet, null);
  assert.deepEqual(after.comments, []);

  const add = await call({ type: 'cfc:add-comment', text: 'Москва', comment: 'Столица' });
  assert.equal(add.code, 'no-sheet');
});

test('cfc:open-options открывает страницу настроек', async () => {
  const result = await call({ type: 'cfc:open-options' });
  assert.equal(result.ok, true);
  assert.equal(optionsOpened, true);
});

test('неизвестные сообщения не обрабатываются', () => {
  const listener = messageListeners[0];
  assert.equal(listener({ type: 'unknown:type' }, {}, () => {}), undefined);
  assert.equal(listener({}, {}, () => {}), undefined);
});

test('при установке создаётся пункт меню «Добавить комментарий» для выделения', () => {
  for (const listener of installedListeners) listener({ reason: 'install' });

  const addMenu = menus.find((menu) => menu.id === 'cfc-add-comment');
  assert.ok(addMenu, 'пункт меню должен быть создан');
  assert.equal(addMenu.title, 'Добавить комментарий');
  assert.deepEqual(addMenu.contexts, ['selection']);
});


test('клик по «Добавить комментарий» открывает диалог на странице', async () => {
  await call({
    type: 'cfc:select-spreadsheet',
    input: 'https://docs.google.com/spreadsheets/d/sheet-1/edit',
  });

  const listener = contextMenuListeners[0];
  assert.ok(listener, 'service worker должен слушать contextMenus.onClicked');

  listener(
    {
      menuItemId: 'cfc-add-comment',
      selectionText: '  Москва — столица  ',
      pageUrl: 'https://example.com/page',
    },
    { id: 42, url: 'https://example.com/page', title: 'Пример' },
  );
  await new Promise((resolve) => setTimeout(resolve, 30));

  const last = tabMessages.at(-1);
  assert.equal(last.tabId, 42);
  assert.deepEqual(last.options, { frameId: 0 });
  assert.equal(last.message.type, 'cfc:open-dialog');
  assert.equal(last.message.payload.text, 'Москва — столица');
  assert.equal(last.message.payload.hasSheet, true);
  assert.equal(last.message.payload.sheetTitle, 'Мои комментарии');
  assert.equal(quickWindows.length, 0);
});

test('без content-скрипта открывается отдельное окно ввода', async () => {
  tabSendShouldFail = true;
  try {
    const listener = contextMenuListeners[0];
    listener(
      { menuItemId: 'cfc-add-comment', selectionText: 'Италия', pageUrl: 'https://example.com/pdf' },
      { id: 43, title: 'PDF' },
    );
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(quickWindows.length, 1);
    const url = new URL(quickWindows[0].url);
    assert.match(url.pathname, /src\/quick\/quick\.html$/);
    assert.equal(url.searchParams.get('text'), 'Италия');
    assert.equal(url.searchParams.get('pageUrl'), 'https://example.com/pdf');
    assert.equal(url.searchParams.get('pageTitle'), 'PDF');
  } finally {
    tabSendShouldFail = false;
  }
});

test('пункт меню «настройки» открывает страницу настроек', async () => {
  optionsOpened = false;
  const listener = contextMenuListeners[0];
  listener({ menuItemId: 'cfc-open-options' }, { id: 44, url: 'https://example.com' });
  assert.equal(optionsOpened, true);
});


test('get-state отдаёт данные диагностики Google', async () => {
  const result = await call({ type: 'cfc:get-state' });

  assert.equal(result.ok, true);
  assert.equal(result.auth.extensionId, 'test-extension-id');
  assert.match(result.auth.redirectUri, /chromiumapp\.org/);
  assert.equal(result.auth.manifestClientId, 'test-client.apps.googleusercontent.com');
  assert.equal(result.auth.webClientId, 'web-client.apps.googleusercontent.com');
  assert.equal(typeof result.auth.clientConfigured, 'boolean');
  assert.ok(result.oauth, 'ожидается блок настроек входа');
});

test('cfc:set-oauth-settings сохраняет client_id и отражает его в состоянии', async () => {
  const saved = await call({
    type: 'cfc:set-oauth-settings',
    webClientId: 'web-client.apps.googleusercontent.com',
  });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.settings.oauth, {
    webClientId: 'web-client.apps.googleusercontent.com',
    signedOut: false,
  });

  const state = await call({ type: 'cfc:get-state' });
  assert.equal(state.oauth.webClientId, 'web-client.apps.googleusercontent.com');
});

test('cfc:auth-check проверяет доступность Sheets API и Drive API', async () => {
  const result = await call({ type: 'cfc:auth-check' });

  assert.equal(result.ok, true);
  assert.deepEqual(result.apis, { sheets: 'ok', drive: 'ok' });
});

test('cfc:auth-check сообщает, какой API не включён в проекте', async () => {
  const originalFetch = globalThis.fetch;
  const projectNumber = '1234567890';

  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    requests.push({ url: target, method: (init.method || 'GET').toUpperCase(), body: null });

    if (target.includes('/drive/v3/files')) {
      return jsonResponse({ files: [] });
    }

    return jsonResponse(
      {
        error: {
          code: 403,
          message: `Google Sheets API has not been used in project ${projectNumber} before or it is disabled.`,
          status: 'PERMISSION_DENIED',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.Help',
              links: [
                {
                  description: 'Google developers console',
                  url: `https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=${projectNumber}`,
                },
              ],
            },
          ],
        },
      },
      403,
    );
  };

  try {
    const result = await call({ type: 'cfc:auth-check' });

    assert.equal(result.ok, true);
    assert.equal(result.apis.drive, 'ok');
    assert.equal(result.apis.sheets, 'disabled');
    assert.match(result.apis.sheetsError, /Google Sheets API отключён/);
    assert.match(
      result.apis.sheetsError,
      new RegExp(`apis/library/sheets\\.googleapis\\.com\\?project=${projectNumber}`),
    );
    assert.match(result.apis.sheetsError, /console\.developers\.google\.com/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('cfc:auth-check объясняет неверный Web-клиент', async () => {
  const originalManifest = chrome.runtime.getManifest;
  const originalLaunch = chrome.identity.launchWebAuthFlow;
  chrome.runtime.getManifest = () => ({
    oauth2: { client_id: 'YOUR_CLIENT_ID.apps.googleusercontent.com', scopes: [] },
  });
  await call({ type: 'cfc:auth-logout' });
  await call({ type: 'cfc:set-oauth-settings', webClientId: 'web-client.apps.googleusercontent.com' });
  chrome.identity.launchWebAuthFlow = async () =>
    'https://test-extension-id.chromiumapp.org/#error=invalid_client';

  try {
    const result = await call({ type: 'cfc:auth-check' });

    assert.equal(result.ok, false);
    assert.equal(result.code, 'bad-client');
    assert.match(result.error, /Web application/);
  } finally {
    chrome.identity.launchWebAuthFlow = originalLaunch;
    chrome.runtime.getManifest = originalManifest;
  }
});

