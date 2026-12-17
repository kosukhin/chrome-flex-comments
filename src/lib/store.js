/**
 * Обёртки над chrome.storage.local: настройки, кеш комментариев, состояние
 * синхронизации.
 */

import { STORAGE_KEYS } from './constants.js';

/**
 * @returns {Promise<{spreadsheet: {id: string, title: string, url: string}|null, oauth: {webClientId: string, signedOut: boolean}}>}
 */
export async function getSettings() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.settings);
  const stored = data?.[STORAGE_KEYS.settings] || {};
  const oauth = stored.oauth || {};
  return {
    spreadsheet: stored?.spreadsheet?.id ? stored.spreadsheet : null,
    oauth: {
      webClientId: typeof oauth.webClientId === 'string' ? oauth.webClientId : '',
      signedOut: Boolean(oauth.signedOut),
    },
  };
}

/**
 * @param {{spreadsheet?: {id: string, title: string, url: string}|null, oauth?: {webClientId?: string, signedOut?: boolean}}} settings
 * @returns {Promise<void>}
 */
export async function saveSettings(settings) {
  const oauth = settings?.oauth || {};
  await chrome.storage.local.set({
    [STORAGE_KEYS.settings]: {
      spreadsheet: settings?.spreadsheet?.id ? settings.spreadsheet : null,
      oauth: {
        webClientId: String(oauth.webClientId || '').trim(),
        signedOut: Boolean(oauth.signedOut),
      },
    },
  });
}

/**
 * @returns {Promise<Array<object>>}
 */
export async function getComments() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.comments);
  const stored = data?.[STORAGE_KEYS.comments];
  return Array.isArray(stored) ? stored : [];
}

/**
 * @param {Array<object>} comments
 * @returns {Promise<void>}
 */
export async function saveComments(comments) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.comments]: Array.isArray(comments) ? comments : [],
  });
}

/**
 * @returns {Promise<{at: number|null, error: string|null}>}
 */
export async function getSyncState() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.sync);
  const stored = data?.[STORAGE_KEYS.sync];
  return {
    at: typeof stored?.at === 'number' ? stored.at : null,
    error: typeof stored?.error === 'string' ? stored.error : null,
  };
}

/**
 * @param {{at: number|null, error: string|null}} state
 * @returns {Promise<void>}
 */
export async function saveSyncState(state) {
  await chrome.storage.local.set({
    [STORAGE_KEYS.sync]: { at: state?.at ?? null, error: state?.error ?? null },
  });
}
