/**
 * Доступ к Google через OAuth-клиент типа «Web application».
 *
 * Расширение использует chrome.identity.launchWebAuthFlow: client_id вводится
 * пользователем в настройках и хранится в chrome.storage.local, а не в
 * manifest.json. Это позволяет менять OAuth-клиент без пересборки расширения.
 *
 * redirect URI — https://<id>.chromiumapp.org/ — его нужно добавить в настройки
 * OAuth-клиента «Web application» в Google Cloud Console.
 *
 * Токен входа хранится в chrome.storage.local. Когда он истекает, расширение
 * пытается обновить его тихо (prompt=none); если Google требует выбор аккаунта,
 * потребуется нажать «Подключить Google».
 */

import { OAUTH_SCOPES, STORAGE_KEYS } from './constants.js';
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
 * Проверяет, похож ли текст на реальный OAuth Client ID.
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
  return isValidClientId(await getWebClientId());
}

/**
 * Данные для страницы настроек: что именно сейчас настроено.
 * @returns {Promise<{extensionId: string, redirectUri: string, webClientId: string, clientConfigured: boolean}>}
 */
export async function getAuthDiagnostics() {
  const webClientId = await getWebClientId();
  return {
    extensionId: getExtensionId(),
    redirectUri: getRedirectUrl(),
    webClientId,
    clientConfigured: isValidClientId(webClientId),
  };
}

/**
 * Инструкция, если OAuth-клиент не настроен.
 * @returns {string}
 */
function clientInstructions() {
  const redirectUri = getRedirectUrl();
  return [
    'OAuth-клиент Google не настроен — без него нет доступа к Диску и Таблицам.',
    '1. В Google Cloud Console создайте OAuth-клиент типа «Web application».',
    `2. В «Authorized redirect URIs» добавьте: ${redirectUri || 'https://<id>.chromiumapp.org/'}`,
    '3. Включите Google Sheets API и Google Drive API в этом же проекте.',
    '4. Заполните OAuth consent screen и добавьте свой аккаунт в Test users.',
    '5. Скопируйте Client ID в Настройки → «Диагностика подключения к Google» и сохраните.',
    `   ID расширения: ${getExtensionId()}.`,
  ].join('\n');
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
 * Убирает кешированный токен входа.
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
      throw new UserError(
        'Нужно подключить аккаунт Google: Настройки → «Подключить Google».',
        'auth',
      );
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
          'Клиент и включённые API должны быть в одном проекте Google Cloud.',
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

  if (!isValidClientId(webClientId)) {
    throw new UserError(clientInstructions(), 'no-client');
  }

  if (interactive) {
    if (signedOut) {
      await store.saveSettings({ ...settings, oauth: { webClientId, signedOut: false } });
    }
  } else if (signedOut) {
    throw new UserError('Аккаунт Google не подключён. Настройки → «Подключить Google».', 'auth');
  }

  const cached = await readCachedWebToken();
  if (cached) return cached;

  return webFlowGetToken(webClientId, interactive);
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
 * Сбрасывает кеш токена. token принимается для совместимости с вызовами.
 * @param {string} [_token]
 * @returns {Promise<void>}
 */
export async function invalidateToken(_token) {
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
