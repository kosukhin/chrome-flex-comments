/**
 * Бизнес-логика комментариев: синхронизация с Google Таблицей, добавление и
 * удаление записей. Кеш комментариев в chrome.storage.local — источник данных
 * для content-скриптов.
 */

import * as google from './google.js';
import * as store from './store.js';
import { UserError } from './errors.js';

/**
 * @typedef {Object} CommentRecord
 * @property {string} id
 * @property {string} text выделенный текст
 * @property {string} comment комментарий
 * @property {string} url страница, где добавлен комментарий
 * @property {string} title заголовок страницы
 * @property {string} createdAt ISO-дата
 * @property {number} [row] номер строки в таблице (для удаления)
 */

/**
 * Перечитывает комментарии из выбранной таблицы и обновляет кеш.
 * @returns {Promise<CommentRecord[]>}
 */
export async function syncComments() {
  const settings = await store.getSettings();
  const spreadsheet = settings.spreadsheet;

  if (!spreadsheet?.id) {
    await store.saveComments([]);
    await store.saveSyncState({ at: Date.now(), error: null });
    return [];
  }

  try {
    await google.ensureCommentsSheet(spreadsheet.id);
    const comments = await google.readComments(spreadsheet.id);
    await store.saveComments(comments);
    await store.saveSyncState({ at: Date.now(), error: null });
    return comments;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await store.saveSyncState({ at: Date.now(), error: message });
    throw error;
  }
}

/**
 * Добавляет комментарий к выделенному тексту и перечитывает таблицу.
 * @param {{text: string, comment: string, url?: string, title?: string}} input
 * @returns {Promise<CommentRecord[]>}
 */
export async function addComment(input) {
  const text = String(input?.text || '').trim();
  const comment = String(input?.comment || '').trim();

  if (!text) throw new UserError('Не выделен текст для комментария.', 'no-text');
  if (!comment) throw new UserError('Введите текст комментария.', 'empty-comment');

  const settings = await store.getSettings();
  if (!settings.spreadsheet?.id) {
    throw new UserError(
      'Сначала выберите Google Таблицу для хранения комментариев: Настройки → Выбрать таблицу.',
      'no-sheet',
    );
  }

  await google.ensureCommentsSheet(settings.spreadsheet.id);
  await google.appendComment(settings.spreadsheet.id, {
    id: createId(),
    text,
    comment,
    url: String(input?.url || ''),
    title: String(input?.title || ''),
    createdAt: new Date().toISOString(),
  });

  return syncComments();
}

/**
 * Изменяет слово и/или комментарий существующей записи и перечитывает таблицу.
 * @param {string} id
 * @param {{text: string, comment: string}} input
 * @returns {Promise<CommentRecord[]>}
 */
export async function updateComment(id, input) {
  const targetId = String(id || '');
  const text = String(input?.text || '').trim();
  const comment = String(input?.comment || '').trim();

  if (!targetId) throw new UserError('Комментарий не найден — обновите список.', 'not-found');
  if (!text) throw new UserError('Введите слово или фразу.', 'no-text');
  if (!comment) throw new UserError('Введите текст комментария.', 'empty-comment');

  const settings = await store.getSettings();
  if (!settings.spreadsheet?.id) {
    throw new UserError(
      'Сначала выберите Google Таблицу для хранения комментариев: Настройки → Выбрать таблицу.',
      'no-sheet',
    );
  }
  const comments = await store.getComments();
  const target = comments.find((item) => item.id === targetId);
  if (!target) throw new UserError('Комментарий не найден — обновите список.', 'not-found');
  if (typeof target.row !== 'number') {
    throw new UserError('Не удалось определить строку комментария в таблице.', 'row');
  }

  await google.ensureCommentsSheet(settings.spreadsheet.id);
  await google.updateCommentRow(settings.spreadsheet.id, target.row, {
    id: target.id,
    text,
    comment,
    url: target.url || '',
    title: target.title || '',
    createdAt: target.createdAt || '',
  });

  return syncComments();
}

/**
 * Удаляет комментарий из таблицы.
 * @param {string} id
 * @returns {Promise<CommentRecord[]>}
 */
export async function deleteComment(id) {
  const settings = await store.getSettings();
  if (!settings.spreadsheet?.id) {
    throw new UserError('Google Таблица не выбрана.', 'no-sheet');
  }
  const comments = await store.getComments();
  const target = comments.find((item) => item.id === id);
  if (!target) throw new UserError('Комментарий не найден — обновите список.', 'not-found');
  if (typeof target.row !== 'number') {
    throw new UserError('Не удалось определить строку комментария в таблице.', 'row');
  }
  await google.deleteCommentRow(settings.spreadsheet.id, target.row);
  return syncComments();
}

/**
 * @returns {string}
 */
function createId() {
  try {
    return crypto.randomUUID();
  } catch {
    return `c-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  }
}
