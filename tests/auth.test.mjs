/**
 * Тесты доступа к Google (src/lib/auth.js): вход через Web-клиент из настроек,
 * кеш токена, тихий дозапрос, выход и диагностика.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
const REDIRECT_URI = `https://${EXTENSION_ID}.chromiumapp.org/`;
const GOOD_CLIENT = 'web-client.apps.googleusercontent.com';

const storage = new Map();
const calls = { launch: 0, cleared: 0 };

let launchBehavior = async () => {
  throw new Error('окно Google не настроено в этом тесте');
};

globalThis.chrome = {
  runtime: { lastError: undefined, id: EXTENSION_ID },
  identity: {
    getRedirectURL: () => REDIRECT_URI,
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
 * @param {{webClientId?: string, signedOut?: boolean}} [oauth]
 */
function setup(oauth) {
  storage.clear();
  calls.launch = 0;
  calls.cleared = 0;
  launchBehavior = async () => {
    throw new Error('окно Google не настроено в этом тесте');
  };
  if (oauth !== undefined) {
    storage.set('cfc_settings', { spreadsheet: null, oauth });
  }
}

/**
 * @param {string} fragment
 */
function redirectWithFragment(fragment) {
  return async () => `${REDIRECT_URI}#${fragment}`;
}

test('вход через Web-клиент из настроек и кеширование токена', async () => {
  setup({ webClientId: GOOD_CLIENT, signedOut: false });

  let authUrl = '';
  launchBehavior = async (options) => {
    authUrl = options.url;
    return `${REDIRECT_URI}#access_token=web-token&expires_in=3600&token_type=Bearer`;
  };

  const token = await auth.getAccessToken({ interactive: true });
  assert.equal(token, 'web-token');

  const url = new URL(authUrl);
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), GOOD_CLIENT);
  assert.equal(url.searchParams.get('response_type'), 'token');
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT_URI);
  assert.match(url.searchParams.get('scope'), /spreadsheets/);

  assert.equal(storage.get('cfc_auth_token').accessToken, 'web-token');

  assert.equal(await auth.getAccessToken({ interactive: false }), 'web-token');
  assert.equal(calls.launch, 1);
});

test('без client_id подсказывает, как настроить OAuth', async () => {
  setup({ webClientId: '', signedOut: false });

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => {
      assert.equal(error.name, 'UserError');
      assert.equal(error.code, 'no-client');
      assert.match(error.message, /OAuth-клиент Google не настроен/);
      assert.match(error.message, /Web application/);
      assert.match(error.message, new RegExp(EXTENSION_ID));
      return true;
    },
  );
  assert.equal(calls.launch, 0);
});

test('некорректный client_id отклоняется до открытия окна', async () => {
  setup({ webClientId: 'not-a-client-id', signedOut: false });

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => error.code === 'no-client',
  );
  assert.equal(calls.launch, 0);
});

test('без настроек предлагает создать OAuth-клиент', async () => {
  setup();

  await assert.rejects(
    () => auth.getAccessToken({ interactive: false }),
    (error) => {
      assert.equal(error.code, 'no-client');
      assert.match(error.message, /Web application/);
      assert.match(error.message, /redirect URIs/);
      return true;
    },
  );
});

test('тихий дозапрос без ранее выданного доступа просит подключить Google', async () => {
  setup({ webClientId: GOOD_CLIENT, signedOut: false });
  launchBehavior = async () => {
    throw new Error('interaction required');
  };

  await assert.rejects(
    () => auth.getAccessToken({ interactive: false }),
    (error) => {
      assert.equal(error.code, 'auth');
      assert.match(error.message, /Подключить Google/);
      return true;
    },
  );
});

test('отказ в окне Google объясняет redirect URI и Test users', async () => {
  setup({ webClientId: GOOD_CLIENT, signedOut: false });
  launchBehavior = redirectWithFragment('error=redirect_uri_mismatch&error_description=Bad+Request');

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => {
      assert.equal(error.code, 'auth');
      assert.match(error.message, /redirect_uri_mismatch/);
      assert.match(error.message, /chromiumapp/);
      return true;
    },
  );
});

test('invalid_client превращается в инструкцию про Web-клиент', async () => {
  setup({ webClientId: GOOD_CLIENT, signedOut: false });
  launchBehavior = redirectWithFragment('error=invalid_client');

  await assert.rejects(
    () => auth.getAccessToken({ interactive: true }),
    (error) => {
      assert.equal(error.code, 'bad-client');
      assert.match(error.message, /Web application/);
      assert.match(error.message, /redirect URI/);
      return true;
    },
  );
});

test('hasAccess возвращает false без подключённого аккаунта', async () => {
  setup({ webClientId: GOOD_CLIENT, signedOut: false });
  launchBehavior = async () => {
    throw new Error('no interaction');
  };

  assert.equal(await auth.hasAccess(), false);
});

test('signOutAll сбрасывает кеш и блокирует тихий вход до повторного подключения', async () => {
  setup({ webClientId: GOOD_CLIENT, signedOut: false });
  storage.set('cfc_auth_token', { accessToken: 'web-token', expiresAt: Date.now() + 600000 });

  await auth.signOutAll();

  assert.equal(storage.has('cfc_auth_token'), false);
  assert.equal(storage.get('cfc_settings').oauth.signedOut, true);
  assert.equal(calls.cleared, 1);
  assert.equal(await auth.hasAccess(), false);

  launchBehavior = async () => `${REDIRECT_URI}#access_token=fresh-token&expires_in=3600`;
  assert.equal(await auth.getAccessToken({ interactive: true }), 'fresh-token');
  assert.equal(storage.get('cfc_settings').oauth.signedOut, false);
});

test('getAuthDiagnostics отдаёт ID, redirect URI, client_id и признак настройки', async () => {
  setup({ webClientId: GOOD_CLIENT, signedOut: false });

  const diagnostics = await auth.getAuthDiagnostics();
  assert.equal(diagnostics.extensionId, EXTENSION_ID);
  assert.equal(diagnostics.redirectUri, REDIRECT_URI);
  assert.equal(diagnostics.webClientId, GOOD_CLIENT);
  assert.equal(diagnostics.clientConfigured, true);

  setup({ webClientId: '', signedOut: false });
  assert.equal((await auth.getAuthDiagnostics()).clientConfigured, false);
});
