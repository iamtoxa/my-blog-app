# Контракты «Перо» V2

Один доменный обработчик на операцию. MCP: stateless Streamable HTTP, `POST /mcp` на публичном HTTPS-адресе **web**, `Content-Type: application/json`, `Accept: application/json, text/event-stream`. Используйте стандартную инициализацию MCP, затем `tools/list` и `tools/call`. Нет отдельного входа V2. Старые 12 методов доступны по прежнему адресу. [Инструкции по обновлению на Coolify](../README.md#обновление-существующего-coolify).

## Авторизация и Site

- Сессия владельца (`HttpOnly`) — веб-интерфейс и полный REST. Для записи браузером требуются `Origin` из `PUBLIC_ORIGIN` и `X-Pero: 1`. Полный `MCP_TOKEN` — только `/mcp`, права владельца. Сохраните его для старого клиента до согласованного перехода.
- `MCP_PRODUCER_TOKEN` — только `/mcp`; `API_TOKEN` — только прямой REST V2. Задайте **разные** значения в секретах `web`, не передавайте их клиентскому JS. Оба опциональны: пустая переменная отключает соответствующий канал. Заголовок `Authorization: Bearer <значение>`; перенаправления запрещены. Лимит каждого токена — 240 запросов за 60 секунд на процесс. Смена/отзыв — пересоздать `web`, базу и `api` не трогать. `API_SECRET` — только внутри сети сервисов.
- Авторизация привязана к каналу. `authorKind`, `origin` и контекст прав устанавливает сервер. Старый полный MCP-токен не позволяет отличить продюсера от владельца. Не передавайте ключ в URL, чат, конфигурацию агента в Git или логи.
- Приватный Site **не обновляется** вместе с сервером. Только при подключении диалога V4 после бэкапа, деплоя и проверки чтения Dot отдельно добавляет к прежним 41 методам (10 V1 без удаления, 24 V2, 7 V3) ровно пять инструментов V4 ниже с точными `inputSchema`. Итого **46** upstream для `MCP_PRODUCER_TOKEN`, **47** с локальным `get_bridge_status`. У `MCP_TOKEN` остаются прежние 48 без этих пяти. Не добавляйте строки «нет» или UI-маршруты. Ограничения действуют и для прямого `tools/call`. [Лента и PDF](assistant.md) · [Диалог, настройка и проверка Dot](assistant-inbox.md).

[Машиночитаемые схемы](mcp-v2-tools.json) — массив `{name,description,inputSchema,annotations,scope,producer,rest}`. Для MCP копируются только первые четыре поля. `producer` — принадлежность allowlist, `scope` — требуемое право. Регенерация из корня: `bun apps/api/export-contracts.ts`. `bun run test` сверяет с каталогом сервера. Не все межполевые ограничения выражаются JSON Schema; действуют также проверки ниже.

## Матрица и соответствие REST

К путям прибавьте `/api/v2`. Для REST вынесите обозначенные через `:` параметры из аргументов в путь (не дублируйте в теле). Остальные параметры GET — query string; массивы передаются повторением ключа. Для POST/PATCH передавайте JSON остальных аргументов, даже если это `{}`. Выход — тот же объект, что в `structuredContent`, без обёртки JSON-RPC. OpenAPI 3.1: `GET /api/v2/openapi.json`, отфильтрован по правам; Swagger UI: `/api/docs` после входа владельца. Его запросы **меняют реальные данные**.

| Инструмент | REST | Scope | Site | Результат |
|---|---|---|---|---|
| `list_items_v2` | GET `/items` | items:read | да | items, nextCursor |
| `get_item_v2` | GET `/items/:id` | items:read | да | item, comments, events, experiments |
| `create_item_v2` | POST `/items` | items:create | да | item, created, warnings? |
| `update_item_v2` | PATCH `/items/:id` | items:update | да | item, warnings? |
| `append_item_comment` | POST `/items/:itemId/comments` | items:update | да | comment |
| `list_item_comments` | GET `/items/:itemId/comments` | items:read | да | comments, nextCursor |
| `set_item_decision` | POST `/items/:id/decision` | items:update | да | item |
| `set_production_stage` | POST `/items/:id/stage` | items:update | да | item |
| `archive_item` | POST `/items/:id/archive` | items:archive | нет | item |
| `restore_item` | POST `/items/:id/restore` | items:archive | нет | item |
| `correct_publication` | POST `/items/:id/correction` | items:correct | нет | item |
| `list_topics` | GET `/topics` | settings:read | да | topics |
| `upsert_topic` | POST `/topics` | settings:write | нет | topic |
| `get_blog_settings` | GET `/settings` | settings:read | да | settings |
| `update_blog_settings` | PATCH `/settings` | settings:write | нет | settings |
| `upsert_published_media` | POST `/publications/import` | analytics:write | да | item, action |
| `upsert_publication_snapshot` | POST `/publications/:itemId/snapshots` | analytics:write | да | snapshot, action |
| `list_publication_snapshots` | GET `/publications/:itemId/snapshots` | analytics:read | да | snapshots, nextCursor |
| `upsert_account_snapshot` | POST `/account-snapshots` | analytics:write | да | snapshot, action |
| `list_account_snapshots` | GET `/account-snapshots` | analytics:read | да | snapshots, nextCursor |
| `list_due_checkpoints` | GET `/analytics/due` | analytics:read | да | due, asOf, nextCursor |
| `get_analytics_summary` | GET `/analytics/summary` | analytics:read | да | rows, groups, totals, account, warnings, method |
| `list_experiments` | GET `/experiments` | experiments:read | да | experiments, nextCursor |
| `get_experiment` | GET `/experiments/:id` | experiments:read | да | experiment, links, summary |
| `create_experiment` | POST `/experiments` | experiments:write | да | experiment |
| `update_experiment` | PATCH `/experiments/:id` | experiments:write | да | experiment |
| `link_experiment_item` | POST `/experiments/:experimentId/link` | experiments:write | да | link, action |
| `unlink_experiment_item` | POST `/experiments/:experimentId/unlink` | experiments:write | да | removed |
| `conclude_experiment` | POST `/experiments/:id/conclude` | experiments:write | да | experiment |
| `create_assistant_event` | POST `/assistant/events` | assistant:write | да | event, action, pushQueuedCount |
| `list_assistant_events` | GET `/assistant/events` | assistant:read | да | events, nextCursor, unreadCount, cutoff |
| `get_assistant_event` | GET `/assistant/events/:id` | assistant:read | да | event, related, artifacts |
| `begin_assistant_artifact` | POST `/assistant/artifacts/begin` | assistant:artifact_write | да | artifactId, uploadId, maxChunkBytes, status |
| `upload_assistant_artifact_chunk` | POST `/assistant/artifacts/:uploadId/chunks` | assistant:artifact_write | да | index, bytesReceived, action |
| `get_assistant_artifact_upload` | GET `/assistant/artifacts/:uploadId/upload` | assistant:artifact_write | да | artifactId, status, receivedIndices, bytesReceived, expiresAt |
| `complete_assistant_artifact` | POST `/assistant/artifacts/:uploadId/complete` | assistant:artifact_write | да | artifactId, fileName, mimeType, sizeBytes, sha256, status |
| `list_assistant_requests` | — | assistant:requests_read | да | requests без текста, nextCursor, activeCount |
| `get_assistant_request` | — | assistant:requests_read | да | request после захвата, history |
| `claim_assistant_request` | — | assistant:requests_process | да | action, request?, leaseId?, leaseExpiresAt? |
| `update_assistant_request_progress` | — | assistant:requests_process | да | request, leaseExpiresAt, action |
| `resolve_assistant_request` | — | assistant:requests_process | да | request, event, action, pushQueuedCount |

Последние пять строк — только MCP продюсера (`rest: null`), не прямой REST. JSON содержит 36 общих контрактов V2/V3 и пять V4, без V1. `API_TOKEN` не получает новых полномочий: ответы V4 исключены также из выдачи и чтения событий V3 через этот токен. Для результата зарезервированы `operationId=request:<UUID>` и серверная связь `assistant_request`. Не создавайте ответ через `create_assistant_event`.

Только сессия владельца: `GET` и `POST /assistant/requests`, `GET /assistant/requests/:id`, `POST /assistant/requests/:id/cancel`, `POST /assistant/requests/:id/resignal`, `GET /assistant/requests/integration/status`. Эти шесть операций входят в OpenAPI владельца, но не в MCP. Браузер не получает аренду. [Примеры аргументов и обработка повторов](assistant-inbox.md).

## Разбор идей

`/?ideas=review` — вкладка «Разбор» в Банке идей. [Три маршрута](../packages/shared/src/review.ts) доступны только с веб-сессией владельца, для записи нужны `Origin` и `X-Pero: 1`. В Swagger владельца **45 операций** (36 общих + 6 диалога + 3 разбора). У `API_TOKEN` доступа к разбору нет. Ни один MCP-каталог не расширяется: у продюсера прежние **46** методов, обновлять Site не нужно.

| Метод и полный путь | Параметры |
| --- | --- |
| `GET /api/v2/items/review` | `mode`: `new` (по умолчанию) или `deferred`; `limit` 1–100 (по умолчанию 10); `cursor` из `nextCursor` того же режима. |
| `POST /api/v2/items/:id/review` | `expectedRevision`, `idempotencyKey`, `action`; необязательно `rating`, `comment`. |
| `POST /api/v2/items/:id/review/:reviewId/undo` | Только `expectedRevision` после решения и новый `idempotencyKey`. |

**Очередь.** Неархивные `draft` без даты, времени и `publishedAt`, стадия `idea` или `null`. Для `new` решение — `new`, `develop` или `null`, для `deferred` — только `deferred`. Сначала `urgent`, `high`, `normal` (включая `null`), `low`, затем `createdAt` и `id` по возрастанию. Ответ: `items` (`CardSummary[]`), `nextCursor`, `remainingCount` (вся выборка режима, не остаток страницы), `deferredCount` (все отложенные). При повторном `defer` интерфейс пропускает идею только в текущем проходе; сервер по-прежнему учитывает её в «Отложенных».

**Решение.** ← `reject` → `rejected`, → `approve` → `approved` без смены стадии, ↓ `defer` → `deferred`. Только ↑ `work` одновременно задаёт `approved` и `productionStage=script`. Дата, время и `status` не меняются. Пропуск `rating` сохраняет `authorRating`, `null` очищает, целое 0–10 заменяет. Непустой `comment` (до 10 000 единиц UTF-16) создаёт один отзыв `authorKind=owner`, `kind=feedback`; его начало (до 4 000 единиц) становится `decisionReason`. Без текста или при одних пробелах прежняя причина сохраняется.

**Отмена.** Интерфейс предлагает только последнее успешное решение текущего сеанса. Сервер сверяет `reviewId`, ревизию и состояние карточки после решения. Undo восстанавливает изменённые `decision`, `productionStage`, `authorRating`, `decisionReason` без удаления истории. Если был отзыв, у него появляется `withdrawnAt`, а в истории комментариев — `note` «Комментарий из отменённого разбора: <ID отзыва>».

Каждый POST атомарен: одна новая ревизия, события только для реально изменённых полей, при ошибке откат всей операции. Ответ: `action` (`applied` или `undone`), `reviewId`, актуальная `item`, `commentId` исходного отзыва или `null`. После тайм-аута повторите тот же запрос с прежним ключом: `unchanged` без дублей. Другие данные под тем же ключом или конфликт ревизии — `409`; перечитайте карточку, не подставляйте новую ревизию автоматически.

**Dot.** На плановом синке сверяйте поля карточки через `list_items_v2`, журнал `events` и комментарии через `get_item_v2`; для постраничного чтения есть `list_item_comments`. Оба метода чтения комментариев показывают `withdrawnAt`: если время задано, отзыв отозван. [Как учитывать обратную связь](../.agents/skills/pero-blog/SKILL.md).

## Семантика

- Строгие аргументы: неизвестные и серверные поля запрещены. [Типы карточек](../packages/shared/src/index.ts). `list_items_v2` возвращает `CardSummary` без `script`, `shotPlan`, `references`, `caption`. Фильтры AND. Поиск подстроки без учёта регистра по заголовку, заметкам, хуку, замыслу, сценарию, меткам и комментариям. Даты плана включительно в часовом поясе блога. `archived:true` — исключительно архив, по умолчанию активные записи. Верните `nextCursor` как `cursor` с теми же условиями; `null` — конец. Лимит 1–100. Не используйте порядок создания как порядок выхода.
- Быстрое создание: `title`, `channel`. Без даты разрешены только `draft` и `time:null`. С датой по умолчанию `planned`. `decision` и `productionStage` независимы от плана. `set_item_decision` принимает `decision`, опционально `rating`, `reason`, только по словам автора. Данные комментария дополняют карточку, не меняют её ревизию. Стадия и решение записываются в журнал в одной транзакции с изменением. Ссылки только HTTP(S). У существующих кадров и ссылок сохраняйте ID, у новых не передавайте. Позиции кадров уникальны.
- Для изменений карточки, этапа, решения, архива, исправления и эксперимента передавайте `id` и `expectedRevision` из последнего чтения. `update_item_v2`, `update_experiment` и `update_blog_settings` принимают `changes`. Отсутствие поля сохраняет его; `null` очищает только nullable-поля, массив заменяется целиком, текст тоже. Не добавляйте `id` в `changes`. Возврат в идеи — `changes: {"date":null,"time":null,"status":"draft"}`. `published` требует календарную дату и фактическое `publishedAt` UTC; стадия меняется вместе со статусом. Для старых фактов время может быть неизвестно. Исправление — отдельно с `confirm:true` владельцем, без удаления истории. Смена площадки при наличии замеров или внешней привязки запрещена. V1 не удаляет карточки с замерами: `CONFLICT`, используйте архив.
- `settings`: `name`, `timezone` IANA, `officialStartDate`, `weeklyTarget`, `restWeekdays` 1–7. `upsert_topic`: создание по `name`, редактирование по `id` с изменёнными полями; `archived:true/false` скрывает/возвращает тему, не удаляет связи.
- `idempotencyKey` для поддерживаемых записей — стабильная строка запроса. При потере ответа перечитайте карточку/историю и повторите с тем же ключом и содержимым. Для импорта действуют также строковые ID `(platform,accountId,mediaId)`, затем точный Instagram permalink. `targetItemId` — только для осознанной привязки к плану. Не связывайте по названию. Повтор не меняет рабочий текст. `action` = `created`, `updated` или `unchanged`. Карусель передавайте один раз по ID контейнера.
- `capturedAt`, `publishedAt`, `periodStart`, `periodEnd`, `asOf` — UTC с `Z`, до миллисекунд. Снимки неизменяемы: один источник и фактическое время на объект (для аккаунта также тип и границы периода); другое значение при повторе — конфликт. Исправление исходных показателей на месте не поддерживается. Используйте `qualityNote` для оговорок. Агрегаты аккаунта требуют обе границы периода `[начало,конец)`. Снимки подписчиков без периода сравниваются отдельно. `null` не равен 0.
- Контрольные окна включительно: 24±6 ч, 72±12 ч, 168±24 ч. За пределами — `custom`. Очередь показывает ближайшие цели и открытые окна; `includeOverdue:true` добавляет пропущенные (`missed`). Просрочка `overdueMinutes` от целевого времени. Сводка за локальные даты выхода указывает точные UTC-границы, `source`, `sampleSize`, `missingCount`, `knownCounts`, метод и предупреждения. Для заданного окна — ближайший замер, иначе последний. Не суммируйте охват как число уникальных зрителей. Подробности и ограничения — в README.
- Эксперименты: `control`, `test`, `unspecified` связывают существующие карточки. `summary` содержит `observations`, `groups`, `warnings`, `history`. Сравнение разделяет источник, площадку и аккаунт. Метрика — исходное числовое поле снимка либо `savesPerView`, `sharesPerView`, `savesPerReach`, `sharesPerReach` (доли, не проценты). Неизвестный показатель и нулевой знаменатель дают `null`. `conclude_experiment` требует явных `result`, `conclusion`; `nextAction` необязателен. Малая выборка не означает победу. Вывод и исходная выборка сохраняются в истории.

## Примеры

Прямой REST через BFF. Пример для shell с переменной окружения, подставьте свой домен. Не включайте трассировку заголовков и автоматическое следование редиректам.

```sh
curl --fail-with-body --max-time 10 -H "Authorization: Bearer $API_TOKEN" \
  'https://blog.example.com/api/v2/items?kind=idea&channel=instagram&limit=10'
```

Вызовы MCP после инициализации (вторая операция создаёт данные, запускайте только на стенде):

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_items_v2","arguments":{"kind":"idea","search":"игры","limit":5}}}
```

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_item_v2","arguments":{"title":"Личная позиция об играх","channel":"instagram","format":"reel","idempotencyKey":"example-idea-1"}}}
```

Для планирования возьмите реальные `item.id` и `item.revision` из результата. Пример на JS с подключённым клиентом:

```js
const { item } = response.structuredContent
await client.callTool({ name: 'update_item_v2', arguments: {
  id: item.id, expectedRevision: item.revision,
  changes: { date: '2027-01-08', time: '10:30', status: 'planned' }
} })
```

MCP возвращает JSON в `content[0].text` и объект `structuredContent`. Проверьте также ошибки JSON-RPC и `result.isError`. Ошибки авторизации транспорта возможны до обработки JSON. Коды REST: 400 `INVALID_ARGUMENT`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `CONFLICT`, 502/503 `UNAVAILABLE`. При 429 дождитесь `Retry-After`. Пример `structuredContent` при `isError:true`:

```json
{"code":"CONFLICT","message":"Карточка уже изменена","error":"Карточка уже изменена","currentRevision":4}
```

Перечитайте объект и разрешите расхождение с автором, не подставляйте новую ревизию автоматически.
