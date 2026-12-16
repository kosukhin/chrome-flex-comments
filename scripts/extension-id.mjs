/**
 * Вычисление идентификатора расширения из публичного ключа manifest.json.
 *
 * Chrome берёт SHA-256 от DER-ключа, первые 16 байт (32 hex-цифры) и отображает
 * каждую hex-цифру 0..f в букву a..p.
 */

import crypto from 'node:crypto';

/**
 * @param {string} keyBase64 содержимое manifest.json -> key
 * @returns {string} 32 символа a..p
 */
export function extensionIdFromKey(keyBase64) {
  if (!keyBase64) throw new Error('Не передан ключ расширения');
  const digest = crypto
    .createHash('sha256')
    .update(Buffer.from(String(keyBase64), 'base64'))
    .digest('hex');
  return digest
    .slice(0, 32)
    .split('')
    .map((char) => String.fromCharCode(97 + Number.parseInt(char, 16)))
    .join('');
}
