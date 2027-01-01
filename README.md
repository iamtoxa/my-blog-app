# Перо

Личный контент-план: календарь на месяц, список публикаций, поиск, фильтры, банк идей. На телефоне нажмите на день, чтобы увидеть его записи. На компьютере идею можно перетащить в день календаря и подтвердить дату. Это планировщик, а не сервис автоматической публикации в соцсетях.

## Локальная разработка

Требуются Bun 1.5.0 и Node.js 24 для сборки Vite. В корне репозитория:

```sh
bun install --frozen-lockfile
bun run dev
```

Откройте http://localhost:3000. Серверы разработки слушают только loopback. Без `APP_PASSWORD` локальный вход свободный. Временный `MCP_TOKEN` печатается при старте, если вы не задали свой. При первом запуске создаётся `apps/api/dev.sqlite` с примерами на текущий месяц. Для чистого старта задайте `DEMO_DATA=false` **до создания файла**. Не используйте режим разработки на публичном сервере.

`bun run dev` запускает оба приложения через Turborepo. API следит за изменениями, фронтенд собирается перед запуском. После правок интерфейса выполните `bun run build --filter=@blog/web` и обновите вкладку. После правок BFF перезапустите `dev`.

## Docker Compose

Скопируйте `.env.example` в `.env` и заполните три секрета **разными** случайными значениями. Сгенерировать одно значение: `bun -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Не коммитьте `.env`.

| Переменная | Назначение |
| --- | --- |
| `PUBLIC_ORIGIN` | Адрес в браузере со схемой, без пути: `http://localhost:3000` локально, `https://blog.example.com` на сервере. Используется для проверки Origin и Secure-cookie. |
| `APP_PASSWORD` | Пароль владельца блога. В Docker обязателен. |
| `MCP_TOKEN` | Bearer-токен только для внешних MCP-клиентов. Даёт полный доступ к данным, включая удаление. |
| `API_SECRET` | Служебный секрет между BFF и API. Не передавайте его браузеру или MCP-клиенту. |
| `WEB_PORT` | Локальный порт хоста (по умолчанию 3000). При смене обновите `PUBLIC_ORIGIN`. |

```sh
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
docker compose ps
```

Базовый Compose не публикует порты хоста. Локальное дополнение открывает только `127.0.0.1:3000`. Начальная база пустая, данные разработки не копируются в контейнеры.

## Coolify

1. Подключите Git-репозиторий как **Docker Compose** с базовой директорией `/` и файлом `/docker-compose.yml`. Не подключайте локальное дополнение.
2. В Environment Variables задайте `APP_PASSWORD`, `API_SECRET`, `MCP_TOKEN` и `PUBLIC_ORIGIN=https://blog.example.com`. Значения нужны только при запуске, не как build arguments.
3. В Domains назначьте домен **только сервису `web`**, указав внутренний порт: `https://blog.example.com:3000`. Суффикс `:3000` указывает прокси Coolify на порт контейнера; в `PUBLIC_ORIGIN` и URL MCP он не нужен. Для `api` не настраивайте домен и проброс порта.
4. Настройте DNS и HTTPS, выполните Deploy. Проверьте `/health`, вход владельца, сохранение записи и доступ MCP. Если запись возвращает 403, сверьте `PUBLIC_ORIGIN` с фактическим адресом браузера.
5. Оставьте по одной реплике. SQLite хранится на именованном томе `blog-data` в `/data/blog.sqlite`. Настройте резервное копирование тома при остановленном API или через SQLite Online Backup. Не удаляйте том при повторном деплое (`down -v` уничтожит данные).

## Архитектура

- `apps/web`: мобильный React-интерфейс (Vite, SCSS Modules, Tailwind, React Query, Zustand) и сервер Bun. Браузер работает только с `/api/session` и `/api/items` своего origin. Сессии в памяти на 7 дней, cookie `HttpOnly`, `SameSite=Strict`, `Secure` на HTTPS. После перезапуска `web` потребуется войти заново. Лимит — 10 неудачных попыток в минуту на весь личный блог.
- `apps/web/server`: BFF проверяет сессию либо MCP-токен, проксирует только разрешённые пути и сам задаёт внутренний заголовок авторизации. Секреты не являются `VITE_*` и не попадают в клиентскую сборку.
- `apps/api`: приватный Bun + ElysiaJS API, SQLite и MCP SDK. Один слой данных для REST и MCP. `GET /health` каждого сервиса проверяет его доступность. В Compose `API_URL=http://api:4000`, `API_PORT=4000`, `WEB_PORT=3000` внутри сети, `DATABASE_PATH=/data/blog.sqlite`.
- `packages/shared`: типы записей и допустимые значения полей. Даты и время локальные без пересчёта часовых поясов. Идея — черновик без даты и времени. Перенос сохраняет идентификатор и заметки.

Приложения можно собирать отдельно: `bun run build --filter=@blog/api` и `bun run build --filter=@blog/web`. После сборки запуск из соответствующего каталога — `bun run start`. При запуске без Compose передайте нужные переменные окружения обоим процессам: API нужны `API_SECRET`, `API_PORT`, `DATABASE_PATH`; web — `PUBLIC_ORIGIN`, `APP_PASSWORD`, `MCP_TOKEN`, `API_SECRET`, `API_URL`, `WEB_PORT`.

## MCP

Подключите **Streamable HTTP** по `https://blog.example.com/mcp` или `http://localhost:3000/mcp`. Заголовок: `Authorization: Bearer <MCP_TOKEN>`. Используется stateless JSON-режим, без постоянного SSE-соединения. `GET /mcp` не является проверкой доступности: используется `POST`. Внешнему клиенту не нужны ни пароль блога, ни внутренний `API_SECRET`.

Пример конфигурации для клиента с поддержкой `url` и `headers` (подставьте токен через защищённые настройки своего клиента):

```json
{
  "mcpServers": {
    "pero": {
      "type": "http",
      "url": "https://blog.example.com/mcp",
      "headers": { "Authorization": "Bearer <MCP_TOKEN>" }
    }
  }
}
```

| Действие | Идеи | Публикации |
| --- | --- | --- |
| Список | `list_ideas` | `list_publications` |
| По ID | `get_idea` | `get_publication` |
| Создать | `create_idea` | `create_publication` |
| Изменить поля | `update_idea` | `update_publication` |
| Удалить | `delete_idea` | `delete_publication` |
| Перенести | `schedule_idea` | `unschedule_publication` |

Для `create_idea` передайте `title`, `channel` (`telegram`, `instagram`, `youtube`, `blog`, `vk`), необязательно `notes`. Для `create_publication` добавьте `date` (`YYYY-MM-DD`), опционально `time` (`HH:mm`) и `status` (`planned`, `draft`, `published`). Заголовок — до 140 символов, заметки — до 10 000. Изменения требуют `id` и хотя бы одно изменяемое поле. `schedule_idea` принимает `id`, `date` и опциональное `time`; `unschedule_publication` — только `id`. Записи обновляются в браузере при возврате на вкладку или каждые 30 секунд.

## Проверки

```sh
bun run check
bun run test
bun run build
bun run smoke
```

Для `smoke` нужен установленный Google Chrome и свободные локальные порты 39101 и 39102. Скрипт собирает проект, запускает оба сервера с временной БД в памяти, проверяет вход, ширины экрана и обмен данными между интерфейсом и MCP, затем останавливает процессы.
