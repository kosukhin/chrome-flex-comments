/**
 * Сборка релиза расширения.
 *
 * Результат в dist/:
 *   flex-comments-<version>/              распакованное расширение (Load unpacked)
 *   flex-comments-<version>.zip           один файл для установки / загрузки в Chrome Web Store
 *   flex-comments-<version>-install.sh    самораспаковывающийся установщик (Linux/macOS)
 *   SHA256SUMS                            контрольные суммы
 *
 * OAuth-клиент (тип «Web application») настраивается в самих настройках
 * расширения — client_id в манифест не запекается.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { extensionIdFromKey } from './extension-id.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const RUNTIME_ENTRIES = ['manifest.json', 'icons', 'src'];

const log = (message) => console.log(`→ ${message}`);

/**
 * Идентификатор расширения из публичного ключа в manifest.json: первые 16 байт
 * SHA-256 от DER-ключа, hex-цифры 0..f отображаются в a..p.
 */

/**
 * @param {string} dir
 * @param {string} [prefix]
 * @returns {Promise<string[]>} относительные пути файлов
 */
async function listFiles(dir, prefix = '') {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listFiles(path.join(dir, entry.name), relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

const manifest = JSON.parse(await fs.readFile(path.join(ROOT, 'manifest.json'), 'utf8'));
const version = manifest.version;
const extensionId = extensionIdFromKey(manifest.key);
const redirectUri = `https://${extensionId}.chromiumapp.org/`;

const distDir = path.join(ROOT, 'dist');
const stageDir = path.join(distDir, `flex-comments-${version}`);
const zipName = `flex-comments-${version}.zip`;
const zipPath = path.join(distDir, zipName);
const installerPath = path.join(distDir, `flex-comments-${version}-install.sh`);

log(`сборка Flex Comments ${version} (id: ${extensionId})`);

await fs.rm(distDir, { recursive: true, force: true });
await fs.mkdir(stageDir, { recursive: true });

for (const entry of RUNTIME_ENTRIES) {
  await fs.cp(path.join(ROOT, entry), path.join(stageDir, entry), { recursive: true });
}

await fs.writeFile(
  path.join(stageDir, 'manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8',
);

const installText = [
  `Flex Comments ${version}`,
  '='.repeat(60),
  '',
  'Установка',
  '1. Распакуйте архив в постоянную папку (например, ~/flex-comments).',
  '2. Откройте chrome://extensions и включите «Режим разработчика».',
  '3. Нажмите «Загрузить распакованное расширение» и выберите папку с manifest.json.',
  `4. ID расширения: ${extensionId}`,
  '5. Создайте OAuth-клиент типа «Web application» в Google Cloud Console,',
  `   добавьте redirect URI ${redirectUri}`,
  '   и впишите его Client ID в Настройках → «Диагностика подключения к Google».',
  '6. «Подключить Google» → «Выбрать таблицу».',
  '',
  'Как пользоваться: выделите текст на странице → правая кнопка → «Добавить комментарий».',
  'Подробная инструкция — README.md в репозитории.',
  '',
].join('\n');

await fs.writeFile(path.join(stageDir, 'INSTALL.txt'), installText, 'utf8');

log('упаковываем ZIP');
const files = await listFiles(stageDir);
execFileSync('zip', ['-X', '-9', '-q', zipPath, ...files], {
  cwd: stageDir,
  stdio: 'inherit',
  maxBuffer: 64 * 1024 * 1024,
});

const zipBuffer = await fs.readFile(zipPath);
const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');
log(`ZIP готов: ${path.relative(ROOT, zipPath)} (${sha256.slice(0, 16)}…)`);

/**
 * Самораспаковывающийся установщик: bash-скрипт + ZIP, дописанный после маркера.
 * @returns {string}
 */
function buildInstallerScript() {
  const clientNote = [
    'OAuth-клиент (тип «Web application») настраивается в самих настройках расширения.',
    `  Redirect URI: ${redirectUri}`,
  ].join('\n');

  return `#!/usr/bin/env bash
# Flex Comments ${version} — самораспаковывающийся установщик расширения.
# Запуск:  bash ${path.basename(installerPath)}
set -euo pipefail

VERSION="${version}"
EXTENSION_ID="${extensionId}"
EXPECTED_SHA256="${sha256}"
ARCHIVE_NAME="${zipName}"
INSTALL_DIR="\${CFC_INSTALL_DIR:-$HOME/.local/share/flex-comments/\${VERSION}}"

if [ -z "\${HOME:-}" ]; then
  echo "Не задана переменная HOME — укажите CFC_INSTALL_DIR вручную." >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

line="$(awk '/^__ARCHIVE_BELOW__$/{print NR + 1; exit}' "$0")"
if [ -z "\${line}" ]; then
  echo "Не удалось найти архив внутри установщика." >&2
  exit 1
fi
tail -n +"\${line}" "$0" > "$tmp/$ARCHIVE_NAME"

if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmp/$ARCHIVE_NAME" | cut -d' ' -f1)"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$tmp/$ARCHIVE_NAME" | cut -d' ' -f1)"
else
  actual=""
  echo "Внимание: нет sha256sum/shasum, контрольная сумма не проверена." >&2
fi

if [ -n "\${actual}" ] && [ "\${actual}" != "\${EXPECTED_SHA256}" ]; then
  echo "Контрольная сумма не совпала — файл повреждён, установка остановлена." >&2
  exit 1
fi

echo "Распаковываем Flex Comments \${VERSION} в \${INSTALL_DIR}"
mkdir -p "\${INSTALL_DIR}"
if command -v unzip >/dev/null 2>&1; then
  unzip -q -o "$tmp/$ARCHIVE_NAME" -d "\${INSTALL_DIR}"
elif command -v python3 >/dev/null 2>&1; then
  python3 - "$tmp/$ARCHIVE_NAME" "\${INSTALL_DIR}" <<'PY'
import sys
import zipfile

with zipfile.ZipFile(sys.argv[1]) as archive:
    archive.extractall(sys.argv[2])
PY
else
  echo "Нужен unzip или python3, чтобы распаковать архив." >&2
  exit 1
fi

if [ ! -f "\${INSTALL_DIR}/manifest.json" ]; then
  echo "После распаковки нет manifest.json — что-то пошло не так." >&2
  exit 1
fi

cat <<TEXT

Flex Comments \${VERSION} распакован в:
  \${INSTALL_DIR}

ID расширения: \${EXTENSION_ID}
  ${clientNote}

Осталось два шага:
  1. Откройте chrome://extensions, включите «Режим разработчика»,
     нажмите «Загрузить распакованное расширение» и выберите папку:
     \${INSTALL_DIR}
  2. Иконка расширения → «Настройки» → «Подключить Google» → «Выбрать таблицу».

TEXT

exit 0
`;
}


// Собираем самораспаковывающийся установщик: скрипт + маркер + ZIP.
const installerScript = buildInstallerScript();
const marker = '\n__ARCHIVE_BELOW__\n';
await fs.writeFile(
  installerPath,
  Buffer.concat([Buffer.from(installerScript + marker, 'utf8'), zipBuffer]),
);
await fs.chmod(installerPath, 0o755);

const installerSha = crypto
  .createHash('sha256')
  .update(await fs.readFile(installerPath))
  .digest('hex');

await fs.writeFile(
  path.join(distDir, 'SHA256SUMS'),
  [
    `${sha256}  ${zipName}`,
    `${installerSha}  ${path.basename(installerPath)}`,
    '',
  ].join('\n'),
  'utf8',
);

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} КБ`;

console.log('');
console.log('Готово. Артефакты в dist/:');
console.log(`  flex-comments-${version}/            распакованное расширение (Load unpacked)`);
console.log(`  ${zipName}          ${kb(zipBuffer.length)} — один файл для установки/Web Store`);
console.log(
  `  ${path.basename(installerPath)}  ${kb((await fs.stat(installerPath)).size)} — самораспаковывающийся установщик (Linux/macOS)`,
);
console.log('  SHA256SUMS                          контрольные суммы');
console.log('');
console.log(`ID расширения: ${extensionId}`);
console.log(`Redirect URI OAuth-клиента: ${redirectUri}`);
console.log('Client ID задаётся в настройках расширения (Диагностика подключения к Google).');
console.log('');
console.log('Проверить релиз в Chrome:');
console.log(`  npm run smoke -- --extension=dist/flex-comments-${version}`);

