# udirect — Интеграция amoCRM + Синхронизация данных + Радар логиста

Модуль автоматизации для **Udirect Logistics**:
- `src/amocrm/client.js` — клиент amoCRM API v4 (аккаунт, воронки, этапы, кастомные поля, сделки, контакты, задачи, заметки, вебхуки);
- `src/amocrm/webhook.js` — парсер входящих вебхуков amoCRM (`application/x-www-form-urlencoded`);
- `src/server.js` — HTTP API и приёмник вебхуков (`POST /webhooks/amocrm`);
- `mcp/amocrm-server.js` — MCP-сервер для Antigravity (18 инструментов);
- `scripts/sync-amocrm-to-gdrive.js` — инкрементальный перенос файлов сделок из Яндекс Диска в Google Drive (`Udirect_amoCRM`) + заметка со ссылкой в amoCRM;
- `scripts/sync-sources-to-gdrive.js` — инкрементальная выгрузка локальных `.md` архивов (`amocrm`, `telegram-udirect`, `whatsapp-udirect`, `Reports`) в закрытую папку Google Drive (`Udirect_Data`) для совместной работы команды;
- `scripts/audit-udirect.js` — радар логиста и бухгалтерии (сверка активных сделок с чатами, дебиторка без сумм, просроченные задачи, упоминания оплат, карта рутины);
- `scripts/rclone-sync.sh` + `sync/rclone-filters.txt` — синхронизация папок Яндекс Диска в Google Drive через `rclone copy`.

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

## Радар логиста и синхронизация общего датасета (`Udirect_Data`)

```bash
# Сформировать свежий аудит-отчёт в data/reports/udirect-radar-latest.md
npm run audit:udirect

# Проверить, какие файлы изменились в 10_Sources (без загрузки)
npm run sync:sources:dry

# Загрузить / обновить изменившиеся файлы в Google Drive (Udirect_Data)
npm run sync:sources

# Анализ открытых документов WeChat (дубликаты, Excel, инвойсы, СТ1, номера фур)
npm run audit:wechat

# Проверка / загрузка уникальных документов WeChat в Udirect_Data/wechat-files
npm run sync:wechat:dry
npm run sync:wechat
```

## Перенос файлов сделок Яндекс Диск → Google Drive (`Udirect_amoCRM`)

```bash
npm run sync:dry -- --limit=10     # предварительный просмотр
npm run sync:apply -- --limit=5    # пилотный перенос на 5 сделках
npm run sync:apply                 # полная инкрементальная синхронизация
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
