/**
 * Ошибки, текст которых можно показывать пользователю без дополнительной
 * обработки, и утилиты для их нормализации.
 */

export class UserError extends Error {
  /**
   * @param {string} message текст для пользователя
   * @param {string} code машинный код ошибки ('no-sheet', 'auth', 'api', ...)
   */
  constructor(message, code = 'error') {
    super(message);
    this.name = 'UserError';
    this.code = code;
  }
}

/**
 * Приводит любую ошибку к сообщению на русском языке.
 * @param {unknown} error
 * @returns {string}
 */
export function toErrorMessage(error) {
  if (error instanceof UserError) return error.message;
  if (error instanceof Error) {
    const message = error.message || '';
    if (/Failed to fetch|NetworkError|net::/i.test(message)) {
      return 'Нет связи с Google. Проверьте подключение к интернету и повторите попытку.';
    }
    return message || 'Неизвестная ошибка.';
  }
  return String(error || 'Неизвестная ошибка.');
}

/**
 * @param {unknown} error
 * @returns {string}
 */
export function toErrorCode(error) {
  if (error && typeof error === 'object' && typeof error.code === 'string') {
    return error.code;
  }
  return 'error';
}
