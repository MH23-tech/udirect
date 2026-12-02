# udirect — Интеграция amoCRM + Antigravity MCP

Модуль интеграции с **amoCRM API v4** (`*.amocrm.ru`):
- `src/amocrm/client.js` — клиент API v4 (аккаунт, воронки, этапы, кастомные поля, сделки, контакты, задачи, заметки, вебхуки);
- `src/amocrm/webhook.js` — парсер входящих вебхуков amoCRM (`application/x-www-form-urlencoded`);
- `src/server.js` — HTTP API и приёмник вебхуков (`POST /webhooks/amocrm`);
- `mcp/amocrm-server.js` — MCP-сервер для Antigravity (18 инструментов).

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
