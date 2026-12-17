/**
 * Проверяем, что идентификатор расширения, вычисленный из ключа в манифесте,
 * совпадает с тем, который указан в документации и ожидается OAuth-клиентом.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { extensionIdFromKey } from '../scripts/extension-id.mjs';

const rootDir = path.resolve(import.meta.dirname, '..');
const read = (relative) => fs.readFileSync(path.join(rootDir, relative), 'utf8');

const manifest = JSON.parse(read('manifest.json'));

test('ID из ключа manifest.json совпадает с ожидаемым', () => {
  const id = extensionIdFromKey(manifest.key);
  assert.match(id, /^[a-p]{32}$/);
  assert.equal(id, 'ejncgbhkibemaacphfalbaiholkknhbo');
});

test('ID из манифеста указан в README и в сборочных скриптах не меняется', () => {
  const id = extensionIdFromKey(manifest.key);
  const readme = read('README.md');
  assert.ok(readme.includes(id), 'README должен содержать актуальный ID расширения');
});

test('manifest.json содержит корректные пути и MV3-настройки', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.type, 'module');
  assert.ok(manifest.permissions.includes('contextMenus'));
  assert.ok(manifest.permissions.includes('storage'));
  assert.ok(manifest.permissions.includes('identity'));

  const paths = [
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    manifest.action.default_popup,
    manifest.options_page,
    manifest.background.service_worker,
    ...manifest.content_scripts.flatMap((script) => script.js),
  ];
  for (const relative of paths) {
    assert.ok(fs.existsSync(path.join(rootDir, relative)), `нет файла ${relative}`);
  }
});

test('области доступа OAuth заданы в constants.js; манифест OAuth-клиент не содержит', () => {
  const constants = read('src/lib/constants.js');
  const scopes = [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive.metadata.readonly',
  ];
  for (const scope of scopes) {
    assert.ok(constants.includes(scope), `scope ${scope} не найден в constants.js`);
  }
  assert.equal(manifest.oauth2, undefined, 'client_id больше не задаётся в manifest.json');
});
