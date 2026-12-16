/**
 * Доступ к Google.
 *
 * Основной путь — chrome.identity.getAuthToken и OAuth-клиент типа
 * «Chrome Extension» (client_id в manifest.json). Он не требует окна входа, но
 * чувствителен к настройке Google Cloud: «bad client id» означает, что клиент
 * не соответствует ID расширения, создан другого типа или не заполнен
 * OAuth consent screen.
 *
 * Альтернативный путь — chrome.identity.launchWebAuthFlow и OAuth-клиент типа
 * «Web application» (client_id вводится в настройках, redirect URI —
 * https://<id>.chromiumapp.org/).
 */

import { CLIENT_ID_PLACEHOLDER, OAUTH_SCOPES, STORAGE_KEYS } from './constants.js';
import { UserError } from './errors.js';
import * as store from './store.js';

const TOKEN_MARGIN_MS = 60 * 1000;
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';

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
 * @returns {string}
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
 * Данные для страницы настроек: что именно сейчас настроено.
 */
export function getAuthDiagnostics() {
  const manifestClientId = getManifestClientId();
  return {
    extensionId: getExtensionId(),
    manifestClientId,
    manifestClientConfigured: isManifestClientConfigured(),
    redirectUri: getRedirectUrl(),
  };
}

/**
 * Инструкция, если OAuth-клиент не настроен вообще.
 * @returns {string}
 */
function manifestInstructions() {
  const { extensionId } = getAuthDiagnostics();
  return [
    'OAuth-клиент Google не настроен — без него нет доступа к Диску и Таблицам.',
    `1. Создайте OAuth client типа «Chrome Extension» с Item ID ${extensionId}.`,
    '2. Включите Google Sheets API и Google Drive API в Google Cloud Console.',
    '3. Заполните OAuth consent screen и добавьте свой аккаунт в Test users.',
    '4. Впишите Client ID в manifest.json → oauth2.client_id и обновите расширение.',
    'Альтернатива: укажите client_id от клиента «Web application» в разделе «Диагностика» —',
    'тогда вход пойдёт через отдельное окно Google.',
  ].join('\n');
}

/**
 * Превращает сырую ошибку chrome.identity.getAuthToken в понятную инструкцию.
 * @param {unknown} error
 * @returns {UserError}
 */
export function mapChromeTokenError(error) {
  const message = String(error?.message || error || '').trim();
  const { extensionId, manifestClientId } = getAuthDiagnostics();

  if (/bad client id|invalid_client|unauthorized_client|OAuth2 request failed/i.test(message)) {
    return new UserError(
      [
        `Google отклонил OAuth-клиент расширения: «${message}».`,
        '',
        'Проверьте в Google Cloud Console:',
        '1. Тип клиента — «Chrome Extension» (не «Web application» и не «Desktop app»).',
        `2. Item ID клиента совпадает с ID расширения: ${extensionId}.`,
        '3. OAuth consent screen заполнен, а ваш аккаунт добавлен в Test users.',
        '4. В manifest.json → oauth2.client_id указан именно Client ID, без пробелов и кавычек.',
        `   Сейчас там: ${manifestClientId || '—'}.`,
        '',
        'После правок: chrome://extensions → «Обновить» у расширения,',
        'затем в настройках «Выйти из аккаунта» и «Подключить Google» заново.',
        'Если ошибка остаётся — откройте «Диагностика подключения к Google» и укажите',
        'client_id от клиента типа «Web application»: вход пойдёт через окно Google.',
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
          reject(
            new UserError(lastError.message || 'chrome.identity: неизвестная ошибка', 'auth'),
          );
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
    throw new UserError(
      `Не удалось открыть окно Google: ${error?.message || error}. ` +
        `Проверьте, что в OAuth-клиенте добавлен redirect URI ${redirectUri}.`,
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
  const mode = settings.oauth?.mode || 'auto';
  const webClientId = settings.oauth?.webClientId || '';

  if (mode === 'web') {
    if (!webClientId) {
      throw new UserError(
        [
          'Выбран вход через клиент «Web application», но его client_id не указан.',
          'Настройки → «Диагностика подключения к Google» → впишите client_id и сохраните.',
        ].join('\n'),
        'no-client',
      );
    }
    const cached = await readCachedWebToken();
    if (cached) return cached;
    return webFlowGetToken(webClientId, interactive);
  }

  let chromeError = null;
  if (isManifestClientConfigured()) {
    try {
      return await chromeGetToken(interactive);
    } catch (error) {
      chromeError = mapChromeTokenError(error);
    }
  }

  if (mode === 'auto' && webClientId) {
    const cached = await readCachedWebToken();
    if (cached) return cached;
    return webFlowGetToken(webClientId, interactive);
  }

  throw chromeError || new UserError(manifestInstructions(), 'no-client');
}

/**
 * Есть ли действующий доступ (без показа окон).
 * @returns {Promise<boolean>}
 */
export async function hasAccess() {
  try {
    const settings = await store.getSettings();
    if (settings.oauth?.mode === 'web') {
      return Boolean(await readCachedWebToken());
    }
    await getAccessToken({ interactive: false });
    return true;
  } catch {
    return false;
  }
}

/**
 * Сбрасывает кеш токена: и chrome.identity, и токен веб-входа.
 * @param {string} [token]
 * @returns {Promise<void>}
 */
export async function invalidateToken(token) {
  await clearCachedWebToken();
  try {
    if (token) await chrome.identity.removeCachedAuthToken({ token });
  } catch {
    /* токена и так нет */
  }
}

/**
 * Полный выход: отзывает кешированные токены Google.
 * @returns {Promise<void>}
 */
export async function signOutAll() {
  await clearCachedWebToken();
  try {
    if (typeof chrome.identity.clearAllCachedAuthTokens === 'function') {
      await chrome.identity.clearAllCachedAuthTokens();
      return;
    }
  } catch {
    /* пробуем отозвать конкретный токен ниже */
  }
  try {
    const token = await chromeGetToken(false);
    await chrome.identity.removeCachedAuthToken({ token });
  } catch {
    /* токена и так нет — ничего страшного */
  }
}

