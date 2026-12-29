/**
 * Service worker расширения: контекстное меню, окно ввода комментария,
 * Google OAuth и синхронизация с Google Таблицей.
 */

import { DEFAULT_SPREADSHEET_TITLE, MENU_IDS } from './lib/constants.js';
import * as auth from './lib/auth.js';
import * as google from './lib/google.js';
import * as service from './lib/comments-service.js';
import * as store from './lib/store.js';
import { UserError, toErrorCode, toErrorMessage } from './lib/errors.js';

const PAGE_PATTERNS = ['http://*/*', 'https://*/*', 'file://*/*'];

/* ------------------------------------------------------------------ */
/* Контекстное меню                                                    */
/* ------------------------------------------------------------------ */

function installContextMenus() {
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;

    chrome.contextMenus.create(
      {
        id: MENU_IDS.add,
        title: 'Добавить комментарий',
        contexts: ['selection'],
        documentUrlPatterns: PAGE_PATTERNS,
      },
      () => void chrome.runtime.lastError,
    );

    chrome.contextMenus.create(
      {
        id: MENU_IDS.sync,
        title: 'Flex Comments: обновить комментарии из таблицы',
        contexts: ['page', 'selection', 'frame'],
        documentUrlPatterns: PAGE_PATTERNS,
      },
      () => void chrome.runtime.lastError,
    );

    chrome.contextMenus.create(
      {
        id: MENU_IDS.options,
        title: 'Flex Comments: настройки',
        contexts: ['page', 'selection', 'frame'],
        documentUrlPatterns: PAGE_PATTERNS,
      },
      () => void chrome.runtime.lastError,
    );
  });
}

chrome.runtime.onInstalled.addListener(() => {
  installContextMenus();
  void syncSilently();
});

chrome.runtime.onStartup.addListener(() => {
  installContextMenus();
  void syncSilently();
});

/* ------------------------------------------------------------------ */
/* Вспомогательные функции                                             */
/* ------------------------------------------------------------------ */

/**
 * Отправляет сообщение в верхний фрейм вкладки.
 * @param {number} tabId
 * @param {object} message
 * @returns {Promise<any|null>}
 */
async function sendToTopFrame(tabId, message) {
  if (!tabId && tabId !== 0) return null;
  try {
    return await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
  } catch {
    return null;
  }
}

/**
 * Открывает отдельное окно для ввода комментария (если на странице нельзя
 * показать встроенный диалог: PDF, chrome://, магазин расширений и т. п.).
 * @param {{text: string, pageUrl: string, pageTitle: string}} payload
 */
function openQuickWindow(payload) {
  const params = new URLSearchParams({
    text: payload.text || '',
    pageUrl: payload.pageUrl || '',
    pageTitle: payload.pageTitle || '',
  });
  chrome.windows.create({
    url: chrome.runtime.getURL(`src/quick/quick.html?${params.toString()}`),
    type: 'popup',
    width: 480,
    height: 520,
  });
}

/**
 * @returns {Promise<string>}
 */
function getProfileEmail() {
  return new Promise((resolve) => {
    try {
      chrome.identity.getProfileUserInfo({ accountStatus: 'ANY' }, (info) => {
        void chrome.runtime.lastError;
        resolve(info?.email || '');
      });
    } catch {
      resolve('');
    }
  });
}

/**
 * Тихо (без ошибок наружу) обновляет комментарии — вызывается при старте.
 * @returns {Promise<void>}
 */
async function syncSilently() {
  try {
    const settings = await store.getSettings();
    if (!settings.spreadsheet?.id) return;
    await service.syncComments();
  } catch {
    /* ошибка сохранена в состоянии синхронизации */
  }
}

/* ------------------------------------------------------------------ */
/* Клики по контекстному меню                                          */
/* ------------------------------------------------------------------ */

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const tabId = tab?.id;
  if (typeof tabId !== 'number') return;

  if (info.menuItemId === MENU_IDS.add) {
    const text = String(info.selectionText || '').trim();
    if (!text) return;
    void openCommentDialog(
      tabId,
      { url: info.pageUrl || '', title: tab?.title || '' },
      text,
    );
    return;
  }

  if (info.menuItemId === MENU_IDS.sync) {
    void refreshFromMenu(tabId);
    return;
  }

  if (info.menuItemId === MENU_IDS.options) {
    chrome.runtime.openOptionsPage();
  }
});

/**
 * Открывает диалог ввода комментария в верхнем фрейме вкладки, а если
 * content-скрипт недоступен — отдельное окно.
 * @param {number} tabId
 * @param {{url: string, title: string}} page
 * @param {string} text
 */
async function openCommentDialog(tabId, page, text) {
  const settings = await store.getSettings();
  const response = await sendToTopFrame(tabId, {
    type: 'cfc:open-dialog',
    payload: {
      text,
      hasSheet: Boolean(settings.spreadsheet?.id),
      sheetTitle: settings.spreadsheet?.title || '',
    },
  });

  if (!response?.shown) {
    openQuickWindow({
      text,
      pageUrl: page.url,
      pageTitle: page.title,
    });
  }
}

/**
 * @param {number} tabId
 */
async function refreshFromMenu(tabId) {
  try {
    await service.syncComments();
    await sendToTopFrame(tabId, {
      type: 'cfc:show-toast',
      kind: 'success',
      text: 'Комментарии обновлены из Google Таблицы',
    });
  } catch (error) {
    await sendToTopFrame(tabId, {
      type: 'cfc:show-toast',
      kind: 'error',
      text: toErrorMessage(error),
    });
  }
}

/* ------------------------------------------------------------------ */
/* Сообщения от страниц настроек, попапа и content-скриптов            */
/* ------------------------------------------------------------------ */

/**
 * Сохраняет выбранную таблицу и сразу подтягивает комментарии.
 * @param {{id: string, title: string, url: string}} spreadsheet
 * @returns {Promise<Array<object>>}
 */
async function applySpreadsheet(spreadsheet) {
  const current = await store.getSettings();
  await store.saveSettings({ ...current, spreadsheet });
  return service.syncComments();
}

const handlers = {
  'cfc:get-state': async () => {
    const [settings, comments, sync, authorized, email] = await Promise.all([
      store.getSettings(),
      store.getComments(),
      store.getSyncState(),
      google.checkAuthorization(),
      getProfileEmail(),
    ]);
    const [clientConfigured, auth] = await Promise.all([
      google.isClientConfigured(),
      google.getAuthDiagnostics(),
    ]);
    return {
      settings,
      comments,
      sync,
      authorized,
      email,
      clientConfigured,
      auth,
      oauth: settings.oauth,
    };
  },

  'cfc:set-oauth-settings': async (message) => {
    const webClientId = String(message?.webClientId || '').trim();
    if (webClientId && !/\.apps\.googleusercontent\.com$/.test(webClientId)) {
      throw new UserError(
        'client_id должен оканчиваться на .apps.googleusercontent.com — проверьте, что скопирован именно Client ID.',
        'bad-input',
      );
    }
    const settings = await store.getSettings();
    await store.saveSettings({ ...settings, oauth: { webClientId, signedOut: false } });
    await auth.clearCachedWebToken();
    return { settings: await store.getSettings() };
  },

  'cfc:auth-check': async () => {
    await google.requestTokenInteractive();
    const apis = await google.probeApis();
    return { authorized: true, apis };
  },

  'cfc:auth-login': async () => {
    await google.requestTokenInteractive();
    const settings = await store.getSettings();
    let comments = [];
    if (settings.spreadsheet?.id) {
      try {
        comments = await service.syncComments();
      } catch {
        /* пользователь увидит ошибку при следующей синхронизации */
      }
    }
    return { email: await getProfileEmail(), comments };
  },

  'cfc:auth-logout': async () => {
    await google.signOut();
    return {};
  },

  'cfc:list-spreadsheets': async (message) => {
    const items = await google.listSpreadsheets(message?.query || '');
    return { items };
  },

  'cfc:create-spreadsheet': async (message) => {
    const title = String(message?.title || '').trim() || DEFAULT_SPREADSHEET_TITLE;
    const spreadsheet = await google.createSpreadsheet(title);
    const comments = await applySpreadsheet(spreadsheet);
    return { spreadsheet, comments };
  },

  'cfc:select-spreadsheet': async (message) => {
    const id = google.parseSpreadsheetId(message?.input);
    if (!id) {
      throw new UserError(
        'Не удалось распознать ссылку на таблицу. Скопируйте ссылку вида https://docs.google.com/spreadsheets/d/…',
        'bad-input',
      );
    }
    const meta = await google.getSpreadsheetMeta(id);
    const spreadsheet = {
      id,
      title: meta?.properties?.title || id,
      url: meta?.spreadsheetUrl || google.spreadsheetsUrl(id),
    };
    const comments = await applySpreadsheet(spreadsheet);
    return { spreadsheet, comments };
  },

  'cfc:clear-spreadsheet': async () => {
    const settings = await store.getSettings();
    await store.saveSettings({ ...settings, spreadsheet: null });
    await store.saveComments([]);
    await store.saveSyncState({ at: null, error: null });
    return {};
  },

  'cfc:sync': async () => {
    const comments = await service.syncComments();
    return { comments };
  },

  'cfc:add-comment': async (message) => {
    const comments = await service.addComment({
      text: message?.text,
      comment: message?.comment,
      url: message?.url,
      title: message?.title,
    });
    return { comments };
  },

  'cfc:update-comment': async (message) => {
    const comments = await service.updateComment(String(message?.id || ''), {
      text: message?.text,
      comment: message?.comment,
    });
    return { comments };
  },

  'cfc:delete-comment': async (message) => {
    const comments = await service.deleteComment(String(message?.id || ''));
    return { comments };
  },

  'cfc:open-options': async () => {
    chrome.runtime.openOptionsPage();
    return {};
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message?.type;
  const handler = typeof type === 'string' ? handlers[type] : undefined;
  if (!handler) return undefined;

  Promise.resolve()
    .then(() => handler(message, sender))
    .then((result) => sendResponse({ ok: true, ...(result || {}) }))
    .catch((error) => {
      console.error(`[Flex Comments] ${type}:`, error);
      sendResponse({
        ok: false,
        error: toErrorMessage(error),
        code: toErrorCode(error),
      });
    });

  return true;
});

