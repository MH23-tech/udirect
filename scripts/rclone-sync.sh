#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
FILTERS_FILE="$PROJECT_ROOT/sync/rclone-filters.txt"

YANDEX_REMOTE="${RCLONE_YANDEX_REMOTE:-yandex:}"
GDRIVE_REMOTE="${RCLONE_GDRIVE_REMOTE:-gdrive:Udirect_YandexDisk_Archive}"

MODE="--dry-run"
EXTRA_ARGS=()
for arg in "$@"; do
  if [[ "$arg" == "--apply" ]]; then
    MODE=""
  elif [[ "$arg" == "--dry-run" ]]; then
    MODE="--dry-run"
  else
    EXTRA_ARGS+=("$arg")
  fi
done

if ! command -v rclone >/dev/null 2>&1; then
  echo "❌ rclone не установлен. Установите: brew install rclone"
  exit 1
fi

if ! rclone listremotes | grep -q "^${YANDEX_REMOTE}$"; then
  echo "❌ Remote '${YANDEX_REMOTE}' не настроен в rclone."
  echo "   Настройте 1 раз командой: rclone config (создайте remote 'yandex' типа 'yandex')"
  exit 1
fi

if ! rclone listremotes | grep -q "^${GDRIVE_REMOTE%%:*}:$"; then
  echo "❌ Remote '${GDRIVE_REMOTE%%:*}:' не настроен в rclone."
  echo "   Настройте 1 раз командой: rclone config (создайте remote 'gdrive' типа 'drive')"
  exit 1
fi

echo "📦 Источник: $YANDEX_REMOTE"
echo "☁️  Назначение: $GDRIVE_REMOTE"
echo "🔎 Режим: ${MODE:-APPLY (реальное копирование)}"

rclone copy "$YANDEX_REMOTE" "$GDRIVE_REMOTE" \
  --filter-from "$FILTERS_FILE" \
  --transfers 4 \
  --checkers 8 \
  --retries 3 \
  --low-level-retries 10 \
  --stats 10s \
  --stats-one-line \
  -v \
  ${MODE:+$MODE} \
  "${EXTRA_ARGS[@]}"
