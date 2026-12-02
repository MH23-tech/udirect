# udirect — Интеграция amoCRM + Синхронизация Яндекс Диск → Google Drive + Antigravity MCP

Модуль автоматизации для **Udirect Logistics**:
- `src/amocrm/client.js` — клиент amoCRM API v4 (аккаунт, воронки, этапы, кастомные поля, сделки, контакты, задачи, заметки, вебхуки);
- `src/amocrm/webhook.js` — парсер входящих вебхуков amoCRM (`application/x-www-form-urlencoded`);
- `src/server.js` — HTTP API и приёмник вебхуков (`POST /webhooks/amocrm`);
- `mcp/amocrm-server.js` — MCP-сервер для Antigravity (18 инструментов);
- `scripts/sync-amocrm-to-gdrive.js` — инкрементальный перенос файлов сделок из Яндекс Диска в Google Drive + безопасная заметка со ссылкой в amoCRM;
- `scripts/rclone-sync.sh` + `sync/rclone-filters.txt` — полная синхронизация папок Яндекс Диска в Google Drive через `rclone copy`.

## Быстрый старт

1. Скопируйте `.env.example` в `.env` и заполните:
   ```env
   AMO_SUBDOMAIN=ваш-поддомен
   AMO_DOMAIN=amocrm.ru
   AMO_ACCESS_TOKEN=ваш-долгосрочный-токен
   ```
2. Проверьте подключение к amoCRM:
   ```bash
   npm run test:amocrm
   ```
3. Запустите HTTP-сервер и приёмник вебхуков:
   ```bash
   npm start
   ```

## Перенос и синхронизация Яндекс Диск → Google Drive

### 1. По сделкам amoCRM (с привязкой ссылок в заметку сделки)
```bash
# Предварительный просмотр (ничего не меняет)
npm run sync:dry -- --limit=10

# Пилотный перенос на 5 сделках
npm run sync:apply -- --limit=5

# Полная инкрементальная синхронизация (повторные запуски копируют только новые файлы)
npm run sync:apply

# Только документы (без видео) или по конкретной воронке
npm run sync:apply -- --docs-only --pipeline=8169506
```

### 2. Полные папки Яндекс Диска через `rclone`
1. Один раз настройте remotes `yandex` и `gdrive` командой `rclone config`.
2. При необходимости добавьте нужные папки в `sync/rclone-filters.txt`.
3. Запустите:
   ```bash
   npm run sync:rclone:dry    # проверка без копирования
   npm run sync:rclone:apply  # реальная инкрементальная синхронизация
   ```

## Подключение MCP к Antigravity

Добавьте в `~/.gemini/config/mcp_config.json`:
```json
{
  "mcpServers": {
    "amocrm": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/полный/путь/к/udirect/mcp/amocrm-server.js"]
    }
  }
}
```
