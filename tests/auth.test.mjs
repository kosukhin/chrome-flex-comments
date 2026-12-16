/**
 * Тесты доступа к Google (src/lib/auth.js): маппинг ошибки «bad client id»,
 * запасной вход через окно Google, кеш токена и диагностика.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
const REDIRECT_URI = `https://${EXTENSION_ID}.chromiumapp.org/`;

const storage = new Map();
const calls = { getAuthToken: 0, launch: 0, removed: [], cleared: 0 };

let manifestClientId = 'chrome-client.apps.googleusercontent.com';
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
 * @param {{clientId?: string, oauth?: {mode: string, webClientId: string}}} [options]
 */
function reset(options = {}) {
  storage.clear();
  calls.getAuthToken = 0;
  calls.launch = 0;
  calls.removed = [];
  calls.cleared = 0;
  manifestClientId = options.clientId ?? 'chrome-client.apps.googleusercontent.com';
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

test('использует chrome.identity, когда client_id в манифесте настроен', async () => {
  reset();

  const token = await auth.getAccessToken({ interactive: true });

  assert.equal(token, 'chrome-token');
  assert.equal(calls.getAuthToken, 1);
  assert.equal(calls.launch, 0);
});

test('«bad client id» превращается в пошаговую инструкцию', async () => {
  reset();
  failChromeToken("OAuth2 request failed: Service responded with error: 'bad client id: {0}'");

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => {
      assert.equal(error.name, 'UserError');
      assert.equal(error.code, 'bad-client');
      assert.match(error.message, /Chrome Extension/);
      assert.match(error.message, new RegExp(EXTENSION_ID));
      assert.match(error.message, /consent screen/i);
      assert.match(error.message, /Test users/);
      assert.match(error.message, /Web application/);
      return true;
    },
  );
  assert.equal(calls.launch, 0);
});

test('без client_id и без Web-клиента подсказывает, как настроить OAuth', async () => {
  reset({ clientId: 'YOUR_CLIENT_ID.apps.googleusercontent.com' });

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => {
      assert.equal(error.code, 'no-client');
      assert.match(error.message, /OAuth-клиент Google не настроен/);
      assert.match(error.message, new RegExp(EXTENSION_ID));
      return true;
    },
  );
  assert.equal(calls.getAuthToken, 0);
  assert.equal(calls.launch, 0);
});

test('режим auto: при ошибке Chrome уходит в окно Google и кеширует токен', async () => {
  reset({ oauth: { mode: 'auto', webClientId: 'web-client.apps.googleusercontent.com' } });
  failChromeToken('bad client id');

  let authUrl = '';
  launchBehavior = async (options) => {
    authUrl = options.url;
    return `${REDIRECT_URI}#access_token=web-token&expires_in=3600&token_type=Bearer`;
  };

  const token = await auth.getAccessToken({ interactive: true });
  assert.equal(token, 'web-token');

  const url = new URL(authUrl);
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), 'web-client.apps.googleusercontent.com');
  assert.equal(url.searchParams.get('response_type'), 'token');
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT_URI);
  assert.match(url.searchParams.get('scope'), /spreadsheets/);

  assert.equal(storage.get('cfc_auth_token').accessToken, 'web-token');

  // Второй вызов берёт токен из кеша, окно повторно не открывается.
  assert.equal(await auth.getAccessToken({ interactive: false }), 'web-token');
  assert.equal(calls.launch, 1);
});

test('режим web без client_id даёт понятную ошибку', async () => {
  reset({ oauth: { mode: 'web', webClientId: '' } });

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => {
      assert.equal(error.code, 'no-client');
      assert.match(error.message, /Web application/);
      return true;
    },
  );
});

test('отказ в окне Google объясняет redirect URI и Test users', async () => {
  reset({ oauth: { mode: 'web', webClientId: 'web-client.apps.googleusercontent.com' } });
  launchBehavior = redirectWithFragment(
    'error=redirect_uri_mismatch&error_description=Bad+Request',
  );

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => {
      assert.equal(error.code, 'auth');
      assert.match(error.message, /redirect_uri_mismatch/);
      assert.match(error.message, /chromiumapp\.org/);
      return true;
    },
  );
});

test('hasAccess возвращает false, когда Chrome не выдаёт токен', async () => {
  reset({ oauth: { mode: 'chrome', webClientId: '' } });
  failChromeToken('bad client id');

  assert.equal(await auth.hasAccess(), false);
});

test('signOutAll сбрасывает кеш и отзывает токены Google', async () => {
  reset();
  storage.set('cfc_auth_token', { accessToken: 'web-token', expiresAt: Date.now() + 600000 });

  await auth.signOutAll();

  assert.equal(storage.has('cfc_auth_token'), false);
  assert.equal(calls.cleared, 1);
});

test('getAuthDiagnostics отдаёт ID, client_id и redirect URI', () => {
  reset();

  const diagnostics = auth.getAuthDiagnostics();
  assert.equal(diagnostics.extensionId, EXTENSION_ID);
  assert.equal(diagnostics.manifestClientId, 'chrome-client.apps.googleusercontent.com');
  assert.equal(diagnostics.manifestClientConfigured, true);
  assert.equal(diagnostics.redirectUri, REDIRECT_URI);

  reset({ clientId: 'YOUR_CLIENT_ID.apps.googleusercontent.com' });
  assert.equal(auth.getAuthDiagnostics().manifestClientConfigured, false);
});

