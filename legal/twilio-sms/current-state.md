# Текущее состояние TalkHint: номера Twilio, звонки, SMS и публичные страницы

Дата проверки (только чтение): **09.12.2026**.  
Номера телефонов, SID, ключи и EIN заменены на `[скрыто]`.

---

## 1. Номера Twilio: пул, выдача пользователю и владелец в коде

### Фактическое состояние в аккаунте Twilio (read-only API `GET /IncomingPhoneNumbers.json`, 09.12.2026)
- В основном аккаунте Twilio `[скрыто]` числится **7 входящих номеров** (все с возможностями `voice: true, sms: true, mms: true`).
- У **7 из 7** настроен `voice_url`; у **1 из 7** настроен `sms_url`; у **0 из 7** заданы `bundle_sid`, `address_sid`, `identity_sid`.

### Фактическое состояние в базе Dev (только чтение, 09.12.2026)
- Таблица `available_numbers` (`shared/schema.ts:438-449`) — пул номеров: **7 записей** (все `country = 'US'`):
  - `is_assigned = false`: **3** свободных номера (без `subaccount_sid`);
  - `is_assigned = true`: **4** назначенных номера (3 на основном аккаунте, 1 исторический с заполненным `subaccount_sid = [скрыто]`).
- Таблица `phone_numbers` (`shared/schema.ts:72-81`) — выданные пользователям номера: **4 записи** у **3 пользователей**:
  - `type = 'personal'`: **2** (у обоих заполнен `twilio_number_sid`);
  - `type = 'work'`: **2** (у обоих заполнен `twilio_number_sid`).

### Как номера хранятся, покупаются и выдаются в коде
- **Схема владения (`shared/schema.ts:72-81, 438-449`):**
  - В `available_numbers` лежат номера пула (`twilioNumber`, `twilioSid`, `subaccountSid`, `subaccountToken`, `subaccountName`, `isAssigned`, `country`).
  - В `phone_numbers` номер привязан к конкретному пользователю через `userId: varchar("user_id").notNull().references(() => users.id)` (`shared/schema.ts:74`) с типом `personal` или `work` (`shared/schema.ts:78`). В Twilio юридическим владельцем всех номеров остаётся один основной аккаунт TalkHint `[скрыто]` (отдельных Twilio subaccounts под клиентов не создаётся).
- **Просмотр и выдача пользователю:**
  - `GET /api/numbers` (`server/routes.ts:2997-3013`) — возвращает номера текущего авторизованного пользователя (`storage.getUserPhoneNumbers`).
  - `GET /api/numbers/available` (`server/routes.ts:3015-3039`) — отдаёт до 3 случайных свободных номеров из пула (`storage.getAvailableNumbers()`, `server/storage.ts:680-686`), не раскрывая токены.
  - `POST /api/numbers` (`server/routes.ts:3119-3143`) — назначает номер пользователю (`personal` или `work`) через `assignProfiles` (`server/callProfiles/assign.ts`) с проверкой существующего voice-номера через `inspectExistingVoiceNumber` (`server/twilioService.ts:33-39`).
  - `PUT /api/numbers/:id` (`server/routes.ts:3145-3155`) — обновляет название и `activePromptId` только владельцу номера (`owned.userId !== req.user!.id` → 404).
  - Автовыдача после оплаты подписки: `server/webhookHandlers.ts:120-144` берёт первый свободный номер из пула и вызывает `storage.assignNumber(number.id, userId, userName, 'personal')`.
  - Транзакционная выдача в `storage.assignNumber` (`server/storage.ts:693-805`): блокирует строку `FOR UPDATE NOWAIT`, помечает `available_numbers.is_assigned = true`, вставляет запись в `phone_numbers`, создаёт дефолтный промпт, асинхронно настраивает голосовой вебхук `configureVoiceWebhook` (`/twilio/voice` и `/twilio/status`, `server/twilioService.ts:106-151`) и запускает автопополнение пула.
- **Пул и автодокупка:**
  - `storage.checkAndReplenishPool` (`server/storage.ts:830-842`): если свободных номеров `< 3`, вызывает `purchaseFloridaNumber` (`server/storage.ts:844-890`).
  - `purchaseFloridaNumber` покупает новый US Local номер с кодами Флориды (`305`, `786`, `954`) прямо на **основной аккаунт** (`masterClient.incomingPhoneNumbers.create`, `subaccountSid: null`, `server/storage.ts:866-881`) и настраивает только `voiceUrl` (`https://${host}/twilio/voice`, без `smsUrl`).
  - Сервисные функции покупки/освобождения/поиска: `searchAvailableNumbers` (`server/twilioService.ts:41-67`, ищет `voiceEnabled: true, smsEnabled: true`), `purchasePhoneNumber` (`server/twilioService.ts:69-89`, задаёт только `voiceUrl`), `releasePhoneNumber` (`server/twilioService.ts:91-100`), `configureAllPoolWebhooks` (`server/twilioService.ts:213-241`).
  - Ручной посев пула: `POST /api/admin/seed-numbers` (`server/routes.ts:3086-3117`) из env `TWILIO_NUMBER_POOL`.
- **Определение владельца входящего звонка:** `server/routes.ts:1576-1595` ищет номер сначала в `phone_numbers` (выданный пользователю), затем в `available_numbers` (линейный пул).

---

## 2. Отправка и приём SMS, Messaging Service

- **Исходящая отправка SMS:** в коде ровно **2 места**, где вызывается `twilio(...).messages.create`:
  1. Уведомление о входящем звонке на `forwardingPhone` пользователя: `server/routes.ts:1711-1730` (строка `1719`, путь `"incoming_call_notification"`).
  2. Системный алерт мониторинга записи в БД: `server/writeHealthAlerter.ts:164-189` (строки `180-181`, путь `"write_health_alert"`).
- **Жёсткий карантин (отправка фактически отключена):** оба вызова обёрнуты в `sendSmsSafely` (`server/communications/safety.ts:48-54`). Функция **всегда** возвращает `{ sent: false, blocked: true, reasons: ["sender_readiness_unverified", "recipient_sms_consent_unverified", "suppression_check_unavailable"] }` и не открывает клиент Twilio. По комментарию в `server/communications/safety.ts:2`, намеренно нет никакого env/admin/client override. Статус готовности доступен админу через `communicationReadiness()` (`server/communications/safety.ts:26-36`, `sms.allowed: false`).
- **Входящие SMS:** в `server/` **нет** ни одного обработчика входящих SMS-вебхуков (поиск по `twilio/sms`, `MessagingResponse`, `SmsSid`, `MessageSid` не дал совпадений). Хотя у 1 из 7 номеров в Twilio исторически заполнен `sms_url`, сервер его не обрабатывает; при покупке новых номеров (`server/twilioService.ts:77-82`, `server/storage.ts:866-871`) `smsUrl` не задаётся.
- **Messaging Service:** в коде (`server/`, `shared/`) упоминаний `MessagingService` / `messagingServiceSid` **нет**.
- **Пользовательских SMS-функций** (переписка с брокером/клиентом, opt-in/opt-out, STOP/HELP, таблица suppression) в коде **нет**.

---

## 3. Статус регистрации A2P и Trust Hub в нашем аккаунте Twilio (read-only API, 09.12.2026)

Запросы выполнены только на чтение (`GET`) к официальным эндпоинтам Twilio для основного аккаунта `[скрыто]`:

| Ресурс Twilio API | Эндпоинт | Результат (09.12.2026) |
|---|---|---|
| Messaging Services | `GET https://messaging.twilio.com/v1/Services` | HTTP 200 · **0** записей |
| A2P Brand Registrations | `GET https://messaging.twilio.com/v1/a2p/BrandRegistrations` | HTTP 200 · **0** записей |
| A2P US Campaigns | (привязаны к Messaging Services) | **0** (нет Messaging Services) |
| Trust Hub Customer Profiles | `GET https://trusthub.twilio.com/v1/CustomerProfiles` | HTTP 200 · **0** записей |
| Trust Hub Trust Products (SHAKEN/STIR, CNAM, A2P) | `GET https://trusthub.twilio.com/v1/TrustProducts` | HTTP 200 · **0** записей |

**Итог по аккаунту:** ни Brand, ни Campaign, ни Messaging Service, ни Primary Compliance Profile (Trust Hub), ни SHAKEN/STIR, ни CNAM в аккаунте `[скрыто]` не зарегистрированы.

---

## 4. Что сейчас на `talkhint.app` в `/privacy`, `/terms`, `/support`

### Живая проверка `https://talkhint.app` (read-only `GET`, 09.12.2026)
- `GET https://talkhint.app/privacy` → **HTTP 200**, `text/html; charset=UTF-8`, 17 981 байт (`talkhint/public-site/index.html`).
- `GET https://talkhint.app/terms` → **HTTP 200**, `text/html; charset=UTF-8`, 17 981 байт (`talkhint/public-site/index.html`).
- `GET https://talkhint.app/support` → **HTTP 200**, `text/html; charset=UTF-8`, 17 981 байт (`talkhint/public-site/index.html`).

### Что фактически отображается пользователю и ревьюеру (код)
- Маршруты регистрируются в `server/publicSite.ts:48-51` — все три пути отдают единый SPA-файл `talkhint/public-site/index.html` с заголовками `Cache-Control: no-store` и `X-Robots-Tag: noindex, nofollow` (`server/publicSite.ts:36, 40`).
- В `server/publicSite.ts:27` прямо указано: `legal: { approvedPrivacyAvailable: false, approvedTermsAvailable: false, supportContactVerified: false }`, а в строках `28-31`: `sendsCalls: false, sendsSms: false, sendsCustomerEmail: false, booksCalendar: false`.
- В клиентском скрипте `talkhint/public-site/app.js:321-331` все три маршрута рендерят честные **заглушки «Publication pending»**:
  - `/privacy` (`app.js:322-324`): *«Privacy details are pending… The legal entity, data-handling disclosures, retention details and contact information have not been verified for publication… Do not treat this draft page as a complete privacy policy.»*
  - `/terms` (`app.js:325-327`): *«Terms are pending… The contracting entity, service terms, limitations and applicable contact details need owner verification… This page is not an approved legal agreement.»*
  - `/support` (`app.js:328-330`): *«Support details are pending… No support email or legal entity has been approved for publication… SMS and email delivery are not promised or implied by this page.»*
- В текущем виде эти страницы **не пройдут** проверку A2P 10DLC (коды отказов `30908`, `30919`, `30932`, `30933`, `30934`) и ревью каталогов.
