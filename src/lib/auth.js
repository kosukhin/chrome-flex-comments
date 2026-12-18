/**
 * Доступ к Google.
 *
 * Поддерживаются два способа входа:
 *
 * 1. Chrome Extension-клиент (client_id в manifest.json -> oauth2.client_id).
 *    chrome.identity.getAuthToken: Chrome сам хранит refresh-токен и молча
 *    обновляет access-токен, поэтому вход не сбрасывается каждый час.
 *    Предпочтительный способ, но client_id должен быть в манифесте.
 *
 * 2. Web-клиент (client_id вводится в настройках, redirect URI —
 *    https://<id>.chromiumapp.org/). chrome.identity.launchWebAuthFlow отдаёт
 *    только access-токен на ~1 час и не выдаёт refresh-токен, поэтому вход
 *    приходится возобновлять примерно раз в час. Запасной вариант.
 *
 * Способ выбирается автоматически: если настроен клиент из манифеста — берётся
 * он, иначе (или при его ошибке) используется клиент из настроек.
 */

import { CLIENT_ID_PLACEHOLDER, OAUTH_SCOPES, STORAGE_KEYS } from './constants.js';
import { UserError } from './errors.js';
import * as store from './store.js';

const TOKEN_MARGIN_MS = 60 * 1000;
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const CLIENT_ID_SUFFIX = '.apps.googleusercontent.com';

/**
 * @returns {string}
 */
export function getExtensionId() {
  try {
    return chrome.runtime.id;
  } catch {
    return '';
  }
}

/**
 * @returns {string} client_id из manifest.json (Chrome Extension-клиент)
 */
export function getManifestClientId() {
  try {
    const manifest = chrome.runtime.getManifest();
    return String(manifest?.oauth2?.client_id || '').trim();
  } catch {
    return '';
  }
}

/**
 * @returns {boolean}
 */
export function isManifestClientConfigured() {
  const clientId = getManifestClientId();
  return Boolean(clientId) && !clientId.includes(CLIENT_ID_PLACEHOLDER);
}

/**
 * @returns {string} redirect URI для OAuth-клиента типа «Web application»
 */
export function getRedirectUrl() {
  try {
    return chrome.identity.getRedirectURL();
  } catch {
    return '';
  }
}

/**
 * Проверяет, похож ли текст на реальный OAuth Client ID (Web-клиент).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidClientId(value) {
  const text = String(value || '').trim();
  if (!text.endsWith(CLIENT_ID_SUFFIX)) return false;
  const prefix = text.slice(0, -CLIENT_ID_SUFFIX.length);
  return prefix.length > 0 && /^[0-9A-Za-z._-]+$/.test(prefix);
}

/**
 * @returns {Promise<string>}
 */
export async function getWebClientId() {
  const settings = await store.getSettings();
  return settings.oauth?.webClientId || '';
}

/**
 * @returns {Promise<boolean>}
 */
export async function isClientConfigured() {
  return isManifestClientConfigured() || isValidClientId(await getWebClientId());
}

/**
 * Данные для страницы настроек: что именно сейчас настроено.
 * @returns {Promise<object>}
 */
export async function getAuthDiagnostics() {
  const webClientId = await getWebClientId();
  const manifestClientId = getManifestClientId();
  const manifestClientConfigured = isManifestClientConfigured();
  const webClientConfigured = isValidClientId(webClientId);
  return {
    extensionId: getExtensionId(),
    redirectUri: getRedirectUrl(),
    manifestClientId,
    manifestClientConfigured,
    webClientId,
    webClientConfigured,
    clientConfigured: manifestClientConfigured || webClientConfigured,
  };
}

/**
 * Инструкция, если ни один OAuth-клиент не настроен.
 * @returns {string}
 */
function noClientInstructions() {
  const extensionId = getExtensionId();
  const redirectUri = getRedirectUrl();
  return [
    'OAuth-клиент Google не настроен — без него нет доступа к Диску и Таблицам.',
    'Способ 1 (рекомендуется, вход не сбрасывается каждый час):',
    `  OAuth-клиент типа «Chrome Extension» с Item ID ${extensionId},`,
    '  его Client ID — в manifest.json -> oauth2.client_id.',
    'Способ 2 (client_id в настройках, но примерно раз в час нужен вход):',
    '  OAuth-клиент типа «Web application» с redirect URI',
    `  ${redirectUri || 'https://<id>.chromiumapp.org/'}, Client ID — в «Диагностике» настроек.`,
  ].join('\n');
}

/**
 * Превращает сырую ошибку chrome.identity.getAuthToken в понятную инструкцию.
 * @param {unknown} error
 * @returns {UserError}
 */
export function mapChromeTokenError(error) {
  const message = String(error?.message || error || '').trim();
  const extensionId = getExtensionId();
  if (/bad client id|invalid_client|unauthorized_client|OAuth2 request failed/i.test(message)) {
    return new UserError(
      [
        `Google отклонил OAuth-клиент расширения: «${message}».`,
        '',
        'Проверьте в Google Cloud Console:',
        '1. Тип клиента — «Chrome Extension» (не «Web application» и не «Desktop app»).',
        `2. Item ID клиента совпадает с ID расширения: ${extensionId}.`,
        '3. OAuth consent screen заполнен, а ваш аккаунт добавлен в Test users.',
        '4. В manifest.json -> oauth2.client_id указан именно Client ID, без пробелов и кавычек.',
        `   Сейчас там: ${getManifestClientId() || '—'}.`,
        '',
        'Либо настройте fallback: OAuth-клиент «Web application» и его Client ID в «Диагностике».',
      ].join('\n'),
      'bad-client',
    );
  }
  if (/not signed in|not granted|interaction required|did not approve|user did not/i.test(message)) {
    return new UserError(
      'Нужно войти в аккаунт Google и выдать доступ: нажмите «Подключить Google».',
      'auth',
    );
  }
  return new UserError(`Не удалось получить доступ к Google: ${message}`, 'auth');
}

/**
 * @param {boolean} interactive
 * @returns {Promise<string>}
 */
function chromeGetToken(interactive) {
  return new Promise((resolve, reject) => {
    try {
      chrome.identity.getAuthToken({ interactive, scopes: OAUTH_SCOPES }, (token) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          reject(new UserError(lastError.message || 'chrome.identity: неизвестная ошибка', 'auth'));
          return;
        }
        if (!token) {
          reject(new UserError('Google не выдал токен доступа.', 'auth'));
          return;
        }
        resolve(token);
      });
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * @returns {Promise<string|null>}
 */
async function readCachedWebToken() {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEYS.authToken);
    const stored = data?.[STORAGE_KEYS.authToken];
    if (!stored?.accessToken) return null;
    if (typeof stored.expiresAt === 'number' && stored.expiresAt - Date.now() < TOKEN_MARGIN_MS) {
      return null;
    }
    return String(stored.accessToken);
  } catch {
    return null;
  }
}

/**
 * @param {string} accessToken
 * @param {number|string} expiresIn
 */
async function storeWebToken(accessToken, expiresIn) {
  const seconds = Math.max(60, Number(expiresIn) || 3600);
  await chrome.storage.local.set({
    [STORAGE_KEYS.authToken]: {
      accessToken,
      expiresAt: Date.now() + seconds * 1000,
      mode: 'web',
    },
  });
}

/**
 * Убирает кешированный токен веб-входа.
 * @returns {Promise<void>}
 */
export async function clearCachedWebToken() {
  try {
    await chrome.storage.local.remove(STORAGE_KEYS.authToken);
  } catch {
    /* хранилище недоступно — не критично */
  }
}

/**
 * Вход через отдельное окно Google (OAuth-клиент «Web application»).
 * @param {string} clientId
 * @param {boolean} interactive
 * @returns {Promise<string>}
 */
async function webFlowGetToken(clientId, interactive) {
  const redirectUri = getRedirectUrl();
  if (!redirectUri) {
    throw new UserError('Не удалось получить redirect URI расширения.', 'auth');
  }

  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('response_type', 'token');
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', OAUTH_SCOPES.join(' '));
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('prompt', interactive ? 'select_account' : 'none');

  let responseUrl = null;
  try {
    responseUrl = await chrome.identity.launchWebAuthFlow({ url: url.toString(), interactive });
  } catch (error) {
    if (!interactive) {
      throw new UserError('Аккаунт Google не подключён. Настройки → «Подключить Google».', 'auth');
    }
    throw new UserError(
      `Не удалось открыть окно Google: ${error?.message || error}. ` +
        `Проверьте, что в OAuth-клиенте «Web application» добавлен redirect URI ${redirectUri}.`,
      'auth',
    );
  }

  if (!responseUrl) {
    throw new UserError('Окно Google закрылось без ответа — доступ не выдан.', 'auth');
  }

  const params = new URLSearchParams(String(responseUrl).split('#')[1] || '');
  const errorCode = params.get('error');
  if (errorCode) {
    const description = params.get('error_description');
    if (/invalid_client|unauthorized_client/i.test(errorCode)) {
      throw new UserError(
        [
          `Google отклонил OAuth-клиент (${errorCode}${description ? `: ${description}` : ''}).`,
          'Проверьте, что скопирован Client ID от OAuth-клиента типа «Web application»',
          `и что в нём добавлен redirect URI ${redirectUri}.`,
        ].join('\n'),
        'bad-client',
      );
    }
    throw new UserError(
      `Google отказал в доступе (${errorCode}${description ? `: ${description}` : ''}). ` +
        `Проверьте redirect URI ${redirectUri} в настройках OAuth-клиента и список Test users.`,
      'auth',
    );
  }

  const accessToken = params.get('access_token');
  if (!accessToken) {
    throw new UserError('Google не вернул токен доступа.', 'auth');
  }

  await storeWebToken(accessToken, params.get('expires_in'));
  return accessToken;
}

/**
 * Возвращает access token для запросов к Google API.
 * @param {{interactive?: boolean}} [options]
 * @returns {Promise<string>}
 */
export async function getAccessToken(options = {}) {
  const interactive = Boolean(options?.interactive);
  const settings = await store.getSettings();
  const webClientId = settings.oauth?.webClientId || '';
  const signedOut = Boolean(settings.oauth?.signedOut);

  const manifestConfigured = isManifestClientConfigured();
  const webConfigured = isValidClientId(webClientId);

  if (!manifestConfigured && !webConfigured) {
    throw new UserError(noClientInstructions(), 'no-client');
  }

  if (interactive) {
    if (signedOut) {
      await store.saveSettings({ ...settings, oauth: { webClientId, signedOut: false } });
    }
  } else if (signedOut) {
    throw new UserError('Аккаунт Google не подключён. Настройки → «Подключить Google».', 'auth');
  }

  let chromeError = null;
  if (manifestConfigured) {
    try {
      return await chromeGetToken(interactive);
    } catch (error) {
      chromeError = mapChromeTokenError(error);
    }
  }

  if (webConfigured) {
    const cached = await readCachedWebToken();
    if (cached) return cached;
    return webFlowGetToken(webClientId, interactive);
  }

  throw chromeError || new UserError(noClientInstructions(), 'no-client');
}

/**
 * Есть ли действующий доступ (без показа окон).
 * @returns {Promise<boolean>}
 */
export async function hasAccess() {
  try {
    await getAccessToken({ interactive: false });
    return true;
  } catch {
    return false;
  }
}

/**
 * Сбрасывает кеш токена.
 * @param {string} [token]
 * @returns {Promise<void>}
 */
export async function invalidateToken(token) {
  try {
    if (token && typeof chrome.identity?.removeCachedAuthToken === 'function') {
      await chrome.identity.removeCachedAuthToken({ token });
    }
  } catch {
    /* токена и так нет */
  }
  await clearCachedWebToken();
}

/**
 * Полный выход: расширение «забывает» аккаунт до следующего «Подключить Google».
 * @returns {Promise<void>}
 */
export async function signOutAll() {
  const settings = await store.getSettings();
  await store.saveSettings({ ...settings, oauth: { ...settings.oauth, signedOut: true } });
  await clearCachedWebToken();
  try {
    if (typeof chrome.identity?.clearAllCachedAuthTokens === 'function') {
      await chrome.identity.clearAllCachedAuthTokens();
    }
  } catch {
    /* нечего отзывать */
  }
}
