/**
 * Работа с Google OAuth, Google Таблицами (Sheets API) и Google Диском
 * (Drive API). Все запросы выполняются из service worker, где живёт токен.
 */

import {
  DRIVE_API,
  SHEET_HEADER,
  SHEET_TAB_NAME,
  SHEETS_API,
} from './constants.js';
import { UserError } from './errors.js';
import * as auth from './auth.js';

/* ------------------------------------------------------------------ */
/* OAuth (см. src/lib/auth.js)                                         */
/* ------------------------------------------------------------------ */

/**
 * Проверяет, что в настройках указан client_id OAuth-клиента «Web application».
 * @returns {Promise<boolean>}
 */
export function isClientConfigured() {
  return auth.isClientConfigured();
}

/**
 * Запрашивает токен с показом окна согласия (кнопка «Подключить Google»).
 * @returns {Promise<string>}
 */
export function requestTokenInteractive() {
  return auth.getAccessToken({ interactive: true });
}

/**
 * Проверяет, есть ли уже действующий доступ (без показа окон).
 * @returns {Promise<boolean>}
 */
export function checkAuthorization() {
  return auth.hasAccess();
}

/**
 * Отзывает кешированные токены — расширение «забывает» аккаунт.
 * @returns {Promise<void>}
 */
export function signOut() {
  return auth.signOutAll();
}

/**
 * Диагностика для страницы настроек.
 * @returns {Promise<object>}
 */
export function getAuthDiagnostics() {
  return auth.getAuthDiagnostics();
}


/* ------------------------------------------------------------------ */
/* Низкоуровневые запросы                                              */
/* ------------------------------------------------------------------ */

/**
 * @param {number} status
 * @param {any} payload
 * @returns {UserError}
 */
function mapApiError(status, payload) {
  const message = String(payload?.error?.message || '');
  if (status === 401) {
    return new UserError(
      'Google не принял токен доступа. Войдите в аккаунт заново в настройках расширения.',
      'auth',
    );
  }
  if (status === 403) {
    if (/has not been used in project|accessNotConfigured|is disabled|SERVICE_DISABLED/i.test(message)) {
      const projectMatch = message.match(/project\s+(\d+)/i);
      const project = projectMatch ? projectMatch[1] : '';
      const isDrive = /drive/i.test(message);
      const apiName = isDrive ? 'Google Drive API' : /sheets/i.test(message) ? 'Google Sheets API' : 'Нужный Google API';
      const libraryUrl = isDrive
        ? 'https://console.cloud.google.com/apis/library/drive.googleapis.com'
        : 'https://console.cloud.google.com/apis/library/sheets.googleapis.com';
      const detailsLink =
        payload?.error?.details?.find?.((detail) => Array.isArray(detail?.links) && detail.links.length)
          ?.links?.[0]?.url || '';

      return new UserError(
        [
          `${apiName} отключён в вашем проекте Google Cloud.`,
          `Прямая ссылка: ${libraryUrl}${project ? `?project=${project}` : ''}`,
          detailsLink ? `Ссылка из ответа Google: ${detailsLink}` : '',
          'Нажмите «Включить» (Enable), подождите минуту и повторите попытку.',
          'Важно: сверху в консоли должен быть выбран тот же проект, где создан OAuth-клиент.',
        ]
          .filter(Boolean)
          .join('\n'),
        'api-disabled',
      );
    }
    if (/insufficient|scope/i.test(message)) {
      return new UserError(
        'Недостаточно прав доступа. Выйдите из аккаунта и подключите Google заново, чтобы выдать нужные разрешения.',
        'scope',
      );
    }
    return new UserError(
      `Google запретил доступ: ${message || 'нет прав на эту таблицу'}.`,
      'forbidden',
    );
  }
  if (status === 404) {
    return new UserError(
      'Таблица или лист не найдены. Проверьте, что таблица существует и у аккаунта есть к ней доступ.',
      'not-found',
    );
  }
  if (status === 429) {
    return new UserError(
      'Google временно ограничил количество запросов. Повторите попытку через минуту.',
      'rate-limit',
    );
  }
  return new UserError(
    `Ошибка Google API (${status})${message ? `: ${message}` : '.'}`,
    'api',
  );
}

/**
 * Выполняет авторизованный запрос к Google API с одной повторной попыткой
 * при истёкшем токене.
 * @param {string} url
 * @param {{method?: string, body?: string}} [options]
 * @returns {Promise<any>}
 */
async function apiRequest(url, options = {}) {
  const { method = 'GET', body } = options;
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let token = await auth.getAccessToken({ interactive: false });
  let response = await fetch(url, {
    method,
    headers: { ...headers, Authorization: `Bearer ${token}` },
    body,
  });

  if (response.status === 401) {
    await auth.invalidateToken(token);
    token = await auth.getAccessToken({ interactive: false });
    response = await fetch(url, {
      method,
      headers: { ...headers, Authorization: `Bearer ${token}` },
      body,
    });
  }

  if (!response.ok) {
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      /* тело ответа не JSON — обойдёмся статусом */
    }
    throw mapApiError(response.status, payload);
  }

  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

/* ------------------------------------------------------------------ */
/* Google Диск                                                         */
/* ------------------------------------------------------------------ */

/**
 * Ищет таблицы на Google Диске.
 * @param {string} [query] подстрока названия
 * @returns {Promise<Array<{id: string, name: string, modifiedTime?: string, webViewLink?: string}>>}
 */
export async function listSpreadsheets(query = '') {
  const conditions = [
    "mimeType='application/vnd.google-apps.spreadsheet'",
    'trashed=false',
  ];
  const name = String(query || '').trim();
  if (name) {
    conditions.push(`name contains '${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`);
  }
  const params = new URLSearchParams({
    q: conditions.join(' and '),
    orderBy: 'modifiedTime desc',
    pageSize: '50',
    fields: 'files(id,name,modifiedTime,webViewLink)',
  });
  const data = await apiRequest(`${DRIVE_API}?${params.toString()}`);
  return Array.isArray(data?.files) ? data.files : [];
}

/**
 * Проверяет, включены ли Sheets API и Drive API в проекте пользователя.
 * Запросы заведомо безопасные: только чтение несуществующего объекта и список файлов.
 * @returns {Promise<{sheets: 'ok'|'disabled'|'error', drive: 'ok'|'disabled'|'error',
 *   sheetsError?: string, driveError?: string}>}
 */
export async function probeApis() {
  const result = { sheets: 'error', drive: 'error' };

  try {
    await apiRequest(`${DRIVE_API}?pageSize=1&fields=files(id)`);
    result.drive = 'ok';
  } catch (error) {
    result.drive = error?.code === 'api-disabled' ? 'disabled' : 'error';
    if (result.drive !== 'ok') result.driveError = error?.message || String(error);
  }

  try {
    // Несуществующая таблица: 404/400 значит «API включён и токен принят»,
    // 403 SERVICE_DISABLED — API не включён в проекте.
    await apiRequest(`${SHEETS_API}/${'0'.repeat(44)}?fields=properties.title`);
    result.sheets = 'ok';
  } catch (error) {
    if (error?.code === 'api-disabled') result.sheets = 'disabled';
    else if (error?.code === 'auth' || error?.code === 'no-client') result.sheets = 'error';
    else result.sheets = 'ok';
    if (result.sheets !== 'ok') result.sheetsError = error?.message || String(error);
  }

  return result;
}

/**
 * @param {string} id
 * @returns {string}
 */
export function spreadsheetsUrl(id) {
  return `https://docs.google.com/spreadsheets/d/${id}/edit`;
}

/**
 * Создаёт новую таблицу с листом комментариев.
 * @param {string} title
 * @returns {Promise<{id: string, title: string, url: string}>}
 */
export async function createSpreadsheet(title) {
  const data = await apiRequest(SHEETS_API, {
    method: 'POST',
    body: JSON.stringify({
      properties: { title },
      sheets: [{ properties: { title: SHEET_TAB_NAME } }],
    }),
  });
  const id = data?.spreadsheetId;
  if (!id) throw new UserError('Google не вернул идентификатор созданной таблицы.', 'api');
  return {
    id,
    title: data?.properties?.title || title,
    url: data?.spreadsheetUrl || spreadsheetsUrl(id),
  };
}

/**
 * Метаданные таблицы: название, ссылка, список листов.
 * @param {string} spreadsheetId
 * @returns {Promise<any>}
 */
export async function getSpreadsheetMeta(spreadsheetId) {
  const params = new URLSearchParams({
    fields: 'properties.title,spreadsheetUrl,sheets.properties(sheetId,title,index)',
  });
  return apiRequest(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}?${params.toString()}`);
}

/**
 * Приводит ссылку на таблицу или «сырой» идентификатор к идентификатору.
 * @param {string} input
 * @returns {string|null}
 */
export function parseSpreadsheetId(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const fromUrl = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (fromUrl) return fromUrl[1];
  const fromQuery = raw.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (fromQuery) return fromQuery[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(raw)) return raw;
  return null;
}


/* ------------------------------------------------------------------ */
/* Google Таблицы                                                      */
/* ------------------------------------------------------------------ */

/**
 * @param {string} spreadsheetId
 * @param {string} range A1-нотация, например "Comments!A1:F1"
 * @returns {Promise<string[][]>}
 */
async function getValues(spreadsheetId, range) {
  const params = new URLSearchParams({ majorDimension: 'ROWS' });
  const data = await apiRequest(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?${params.toString()}`,
  );
  return Array.isArray(data?.values) ? data.values : [];
}

/**
 * @param {string} spreadsheetId
 * @param {string} range
 * @param {Array<Array<string>>} values
 * @returns {Promise<void>}
 */
async function updateValues(spreadsheetId, range, values) {
  const params = new URLSearchParams({ valueInputOption: 'RAW' });
  await apiRequest(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?${params.toString()}`,
    { method: 'PUT', body: JSON.stringify({ values, majorDimension: 'ROWS' }) },
  );
}

/**
 * Гарантирует, что в таблице есть лист комментариев с шапкой.
 * @param {string} spreadsheetId
 * @returns {Promise<{spreadsheetId: string, title: string, url: string, sheetId: number|null}>}
 */
export async function ensureCommentsSheet(spreadsheetId) {
  let meta = await getSpreadsheetMeta(spreadsheetId);
  let sheet = (meta?.sheets || []).find(
    (item) => item?.properties?.title === SHEET_TAB_NAME,
  );

  if (!sheet) {
    await apiRequest(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({
        requests: [{ addSheet: { properties: { title: SHEET_TAB_NAME } } }],
      }),
    });
    meta = await getSpreadsheetMeta(spreadsheetId);
    sheet = (meta?.sheets || []).find(
      (item) => item?.properties?.title === SHEET_TAB_NAME,
    );
  }

  const headerRows = await getValues(spreadsheetId, `${SHEET_TAB_NAME}!A1:F1`);
  const header = headerRows[0] || [];
  const isEmptyHeader = SHEET_HEADER.every(
    (_name, index) => String(header[index] ?? '').trim() === '',
  );
  if (isEmptyHeader) {
    await updateValues(spreadsheetId, `${SHEET_TAB_NAME}!A1:F1`, [SHEET_HEADER]);
  }

  return {
    spreadsheetId,
    title: meta?.properties?.title || spreadsheetId,
    url: meta?.spreadsheetUrl || spreadsheetsUrl(spreadsheetId),
    sheetId: typeof sheet?.properties?.sheetId === 'number' ? sheet.properties.sheetId : null,
  };
}

/**
 * Читает комментарии из листа.
 * @param {string} spreadsheetId
 * @returns {Promise<Array<{id: string, text: string, comment: string, url: string, title: string, createdAt: string, row: number}>>}
 */
export async function readComments(spreadsheetId) {
  const rows = await getValues(spreadsheetId, `${SHEET_TAB_NAME}!A2:F`);
  const comments = [];
  rows.forEach((row, index) => {
    const cell = (position) => String(row?.[position] ?? '').trim();
    const text = cell(1);
    const comment = cell(2);
    if (!text || !comment) return;
    comments.push({
      id: cell(0) || `row-${index + 2}`,
      text,
      comment,
      url: cell(3),
      title: cell(4),
      createdAt: cell(5),
      row: index + 2,
    });
  });
  return comments;
}

/**
 * Добавляет строку с комментарием в конец листа.
 * @param {string} spreadsheetId
 * @param {{id: string, text: string, comment: string, url: string, title: string, createdAt: string}} comment
 * @returns {Promise<void>}
 */
export async function appendComment(spreadsheetId, comment) {
  const params = new URLSearchParams({
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
  });
  const row = SHEET_HEADER.map((key) => String(comment?.[key] ?? ''));
  await apiRequest(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${SHEET_TAB_NAME}!A:F`)}:append?${params.toString()}`,
    { method: 'POST', body: JSON.stringify({ values: [row], majorDimension: 'ROWS' }) },
  );
}

/**
 * Обновляет строку комментария на листе.
 * @param {string} spreadsheetId
 * @param {number} rowNumber номер строки в таблице (нумерация с 1, шапка — строка 1)
 * @param {{id: string, text: string, comment: string, url: string, title: string, createdAt: string}} comment
 * @returns {Promise<void>}
 */
export async function updateCommentRow(spreadsheetId, rowNumber, comment) {
  if (!Number.isInteger(rowNumber) || rowNumber < 2) {
    throw new UserError('Не удалось определить строку комментария в таблице.', 'row');
  }
  const row = SHEET_HEADER.map((key) => String(comment?.[key] ?? ''));
  await updateValues(
    spreadsheetId,
    `${SHEET_TAB_NAME}!A${rowNumber}:F${rowNumber}`,
    [row],
  );
}

/**
 * Удаляет строку комментария с листа.
 * @param {string} spreadsheetId
 * @param {number} rowNumber номер строки в таблице (нумерация с 1, шапка — строка 1)
 * @returns {Promise<void>}
 */
export async function deleteCommentRow(spreadsheetId, rowNumber) {
  if (!Number.isInteger(rowNumber) || rowNumber < 2) {
    throw new UserError('Не удалось определить строку комментария в таблице.', 'row');
  }
  const meta = await getSpreadsheetMeta(spreadsheetId);
  const sheet = (meta?.sheets || []).find(
    (item) => item?.properties?.title === SHEET_TAB_NAME,
  );
  const sheetId = sheet?.properties?.sheetId;
  if (typeof sheetId !== 'number') {
    throw new UserError('Лист «Comments» не найден в таблице.', 'sheet');
  }
  await apiRequest(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId,
              dimension: 'ROWS',
              startIndex: rowNumber - 1,
              endIndex: rowNumber,
            },
          },
        },
      ],
    }),
  });
}

