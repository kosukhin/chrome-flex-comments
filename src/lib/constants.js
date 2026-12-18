/**
 * Общие константы расширения.
 *
 * ВАЖНО: content-скрипты не могут использовать ES-модули, поэтому ключ
 * хранилища продублирован в src/content/content.js (константа STORAGE_KEY).
 * При изменении значения здесь его нужно поменять и там.
 */

export const STORAGE_KEYS = {
  settings: 'cfc_settings',
  comments: 'cfc_comments',
  sync: 'cfc_sync',
  authToken: 'cfc_auth_token',
};

/** Заглушка client_id в manifest.json (до настройки OAuth-клиента). */
export const CLIENT_ID_PLACEHOLDER = 'YOUR_CLIENT_ID';

/** Имя листа внутри Google Таблицы, которым управляет расширение. */
export const SHEET_TAB_NAME = 'Comments';

/** Порядок колонок на листе. */
export const SHEET_HEADER = ['id', 'text', 'comment', 'url', 'title', 'createdAt'];

/** Название таблицы по умолчанию при создании новой. */
export const DEFAULT_SPREADSHEET_TITLE = 'Flex Comments';

/** Идентификаторы пунктов контекстного меню. */
export const MENU_IDS = {
  add: 'cfc-add-comment',
  sync: 'cfc-sync-comments',
  options: 'cfc-open-options',
};

/**
 * Области доступа OAuth для Web-клиента. Единый источник правды: передаются в
 * URL авторизации launchWebAuthFlow (манифест OAuth-клиент больше не содержит).
 * spreadsheets — чтение и запись значений таблиц;
 * drive.metadata.readonly — поиск таблиц на Google Диске.
 */
export const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
];

export const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
export const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
