#!/usr/bin/env bash
# Проверка синтаксиса всех JS-файлов расширения и manifest.json.
set -euo pipefail

cd "$(dirname "$0")/.."

echo "== manifest.json =="
python3 -m json.tool manifest.json > /dev/null
echo "OK manifest.json"

echo "== content-скрипты (классические) =="
for file in src/content/match.js src/content/highlight.js src/content/content.js; do
  node --check "$file"
  echo "OK $file"
done

echo "== ES-модули =="
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
for file in \
  src/background.js \
  src/lib/constants.js \
  src/lib/errors.js \
  src/lib/auth.js \
  src/lib/google.js \
  src/lib/store.js \
  src/lib/comments-service.js \
  src/options/options.js \
  src/popup/popup.js \
  src/quick/quick.js \
  scripts/smoke-chrome.mjs \
  scripts/build.mjs \
  scripts/extension-id.mjs; do
  target="$tmp_dir/$(echo "$file" | tr '/' '_').mjs"
  cp "$file" "$target"
  node --check "$target"
  echo "OK $file"
done

echo "Все проверки синтаксиса пройдены."
