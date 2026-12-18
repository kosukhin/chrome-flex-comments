/**
 * Тесты доступа к Google (src/lib/auth.js): предпочтительный вход через
 * getAuthToken (Chrome Extension-клиент из манифеста), запасной вход через
 * Web-клиент из настроек, кеш токена, выход и диагностика.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
const REDIRECT_URI = `https://${EXTENSION_ID}.chromiumapp.org/`;
const CHROME_CLIENT = 'chrome-client.apps.googleusercontent.com';
const WEB_CLIENT = 'web-client.apps.googleusercontent.com';
const PLACEHOLDER = 'YOUR_CLIENT_ID.apps.googleusercontent.com';

const storage = new Map();
const calls = { getAuthToken: 0, launch: 0, removed: [], cleared: 0 };

let manifestClientId = CHROME_CLIENT;
let chromeTokenBehavior = (callback) => setTimeout(() => callback('chrome-token'), 0);
let launchBehavior = async () => {
  throw new Error('окно Google не настроено в этом тесте');
};

globalThis.chrome = {
  runtime: {
    lastError: undefined,
    id: EXTENSION_ID,
    getManifest: () => ({ oauth2: { client_id: manifestClientId, scopes: [] } }),
  },
  identity: {
    getAuthToken: (options, callback) => {
      calls.getAuthToken += 1;
      chromeTokenBehavior(callback);
    },
    getRedirectURL: () => REDIRECT_URI,
    removeCachedAuthToken: async ({ token }) => {
      calls.removed.push(token);
    },
    clearAllCachedAuthTokens: async () => {
      calls.cleared += 1;
    },
    launchWebAuthFlow: async (options) => {
      calls.launch += 1;
      return launchBehavior(options);
    },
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
};

const auth = await import('../src/lib/auth.js');

/**
 * @param {{manifestClientId?: string, oauth?: {webClientId?: string, signedOut?: boolean}}} [options]
 */
function setup(options = {}) {
  storage.clear();
  calls.getAuthToken = 0;
  calls.launch = 0;
  calls.removed = [];
  calls.cleared = 0;
  manifestClientId = options.manifestClientId ?? CHROME_CLIENT;
  chromeTokenBehavior = (callback) => setTimeout(() => callback('chrome-token'), 0);
  launchBehavior = async () => {
    throw new Error('окно Google не настроено в этом тесте');
  };
  if (options.oauth) {
    storage.set('cfc_settings', { spreadsheet: null, oauth: options.oauth });
  }
}

/**
 * @param {string} message
 */
function failChromeToken(message) {
  chromeTokenBehavior = (callback) =>
    setTimeout(() => {
      chrome.runtime.lastError = { message };
      callback(undefined);
      chrome.runtime.lastError = undefined;
    }, 0);
}

/**
 * @param {string} fragment
 */
function redirectWithFragment(fragment) {
  return async () => `${REDIRECT_URI}#${fragment}`;
}

test('использует getAuthToken, когда задан клиент из манифеста', async () => {
  setup();

  const token = await auth.getAccessToken({ interactive: true });

  assert.equal(token, 'chrome-token');
  assert.equal(calls.getAuthToken, 1);
  assert.equal(calls.launch, 0);
});

test('«bad client id» без Web-клиента даёт пошаговую инструкцию', async () => {
  setup();
  failChromeToken("OAuth2 request failed: Service responded with error: 'bad client id: {0}'");

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => {
      assert.equal(error.name, 'UserError');
      assert.equal(error.code, 'bad-client');
      assert.match(error.message, /Chrome Extension/);
      assert.match(error.message, new RegExp(EXTENSION_ID));
      return true;
    },
  );
  assert.equal(calls.launch, 0);
});

test('при ошибке Chrome и настроенном Web-клиенте уходит в окно Google', async () => {
  setup({ oauth: { webClientId: WEB_CLIENT, signedOut: false } });
  failChromeToken('bad client id');
  launchBehavior = async () => `${REDIRECT_URI}#access_token=web-token&expires_in=3600`;

  const token = await auth.getAccessToken({ interactive: true });

  assert.equal(token, 'web-token');
  assert.equal(calls.getAuthToken, 1);
  assert.equal(calls.launch, 1);
  assert.equal(storage.get('cfc_auth_token').accessToken, 'web-token');
});

test('только Web-клиент (заглушка в манифесте) входит через launchWebAuthFlow', async () => {
  setup({ manifestClientId: PLACEHOLDER, oauth: { webClientId: WEB_CLIENT, signedOut: false } });
  let authUrl = '';
  launchBehavior = async (options) => {
    authUrl = options.url;
    return `${REDIRECT_URI}#access_token=web-token&expires_in=3600`;
  };

  const token = await auth.getAccessToken({ interactive: true });
  assert.equal(token, 'web-token');

  const url = new URL(authUrl);
  assert.equal(url.searchParams.get('client_id'), WEB_CLIENT);
  assert.equal(url.searchParams.get('response_type'), 'token');
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT_URI);
  assert.equal(calls.getAuthToken, 0);

  assert.equal(await auth.getAccessToken({ interactive: false }), 'web-token');
  assert.equal(calls.launch, 1);
});

test('без клиентов в манифесте и настройках — инструкция no-client', async () => {
  setup({ manifestClientId: PLACEHOLDER });

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => {
      assert.equal(error.code, 'no-client');
      assert.match(error.message, /Chrome Extension/);
      assert.match(error.message, /Web application/);
      return true;
    },
  );
});

test('invalid_client из окна Google объясняет Web-клиент', async () => {
  setup({ manifestClientId: PLACEHOLDER, oauth: { webClientId: WEB_CLIENT, signedOut: false } });
  launchBehavior = redirectWithFragment('error=invalid_client');

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => {
      assert.equal(error.code, 'bad-client');
      assert.match(error.message, /Web application/);
      return true;
    },
  );
});

test('hasAccess возвращает false, когда ни один способ не даёт токен', async () => {
  setup();
  failChromeToken('not signed in');

  assert.equal(await auth.hasAccess(), false);
});

test('signOutAll ставит флаг выхода и блокирует тихий вход', async () => {
  setup();
  storage.set('cfc_auth_token', { accessToken: 'web-token', expiresAt: Date.now() + 600000 });

  await auth.signOutAll();

  assert.equal(storage.has('cfc_auth_token'), false);
  assert.equal(storage.get('cfc_settings').oauth.signedOut, true);
  assert.equal(calls.cleared, 1);
  assert.equal(await auth.hasAccess(), false);

  const token = await auth.getAccessToken({ interactive: true });
  assert.equal(token, 'chrome-token');
  assert.equal(storage.get('cfc_settings').oauth.signedOut, false);
});

test('invalidateToken удаляет Chrome-токен из кеша', async () => {
  setup();

  await auth.invalidateToken('chrome-token');

  assert.deepEqual(calls.removed, ['chrome-token']);
});

test('getAuthDiagnostics отдаёт оба client_id и признак настройки', async () => {
  setup({ oauth: { webClientId: WEB_CLIENT, signedOut: false } });

  const diagnostics = await auth.getAuthDiagnostics();
  assert.equal(diagnostics.extensionId, EXTENSION_ID);
  assert.equal(diagnostics.redirectUri, REDIRECT_URI);
  assert.equal(diagnostics.manifestClientId, CHROME_CLIENT);
  assert.equal(diagnostics.manifestClientConfigured, true);
  assert.equal(diagnostics.webClientId, WEB_CLIENT);
  assert.equal(diagnostics.webClientConfigured, true);
  assert.equal(diagnostics.clientConfigured, true);

  setup({ manifestClientId: PLACEHOLDER });
  const empty = await auth.getAuthDiagnostics();
  assert.equal(empty.manifestClientConfigured, false);
  assert.equal(empty.clientConfigured, false);
});
