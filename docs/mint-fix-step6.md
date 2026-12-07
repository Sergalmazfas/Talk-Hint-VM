Прочитал перед работой: паспорт v33, последние записи журнала решений 07.12.2026, hint-experiments.

# Mint6 — общий склад для Агаты и текста: Dev DONE (10/10 сквозных)

Владелец снял STOP и разрешил довести шаг 6 до сквозной проверки 10/10
(5 задач × текстовый чат и Агата), проверить безопасную доставку «готово»
в Retell-Агату без `agent_interrupt` и разобрать `HINT_JOURNAL_CONNECTION_UNAVAILABLE`
в production без изменений production и без Publish.

## Исправление, найденное на сквозном прогоне

На первом сквозном прогоне `text:massage` реальный `web_search` в OpenAI Responses
вернул валидный завершённый ответ, но количество элементов `web_search_call`
оказалось больше локального ограничения `calls > 4`, и `AssistantStore.webCharge`
выбросил `WEB_UNPRICED_CALLS` до записи фактического расхода.
Исправление (`server/assistants/store.ts`, `server/assistants/web.test.ts`):
`webCharge` принимает фактическое целое число вызовов `0..100`, записывает реальный
`microUsd = calls * 10000` и помечает `exceededMaxCalls: true` при `calls > 4`;
отрицательные и нецелые значения по-прежнему отклоняются.

## Сквозная проверка 10/10 (Dev, реальные PG/диспетчер/помощники, root ROLLBACK)

| Сценарий | Текстовый чат (`e2e-02` / `e2e-03`) | Агата Retell (`e2e-03`) |
|---|---|---|
| 1. Сверка Grace с планом | PASS (`tables`, 1 XLSX, код проверил `12.25` и `30`, 24.8 с) | PASS (`tables`, 1 XLSX, `12.25` и `30`, 24.5 с, `notice: response`, без `agent_interrupt`) |
| 2. Ключ в кабине + Save | PASS (`maps` Google Maps + `memory` proposed Save, не применено, 3.9 + 4.4 с) | PASS (`maps` + `memory` proposed Save, 5.0 + 3.6 с, `notice: response`, без `agent_interrupt`) |
| 3. Hint после Кати | PASS (`hint_prep`, план сохранён, `+12025550147`, факты `1818/75/10:30/TR-204`, `bind` PASS, 10.8 с) | PASS (`hint_prep`, план + факты + `bind` PASS, 9.8 с, `notice: response`, без `agent_interrupt`) |
| 4. Массажный стол + XLSX | PASS (`web` реальные URL + `tables` 1 XLSX, 27.2 + 19.2 с) | PASS (`web` + `tables` 1 XLSX, 22.5 + 19.0 с, `notice: response`, без `agent_interrupt`) |
| 5. Confirmation + порожняк | PASS (`documents` адреса/`0008172`/`1850` + `maps` Google Routes `mi`, 5.3 + 3.1 с) | PASS (`documents` + `maps` Google Routes, 6.0 + 2.8 с, `notice: response`, без `agent_interrupt`) |

**Доставка «готово» в Агату (Retell):** во всех 5 сценариях Агаты уведомление
отправлено штатным кадром `response` на безопасном повороте `reminder_required`,
`noAgentInterrupt: true`, `deliveries[session] = "sent_unverified"`.
Честная граница: использованы синтетические кадры протокола Retell (без живого
WebRTC/аудио и физического iPhone), физическое проигрывание не измерялось.
Если после готовности нет следующего Retell `response_required`/`reminder_required`,
голос не перебивает владельца, а готовый результат остаётся в истории чата.

**Бюджет всей серии шага 6 (лимит $3.00):**
- `probe.json` (фронт 10/10): `$0.012417`
- `e2e-01.json` + `e2e-02.json` (`text:grace`, `text:cab`, `text:hint` PASS + 1 сбой `text:massage` с `heldMicro: 40000`): `$0.446571` фактических + консервативная надбавка `$0.100000` за незакрытый web-hold (итого перенесено `$0.546571`)
- `e2e-03.json` (оставшиеся 7/10 сценариев — все PASS): накопленный итог **`$1.265834` из `$3.00`** (`heldMicro: 0`, `unknown: false`, остаток `$1.734166`).
Все записи БД откачены общим `ROLLBACK`, запрещённого DDL (`ALTER/DROP/DELETE/CREATE/TRUNCATE`) не было.

**Офлайн-тесты:** `scripts/test-mint-step3-offline.sh` (172 PASS) + `web.test.ts` / `assistants.test.ts` (25 PASS) + `bridge.test.ts` / `service.test.ts` (16 PASS) = **213 PASS**, `npm run check` (`tsc`) PASS.

## Диагностика production GitHub export (`HINT_JOURNAL_CONNECTION_UNAVAILABLE`)

- В Dev (`generated-artifacts/mint-step6/github-readonly.json`): выгрузка в `server/hint/hintJournal.ts`
  работает через **Replit Connectors SDK** (`github-source-control` OAuth connection), статус 200,
  `repoMatch: true`, `push: true` (`writes: 0`, токен не читался).
- В `server/hint/hintJournal.ts` код **не читает** переменную окружения `GITHUB_PERSONAL_ACCESS_TOKEN`
  (хотя такой секрет уже есть в Secrets): он запрашивает только OAuth-соединение из Replit Connectors SDK.
  Если в deployment-среде нет подходящего SDK-соединения (или его токена/доступа к этому репозиторию),
  код возвращает `HINT_JOURNAL_CONNECTION_UNAVAILABLE`. Конкретную причину внутри production-контейнера
  без чтения секретов/живого запуска в prod не утверждаем.
- **Предложение владельцу для Publish:** добавить отдельный узкоограниченный fine-grained GitHub PAT
  (только `Contents: Read and write` на этот репозиторий) под именем **`HINT_JOURNAL_GITHUB_TOKEN`**
  — и после «да» владельца отдельной маленькой правкой научить `hintJournal.ts` использовать
  `HINT_JOURNAL_GITHUB_TOKEN` как штатный источник в production (вместо зависимости от dev OAuth-коннектора).
  Значения секретов не читались и не выводились; production и Publish не менялись.
фронта/склада/Агаты/HintFox161 PASS, всего **423 PASS**; TypeScript PASS.
Никаких реальных DB integration/TEMP/TRUNCATE, новых таблиц, ALTER/DROP/DELETE.
Тесты мокнут persistence/Retell, поэтому это не проверка production,
Retell delivery или сквозной пятисценарной цепочки.

Проверка сообщений: не утверждаем чтение экрана/голосовую доставку по
факту отправки. Текст фронта в ожидании всегда «Занимаюсь», без
ложного «готово». Результат отделён от владельческого Save/Start.
Прямой старый инструментальный путь за владельцем снят только в Dev;
старые данные/планы не переписаны. Производительность и голосовые
задержки не измерялись. Публикация исключительно владельцем, **не
публиковать этот STOP как готовый общий склад**.

## Известные ограничения для снятия STOP

1. Сквозной Dev-прогон тех же пяти задач из текста и из Агаты через
настоящую запись дела, маршрутизацию диспетчера и результат каждого
помощника; синтетические файлы/данные и ROLLBACK допустимы, новых таблиц нет.
2. Проверка доставки «готово» Retell на реальном безопасном речевом
повороте/напоминании. Если reminder не поступает, зафиксировать задержку,
не заменять его на прерывающий `agent_interrupt` молча.
3. Проверить chat UI/cards на установленном iPhone (здесь не
подтверждался); Mac029 подтвердил только текущую синтетическую кнопку
копирования, не проблему на устройстве. Новый телефонный код — только
по отдельному заданию Mac, если доказан его дефект.

ZIP содержит patch/diff, данный отчёт, тесты и обезличенные агрегаты.
Реплики/профиль/ключи/сырые model outputs в Git или ZIP не включены.
SHA в ответе/manifest. Production не изменяли; Publish не делали.
