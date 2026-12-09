# TalkHint — документация внешнего Secretary Mobile
Версия приложения к паспорту: 1. Получено: 2026-10-26T18:15:53.134Z.
Дата документа-источника: 26.10.2026. Статус: источник сохранён; на согласовании, не пользовательская приёмка.
Связанные записи: DOC-TALKHINT-PRODUCT-PASSPORT; DOC-TALKHINT-TECHNICAL-PASSPORT; DOC-d4cd67c1-c2ec-4cc1-9dd7-3a4de41ec57d; ENG-REQ-IOS-EVIDENCE.
Архив: attached_assets/TalkHint_Backend_Documentation_2026-10-26_1793038223359.zip
SHA-256 архива: a3d0a2ccd2de1f4e441ae752daa7bcf2c784e0e08b7874fac5b1efe6d7e921a8

## Границы доказательств и сопоставление
Это переданный владельцем отчёт другого workspace, не полученные нами его исходники или доступ к тому окружению. Маркеры «КОД», «HANDOFF», «ВЛАДЕЛЕЦ» ниже — квалификация автора источника. Мы проверили целостность файлов, прочитали описание и сопоставили границы с текущим проектом. Все 17 разделов исходного README и реестр соединений сохранены ниже без сокращений.
1. Источник описывает отдельный мобильный клиент, его шаблонный /api/healthz и сервер раздачи Expo; это не отдельный Secretary Engine. Указан основной backend https://talkhint.app. Локальное описание шаблонного API не переносится на основной backend.
2. Внешний workspace заявляет Expo SDK 57 / React Native 0.86.3. Наша apps/secretary-mobile/package.json содержит Expo ~54.0.0. Это разные копии/этапы клиента, не основание автоматически менять зависимости, bundle ID или объявлять синхронизацию.
3. В отчёте приведены Apple metadata 0.1.0 (2), bundle app.replit.talkhintsecretary, Validated, minimum iOS 16.4. Исходные Apple metadata и скриншот не включены в этот архив. Текущая установленная сборка, TestFlight-доступ и runtime origin не подтверждены нами. Локальный bundle com.talkhint.secretaryclient.dev не исправляется автоматически.
4. Успешные вход/выход/повторный вход цитируются автором из сообщения владельца. Это историческое свидетельство, не наш текущий device-тест. Указанные 19 клиентских тестов и backend 1818/27/35 проверок — отчётные исторические сведения, не новые прогоны здесь.
5. Наш server/mobileSecretary/live.ts импортирует secretaryBackend из ../chatgpt/secretary и dialSecretaryTask из ../secretary/dialer: общая связь подтверждена чтением этих импортов, не production-вызовом. server/mobileSecretary/routes.ts содержит strict-origin для browser approval. Это не проверка заголовков развёрнутой версии.
6. Retell/ElevenLabs «не найдены в клиенте» не значит «отсутствуют в основном TalkHint». Старое HANDOFF-описание OpenAI не отменяет других путей/провайдеров основного проекта. Транспорт и модель уточняются по конкретному сценарию и версии.
7. TEST/LIVE, read/review/confirm и восстановление одного ID описаны источником. Не выполнялись реальные подтверждения, звонки, вход в чужое окружение, запросы к production-данным, миграции, настройки или публикации. Подключение календаря не равно бронированию; техническая очистка 24h не равна хранению истории звонков.
8. Supabase/Twilio MCP у Agent не доказывает runtime-интеграцию; local health не доказывает готовность общего backend.

## Правило дальнейших изменений — поручение владельца
Не менять продукт ради данного импорта. При будущей согласованной правке продукта отмечать затронутые возможности/компоненты паспорта: было/стало, источник/версия/дата, проверка, ограничения, принимающий. Не объявлять паспорт актуальным без этих данных. Автоматического наблюдения за другим workspace или будущими разговорами нет: его изменения должны быть переданы сюда новым источником. Текущая операция сохраняет только документацию.

## Исходный README — полный текст

# TalkHint Secretary — устройство проекта и связи с основным backend

Дата составления: **26 октября 2026 года**.

## Как читать этот документ

Это описание фактически доступного мобильного проекта, его серверных компонентов и известного контракта с внешним TalkHint. Это **не аудит исходников всего основного TalkHint**: их в текущем проекте нет. Поэтому документ подробно описывает доступную часть и прямо обозначает границы неизвестного.

Обозначения источников:

- **КОД** — подтверждено чтением текущих файлов этого проекта.
- **HANDOFF** — указано в переданном владельцем описании основного backend; серверная реализация здесь отсутствует и независимо не перепроверена.
- **ВЛАДЕЛЕЦ** — подтверждено сообщением или скриншотом владельца.
- **НЕ ПРОВЕРЕНО** — нет достаточных данных либо актуальной проверки исполнения.

Наличие функции в коде, успешный автоматический тест и работоспособность production — разные уровни доказательства. В рамках подготовки документа не выполнялись вход в аккаунт, запросы к защищённым данным, звонки, записи в календарь, платежи, настройки провайдеров, сборки или публикации.

## 1. Основной вывод: какой это проект

**КОД.** Этот workspace — отдельный мобильный клиент **TalkHint Secretary Mobile**, а не основной сервер TalkHint. Границы явно зафиксированы в `replit.md` и README клиента.

Внутри есть три самостоятельных компонента:

1. `artifacts/talkhint-secretary-mobile` — приложение Expo / React Native, включая web-preview.
2. `artifacts/api-server` — шаблонный Express API с одним health endpoint.
3. `artifacts/mockup-sandbox` — среда показа компонентов, не Secretary Engine и не рабочая лаборатория аудиосравнения.

**КОД + HANDOFF.** Основной backend приложения — [https://talkhint.app](https://talkhint.app). Мобильное приложение обращается к нему напрямую по HTTPS, используя `/api/mobile-secretary/*`. Локальный Express API не служит обязательным прокси для этих запросов.

**НЕ ПРОВЕРЕНО.** Точная ссылка на редактор основного Replit-проекта, физический хост Engine, его внутренний сетевой адрес, topology серверов и API между ними здесь не установлены. Публичный домен не показывает, сколько за ним процессов и машин.

## 2. Схема снаружи и внутри

```text
Владелец / iPhone / установленное приложение
  |
  | HTTPS JSON + Bearer token
  v
https://talkhint.app/api/mobile-secretary/*
  |  существующий аккаунт, карточки, профили, история, review
  |
  +-- browser handoff --> прежняя страница входа TalkHint
  |                         --> Replit OIDC --> выбор Google
  |                         --> явное разрешение мобильному клиенту
  |
  +-- live review + явное подтверждение владельца
        |
        v
     secretaryBackend(dialSecretaryTask)       [по HANDOFF]
        |
        v
     существующий общий Secretary Engine      [реализация вне workspace]
        |
        +-- OpenAI                            [по HANDOFF]
        +-- телефония / история / разрешения   [детали требуют основного кода]

Этот workspace отдельно:
  Expo / Metro          — разработка и preview клиента
  Express /api/healthz  — шаблонный API, не Engine
  mockup-sandbox        — preview компонентов, не аудиостенд
```

Стрелка между mobile-secretary и Engine выше означает **логическую связь по переданному контракту**, а не доказанный HTTP-вызов другого сервера. Нельзя утверждать, что Engine размещён в отдельном сетевом сервисе: `secretaryBackend(dialSecretaryTask)` может быть внутренним модулем, адаптером или мостом. Для точного ответа нужен основной проект.

## 3. Что находится внутри мобильного клиента

**КОД.** Expo SDK 57, React Native 0.86.3, React Navigation. Точка входа — `expo/AppEntry`, не Expo Router. Основные экраны:

- **Вход:** Google через браузер и прежний аккаунт TalkHint; настройки адреса backend.
- **Secretary:** обзор поручений, восстановление сохранённой задачи, переход к подготовке.
- **Prepare:** получатель, номер, поручение, выбранные карточки; диалог подготовки; запись голосового сообщения для серверной транскрипции.
- **Review / TaskDetail:** точный серверный review, предупреждение о звонке, отдельное подтверждение, состояние и результат.
- **Cards:** серверные карточки и редактирование разрешённых полей.
- **History:** серверная история и детали.
- **Settings:** профиль, серверные model/voice, привязки карточек к профилю, календарные настройки, смена backend и выход.

Приложение не содержит собственного телефонного Engine. Запись с микрофона на экране подготовки — это **диктовка поручения**, не realtime-аудиосеанс секретаря, не телефонный разговор с устройства и не доказательство работы barge-in.

В клиенте нет реализованного подключения Retell или ElevenLabs, выбора клона ElevenLabs, рабочего сравнительного аудиостенда или переключателя A/B. Обсуждавшийся план этих возможностей не является реализацией.

## 4. Собственные серверные компоненты этого проекта

### 4.1 Шаблонный Express API

**КОД.** `artifacts/api-server/src/app.ts` создаёт Express-приложение:

- HTTP-логирование через `pino-http`.
- В лог-сериализации URL отбрасывается query string.
- `cors()` без специальной политики этого основного TalkHint.
- JSON и URL-encoded parsers.
- Маршруты подключены под `/api`.
- Единственный маршрут в текущем router — **GET `/api/healthz`**, ответ `{"status":"ok"}` через Zod-схему.

Этот health endpoint не проверяет доступность talkhint.app, БД, Google, Engine, телефонии или OpenAI. Ответ `ok` нельзя использовать как доказательство здоровья всей системы.

В текущем Express router нет mobile-secretary, OAuth callback, MCP tools, секретарских задач, webhooks телефонии, admin или логики звонков. Его permissive CORS нельзя переносить на основной сервер как «исправление» входа.

### 4.2 Сервер раздачи Expo

**КОД.** `artifacts/talkhint-secretary-mobile/server/serve.js` — Node HTTP server на встроенных модулях:

- Раздаёт `static-build`.
- GET `/` без платформенного заголовка показывает landing page.
- GET `/` или `/manifest` с `expo-platform: ios/android` возвращает платформенный manifest, если файл есть.
- Учитывает `BASE_PATH`, слушает `PORT` или fallback 3000.
- Возвращает 404, если manifest отсутствует.

Это сервер доставки файлов приложения, а не backend данных, не Engine и не гарантия установленной независимой TestFlight-сборки. Присутствие скрипта не доказывает его использование в текущем production.

### 4.3 Mockup sandbox

**КОД.** Отдельное Vite/React-приложение для preview компонентов через `/preview/...`. Не найдена реализация существующей Secretary-лаборатории, общей аудиосессии Engine или записей A/B-тестов.

### 4.4 Общие библиотеки

**КОД.**

- `lib/api-spec/openapi.yaml` описывает только `/healthz`.
- `lib/api-client-react` и `lib/api-zod` относятся к шаблонному API.
- `lib/db` содержит заготовку PostgreSQL / Drizzle, читающую имя переменной `DATABASE_URL`.
- `lib/db/src/schema/index.ts` не экспортирует прикладных таблиц.
- В текущих маршрутах шаблонного API не обнаружено подключения этой БД к бизнес-логике.

Это не доказательство существования локальной CRM или зеркала базы TalkHint. Значение `DATABASE_URL` не читалось; provisioning, состояние базы и наличие таблиц вне исходников не проверялись.

## 5. Публичные адреса и конфигурация соединения

**КОД.** Основной публичный параметр клиента:

```text
EXPO_PUBLIC_API_ORIGIN=https://talkhint.app
API base = <origin>/api/mobile-secretary
```

Это публичный адрес, не секрет. Фактический runtime origin может быть изменён через экран подключения и сохранён на устройстве. Клиент умеет заменять известный прежний Dev origin постоянным адресом.

Смена origin сбрасывает локальный токен и локальную ссылку на активное поручение. Серверные данные не переносятся и не удаляются. Backend-ссылки для браузерного handoff разрешаются только в пределах того же origin.

В native build public env встраивается при сборке. Перезапуск Metro обновляет разработку, но не меняет установленный бинарный файл TestFlight. Изменение клиентского кода также не публикует внешний backend.

Не все ошибки, содержащие слова «development server», означают подключение к Dev: в отдельных сообщениях API остались старые формулировки. Адрес определяется конфигурацией, а не текстом ошибки.

## 6. Вход, Google, OAuth и мобильная сессия

### 6.1 Фактический клиентский flow

**КОД.**

1. Пользователь нажимает «Войти через Google».
2. Приложение создаёт 32 случайных байта, кодирует verifier в hex и вычисляет SHA-256 challenge. Это существующий PKCE-подобный контракт backend; не следует автоматически заменять его на иной base64url-формат.
3. POST `/browser/start` передаёт challenge и получает `{id,url}`.
4. Проверяется, что browser URL принадлежит текущему backend.
5. Открывается системный браузер через `expo-web-browser`.
6. Параллельно приложение опрашивает POST `/browser/exchange` с `{id,verifier}`.
7. HTTP 202 означает ожидание разрешения. Интервал ожидания — примерно 1800 мс; общий timeout входа — 180 секунд.
8. После успешного exchange токен сохраняется и вызывается `/me`.
9. На iOS браузер по возможности закрывается; отмена и timeout показываются явно.

Пользователь не передаёт приложению пароль Google. В текущем UI нет отдельной формы пароля TalkHint. Браузерный flow не основан на выдаче приложению Google OAuth secret.

### 6.2 Что известно о серверной стороне

**Историческая проверка + HANDOFF.** Прежняя страница TalkHint использует существующий login/callback через Replit OIDC с выбором Google, а затем отдельное разрешение mobile client. Это не внедрение новой прямой native Google OAuth-интеграции.

**HANDOFF.** Мобильные токены отдельные, owner-scoped, hash-only на сервере, с refresh/logout; не дают автоматически права `/admin`. Параметры TTL, scopes, rotation, cookie settings и точные проверки не перепроверены по серверным исходникам.

**КОД.** После 401 на `/me` клиент пробует `/refresh`; при неудаче очищает локальный токен и сохранённую задачу. Выход пытается отозвать серверную сессию и выполняет локальную очистку даже при сетевой ошибке.

### 6.3 Исторический сбой Origin

**HANDOFF.** Описан сбой HTML POST `/api/mobile-secretary/browser/approve-form`: страница с `Referrer-Policy: no-referrer` приводила к `Origin: null` и отказу строгой Origin-проверки. Предложенная серверная правка задаёт **только странице формы** `Referrer-Policy: strict-origin`, не отключая Origin/CSRF-защиту.

Это историческое описание причины и исправления, а не проверка текущих заголовков production на дату документа. Не следует разрешать произвольный Origin или `null`. Владелец позднее подтвердил успешный вход, выход и повторный вход на iPhone.

## 7. Полный перечень API, используемых клиентским модулем

**КОД.** Все пути в этом разделе имеют префикс `/api/mobile-secretary`. Таблица описывает клиентские вызовы, **не гарантирует наличие и доступность каждого маршрута в текущем deployment**.

### 7.1 Авторизация

| Метод | Путь | Назначение |
|---|---|---|
| POST | `/browser/start` | Запуск browser handoff с challenge, без Bearer |
| POST | `/browser/exchange` | Обмен id/verifier, без Bearer; 202 пока не одобрено |
| POST | `/exchange` | Обмен sessionToken; метод есть в модуле, текущая кнопка входа использует browser flow |
| GET | `/me` | Пользователь, model/voice/reasoningModel, legal, callingMode/testOnly |
| POST | `/refresh` | Обновление мобильной сессии |
| POST | `/logout` | Отзыв сессии |

### 7.2 Карточки, профили, история

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/cards` | Список карточек |
| PATCH | `/cards/{id}` | title, body, profileScope |
| GET | `/profiles` | Номера, contactPhone, incomingSettings |
| PUT | `/profiles/{id}/cards` | Привязка выбранных cardIds |
| GET | `/history` | История; клиент принимает items/calls/tasks |
| GET | `/history/{id}` | Детали истории |
| GET | `/tasks/{id}` | Отчёт для ID без live-префикса |

### 7.3 Подготовка и исполнение

| Метод | Путь | Назначение |
|---|---|---|
| POST | `/prepare/message` | Диалог подготовки: conversationId/clientMessageId/text |
| POST | `/prepare/reset` | Сброс диалога подготовки |
| POST | `/transcribe` | audio + mimeType, ответ text |
| POST | `/prepare` | Подготовка TEST review |
| GET | `/test-tasks` | TEST-задачи |
| GET | `/test-tasks/{id}` | Одна TEST-задача |
| POST | `/test-tasks/{id}/confirm` | Подтверждение TEST, тело `{}` |
| POST | `/test-tasks/{id}/cancel` | Отмена TEST до запуска |
| POST | `/live/prepare` | Подготовка LIVE review, не звонок |
| GET | `/live-reviews` | LIVE reviews |
| GET | `/live-reviews/{id}` | Состояние и результат одного LIVE review |
| POST | `/live-reviews/{id}/confirm` | Реальный запуск только с `confirmRealCall:true` |
| POST | `/live-reviews/{id}/cancel` | Отмена до запуска, не hangup активного звонка |

Все динамические ID кодируются `encodeURIComponent`. Для отсутствующего TEST endpoint детали клиент может найти задачу в `/test-tasks`; для LIVE 404 не подменяется TEST-данными.

### 7.4 Календари

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/calendar/{numberId}` | Состояние подключения |
| GET | `/calendar/{numberId}/calendars` | Список календарей |
| PUT | `/calendar/{numberId}/selection` | Выбор calendarId |
| POST | `/calendar/{numberId}/connect` | Получение URL подключения для браузера |
| POST | `/calendar/{numberId}/disconnect` | Отключение связи |

Из наличия API подключения не следует право создавать события. UI прямо описывает доступ секретаря как информационный; бронирование, изменение и отмена событий этим клиентом не реализованы. Outlook, iCloud и Cal.com обозначены недоступными здесь. Фактический подключённый аккаунт и scopes не проверялись.

## 8. Как клиент соединяется с общим Engine

**HANDOFF.** Мобильный LIVE flow использует тот же `secretaryBackend(dialSecretaryTask)`, что и существующий ChatGPT-путь, без отдельной копии Engine. Провайдер в описанном пути — OpenAI; выбранные model/voice не подменяются.

**КОД.** Клиент знает не внутренний адрес Engine, а только mobile-secretary API. Точные значения model, voice и reasoningModel приходят с backend. Типы — строки, поэтому из них нельзя вывести реальную текущую модель.

Ни конкретную OpenAI realtime-модель, ни голос, STT/TTS-провайдеры, WebSocket URL, MCP URL или список внутренних tool handlers по этому workspace подтвердить нельзя.

Клиентская часть доверяет server review как источнику номера, поручения и контекста. По HANDOFF сервер берёт только явно выбранные собственные карточки и передаёт их как сведения, а не как системные инструкции. Длинный контекст ограничивается правилами общего Engine; клиент не должен молча обрезать карточки.

**Важно о «другом сервере».** Доказано, что основной backend внешен по отношению к этому мобильному workspace. Не доказано, что общий Engine — ещё один отдельный сервер по отношению к talkhint.app. Для этого нужны серверные импорты, конфигурация адресов, транспорт и описание deployment.

## 9. Жизненный цикл поручения и безопасность звонка

**КОД.** LIVE включается только при двух признаках `/me` одновременно:

```json
{"callingMode":"live","testOnly":false}
```

Одного постоянного домена недостаточно. До получения capability клиент остаётся TEST.

Подготовка отправляет `clientRequestId`, recipient, phoneNumber, instruction и cardIds. Для LIVE сервер должен вернуть ID `live:…` и `testOnly:false`. Несовпадение режима блокирует дальнейшее подтверждение.

Review содержит точный номер, получателя, поручение, карточки и, если сервер вернул, модель/голос, срок действия и warning.

Реальный запуск проходит два пользовательских шага: открыть подтверждение после review и отдельно нажать **Confirm and call now**. Только тогда отправляется `{"confirmRealCall":true}`. Клиент дополнительно проверяет capability, prepared-status, срок действия и необходимые поля.

Любой старый ID **без `live:`** всегда относится к TEST, даже если аккаунт теперь LIVE. Старые TEST-задачи не превращаются в настоящие звонки.

### Защита от повторного действия

**КОД.**

- Синхронный флаг не допускает параллельных confirm из текущего экрана.
- До отправки confirm на устройстве сохраняется тот же ID со статусом `starting`.
- При потере ответа отображается неопределённый результат, а не предложение автоматически перезвонить.
- Refresh / восстановление выполняют GET того же review.
- На открытом экране активные LIVE-состояния опрашиваются каждые 3 секунды: starting, queued, ringing, connected, in_progress, finalizing.
- Это клиентский список опрашиваемых статусов, а не полная формальная state machine сервера.

**HANDOFF.** Сервер использует owner-bound SQL transition prepared→starting; только выигравший запрос обращается к Engine. Далее действуют исходный UUID и durable lease. После timeout повтор должен находить прежнюю задачу, а не создавать новый звонок. Сбой между lease и запуском может оставить неопределённое состояние: предотвращение дубля важнее автоматического redial.

Независимо подтвердить серверную идемпотентность без основного кода нельзя. Клиентские флаги сами по себе не заменяют серверную защиту.

## 10. Данные, база и локальное хранение

### На устройстве — КОД

- Native: Expo SecureStore для токена, origin и локального состояния активного поручения.
- Web-preview: sessionStorage, не постоянная серверная база.
- Локально может сохраняться черновик, идентификаторы и snapshot активной задачи; это не независимая копия всей истории.
- Смена backend и выход очищают локальный контекст сессии/задачи.

### На основном backend — HANDOFF

- Scoped sessions, reviews и TEST-данные production хранятся в additive-таблице `mobile_secretary_state`.
- Старые Dev-данные остаются в `mobile_secretary_dev`.
- Реальные поручения используют прежние `secretary_tasks` и историю, без параллельной CRM.
- В handoff упомянута техническая очистка через 24 часа. Это **не доказательство** срока хранения истории звонков, аудиозаписей или персональных данных.

Фактические SQL schema, индексы, RLS, бэкапы, миграции, регион хранения, шифрование, retention и production row counts здесь неизвестны. В БД не выполнялись запросы. Шаблон `lib/db` этого workspace не следует путать с базой основного TalkHint.

## 11. Внешние подключения: что есть и что неизвестно

| Подключение | Что подтверждено | Чего не подтверждаем |
|---|---|---|
| talkhint.app | Основной origin в клиенте и handoff | Текущее здоровье всех production-путей |
| Google / Replit OIDC | Существующий browser login; владелец прошёл вход повторно | Настройки tenant, client IDs, scopes и все callback правила |
| OpenAI | Прямой провайдер Secretary по handoff | Реальные model/voice IDs, realtime transport, лимиты и текущий счёт |
| Телефония / Twilio | Тип профиля содержит twilioNumber; телефония внешняя клиенту | Активные номера, маршруты, account SID, webhooks, media bridge, стоимость и успешность звонка |
| Календари | Методы чтения/подключения/выбора есть в клиенте | Реально подключённые аккаунты, scopes и доступность сервиса |
| MCP | В handoff основной путь разделяет Engine с ChatGPT; окружение предоставляет MCP-серверы | Что основной runtime использует эти же MCP-серверы, их инструменты и OAuth |
| Supabase | В окружении указан MCP-сервер с таким названием | Что Supabase является БД TalkHint или подключён к его runtime |
| Retell / ElevenLabs | В доступном клиенте реализации не найдено | Подключение, клон голоса, аккаунт, баланс, работающий стенд |
| Push / APNs | В handoff описан исторический блокер обычных APNs credentials | Актуальная готовность APNs и доставка уведомлений |

Само наличие доступного Agent MCP-коннектора не означает, что этот коннектор встроен в мобильное приложение или основной backend. Для данного документа MCP-инструменты не вызывались, настройки соединений и OAuth не менялись.

## 12. Что сейчас работает: уровни доказательства

### Подтверждено сообщением владельца

Владелец сообщил: **«В приложение зашёл, вышел, опять зашёл — всё работает»**. На переданном скриншоте виден основной экран Secretary с LIVE и пустой очередью серверных reviews. Это подтверждает тот конкретный пользовательский проход на iPhone в момент сообщения.

Это не доказывает последующую непрерывную доступность, фактическое выполнение звонка, календарные операции, APNs или работу всей системы.

### Подтверждено текущим чтением кода

Присутствуют permanent origin, Google-only browser handoff, Bearer API, карточки, история, подготовка review, явное LIVE-подтверждение, безопасное восстановление того же ID, разделение LIVE/TEST и интерфейс календарных подключений.

### Исторические проверки этой клиентской работы

Ранее в этой сессии сообщалось об успешных клиентских TypeScript-проверках, 19 автоматических тестах, экспорте JS/Hermes для iOS/Android/web и проверке UI на полностью перехваченных ответах. Такие тесты подтверждали клиентскую логику без настоящих звонков. Это исторические результаты; при составлении документа они не перезапускались.

### Проверки, заявленные автором backend

В handoff приведены результаты общего backend-набора: 1818 passed, 9 skipped; build; 27 Dev HTTP/PostgreSQL smoke-проверок; позднее 35 browser transport/backend-проверок. Это **отчёт другого проекта**, не тесты, выполненные здесь. Исторические пометки «ещё не опубликовано» нельзя автоматически считать текущим состоянием.

### Не проверено на дату документа

Реальные исходящие/входящие звонки, аудиокачество, перебивания, телеметрия задержек, модели и голоса Engine, callback webhooks, MCP business actions, calendar access, доставка push, все правила авторизации, резервное копирование и production availability.

По сообщению среды workflows Expo, шаблонного API и sandbox запущены. Это не заменяет HTTP-проверку либо функциональный тест. В ходе подготовки документа workflow не запускались и не перезапускались.

## 13. iOS, TestFlight и границы мобильной конфигурации

**КОД.** Локальная конфигурация:

- Name: TalkHint Secretary.
- Version: 0.1.0.
- iOS bundle identifier и Android package: `com.talkhint.secretaryclient.dev`.
- Scheme: `talkhintsecretaryclient`.
- Микрофон — для явной записи поручения.
- Background recording/playback в plugin-конфигурации выключены.

**ВЛАДЕЛЕЦ.** В ранее предоставленных метаданных загруженной Apple-сборки:

- App Store Connect app ID: `6826266326`.
- Binary bundle ID: `app.replit.talkhintsecretary`.
- Версия / build: 0.1.0 (2).
- Binary State: Validated.
- Minimum iOS: 16.4, arm64, iPhone/iPad.

Локальная конфигурация и идентичность управляемого Apple binary различаются. Это зафиксированное различие, не основание автоматически менять bundle ID. Текущую актуальность build, срок TestFlight-доступа и список тестировщиков в App Store Connect при подготовке документа не проверяли.

Изменение backend-контракта не всегда требует native build; изменение вшитого origin или клиентской логики не попадает в старый binary от перезапуска Metro. Подписание, загрузка Apple и публикация backend — отдельные процессы.

## 14. Проблемы и зависимости, которые надо учитывать

1. **Нет основного серверного кода.** Нельзя дать полный verified inventory main Engine, admin, OAuth и MCP.
2. **Неизвестна физическая topology.** Не установлен адрес «ещё одного сервера Engine».
3. **Не подтверждены точные model/voice.** Строковые поля и упоминание OpenAI не заменяют фактическую конфигурацию.
4. **Клиент не гарантирует серверную безопасность.** Owner scope, lease, constraints, token hashing и replay protection требуют основного кода.
5. **Внешний origin может быть изменён пользователем.** При диагностике нужен фактический адрес на устройстве.
6. **Нет свежей production-диагностики.** Исторический успешный вход — не healthcheck сегодняшнего дня.
7. **Нет рабочего аудиостенда здесь.** Sandbox нельзя выдавать за существующий Dev bench.
8. **Исторический APNs-блокер не переоценён.** Push readiness неизвестна.
9. **Статус main deployment не выводится из клиентского git.** Мобильный проект и backend обновляются отдельно.
10. **Цена и лимиты не установлены.** Без model IDs, тарифа телефонии и usage невозможно честно посчитать фактическую стоимость.

## 15. Что потребуется для полного описания основного backend

Это перечень недостающих материалов, а не разрешение выполнять работы:

- Подтверждённая ссылка на основной проект и read-only исходники server/admin/lab.
- Backend entry points и mounting маршрутов.
- Реализация `secretaryBackend` и `dialSecretaryTask`.
- Контракт общего Engine, граница process/service и используемый transport.
- Фактические model/voice IDs, STT/TTS/realtime цепочка без ключей.
- Перечень tools, MCP-серверов, OAuth scopes, правила approvals и idempotency.
- Схема БД, миграции и описание хранения/очистки без содержимого аккаунтов.
- Реестр webhooks и callback validation; сведения о телефонии без credentials.
- Deployment diagram, health checks, observability, retries, queues и recovery policy.
- Подтверждение, где находится существующий аудиостенд и как он вызывает тот же Engine.
- Актуальная таблица проверок: что проверено автоматически, вручную, на устройстве и в production.

После появления этих данных можно дополнить документ именно сведениями основного проекта. Переносить backend в мобильный workspace или создавать копию для этого не требуется.

## 16. Реестр источников

### Текущий исходный код

- `replit.md` — продуктовые границы и запреты.
- `artifacts/talkhint-secretary-mobile/README.md` — permanent backend и live contract.
- `src/api.ts`, `src/types.ts` — endpoints, payloads и типы ответов.
- `src/auth.tsx`, `src/browserApproval.ts`, `src/screens/SignInScreen.tsx` — handoff, сессия и timeout.
- `src/config.ts`, `src/storage.ts` — origin и локальное хранение.
- `src/callingPolicy.ts`, `src/screens/TaskDetailScreen.tsx` — LIVE/TEST и подтверждение.
- Экраны Prepare, Settings, Cards, History — пользовательские функции.
- `app.json`, `package.json` — мобильная конфигурация и зависимости.
- `server/serve.js` — раздача Expo static build.
- `artifacts/api-server/src/app.ts` и `src/routes/*` — шаблонный API.
- `lib/api-spec/openapi.yaml`, `lib/db/src/*` — шаблонная спецификация и DB-заготовка.
- `artifacts/mockup-sandbox/src/App.tsx` — preview компонентов.

### Предоставленные материалы и история

- Приложенный текст `Pasted--TalkHint-backend-backend--1792786528967_1792786528968.txt`: серверный handoff и описание Origin-исправления.
- Сообщение владельца об успешном повторном входе и скриншот `IMG_3655_1792787266463.png`.
- Предоставленные ранее Apple Build Metadata для 0.1.0 (2).
- Исторические отчёты проверок в этой переписке; не новые проверки.

## 17. Состав архива и безопасность

В архив включены этот документ в Markdown и самостоятельном HTML, реестр соединений CSV, а также контрольные суммы. HTML открывается без сервера и без внешних ресурсов; с телефона его удобно открыть из распакованного архива.

Исходные архивы приложения, скриншоты, исходники backend, node_modules, `.env`, приватные ключи, пароли, cookies, session tokens, database connection strings и содержимое аккаунтов **не включены**.

Ничего из перечисленного не переносилось и не развёртывалось. Созданы только файлы документации и исключение папки generated-artifacts из Git/deployment.


## Исходный Connections.csv — полный реестр
```csv
﻿component,destination,transport,evidence,status
Mobile client,https://talkhint.app/api/mobile-secretary/*,HTTPS JSON / Bearer,Current source,Implemented; current production paths not retested
Browser handoff,TalkHint existing login / Replit OIDC / Google,HTTPS browser + polling,Source + historical checks + owner,Owner confirmed login/logout/login
Mobile API,secretaryBackend(dialSecretaryTask) / common Engine,Internal transport unknown,External backend handoff,Not independently verified
Engine,OpenAI,Transport/model/voice unknown,External backend handoff,Exact live configuration unknown
Telephony,Twilio or existing carrier routing,Server-side; transport unknown,twilioNumber field + handoff context,No calls performed
Calendar UI,Mobile calendar API,HTTPS JSON / browser,Current source,Connection UI exists; account and access unverified
Template API,/api/healthz,HTTP JSON,Current source,Not main TalkHint backend
Expo static server,static-build files / manifests,HTTP,Current source,Delivery helper; not Engine
Mockup sandbox,Component previews,Vite / React,Current source,Not existing Secretary audio bench
Supabase/Twilio Agent MCP,Agent tools,Environment MCP,Environment snapshot,Not evidence of runtime app integration
Retell / ElevenLabs,No client integration found,None verified,Current client inspection,No working bench/voice-clone switch here

```

## Контрольные суммы оригинальных файлов
```
884bd84d7576605a256cb5369503a41b7f3ec77420e6f03cfdd5ab6a1a958e30  Connections.csv
33b3da153e838f6b19c8edf432ed7640b05ab05eaad444d65b2086c15800800f  README.md
d8f01a79172981e75f6c3b28266e36cc15c79644f8a002d9eaa45632bc6390e6  TalkHint_Backend_Overview.html

```
HTML сохранён без изменений в исходном ZIP, это ещё одно представление документа, не отдельный продуктовый каталог.
