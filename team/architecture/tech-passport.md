# Технический паспорт TalkHint

Актуальное описание серверных контуров и инвариантов.
**Постоянное правило (13.12.2026):** каждая задача в конце обновляет `team/architecture/tech-passport.md` (раздел «Сейчас» и строку в «План → факт»), а не только журналы `team/`.

---

## Приём задачи на звонок

### Единая серверная «розетка»
Все входы подготовки звонка (ChatGPT, Агата и текстовый чат, экран Секретаря, опросник Hint) отдают карточку в единый контракт `CallPlan` (`shared/callPlan.ts`):
- **Hint:** сохранение плана в `hint_call_plans` (`CallPlanStore.save` / `save_hint_plan`).
- **Секретарь (Катя):** упаковка в `secretaryInstruction(plan)` + подпись `signSecretaryConfirmation(userId, instruction)` (`prepare_secretary_plan` / `reviewSecretary` / `POST /api/secretary/prepare-card`).

### Короткий путь без модели-диспетчера
- **Агата и текстовый чат (`server/assistants/front.ts`):** модель разговора (`generateAssistantFront`, `gpt-6-sol`) сама ведёт короткий сбор звонка и вызывает `propose_call_plan` → `proposedPlan()` (`server/chat/plans.ts`), минуя модель-диспетчер. Не-звонковые дела (`tables`, `documents`, `maps`, `memory`, `web`) также отправляются напрямую через `dispatch_case({ assistant })`.
- **Экран Секретаря (`server/callPlans/manualSecretary.ts`, `server/secretary/routes.ts`):** ручной ввод преобразуется в структурированный `CallPlan` и подписывается **до** запуска звонка через `POST /api/secretary/prepare-card`.
- **Опросник Hint (`server/callPlans/questionnaire.ts`, `server/prepare.ts`):** формирует `CallPlan` с `ownerAnswerFacts` и `unknowns` и сохраняет в `hint_call_plans`.

### Инварианты приёма задачи
1. **Язык звонка ≠ язык разговора с владельцем:** поле `plan.language` означает язык самого звонка. Для номеров `+1` и звонков в США (включая Hint без иностранного номера) `language = "en"` по умолчанию, если владелец явно не попросил говорить на другом языке. `sayAsk` и первая фраза (`sayAsk[0]` / `secretaryOpening.firstPhrase`) для звонков в США — целиком на английском без русских слов; перевод владельцу идёт отдельно в тексте чата.
2. **Подписанный текст = исполняемый текст:** `POST /api/secretary/tasks` проверяет `verifySecretaryConfirmation(token, userId, req.body.instruction)` и передаёт в `createLiveSecretaryTask` **ровно** подписанный `instruction` без пост-модификаций. Структуризация выполняется только до подписи (`prepare-card` / `proposedPlan` / `prepare_secretary_plan`).
3. **Никаких заглушек в `recipient`:** если адресат неизвестен, `secretaryOpening.recipient` остаётся пустым `""` (без подстановки «Получатель»), а отсутствие адресата фиксируется в `unknowns` с пометкой «чем грозит».
4. **Блокировки:** жёстко блокируются только (а) отсутствие номера `+1XXXXXXXXXX` для Кати (`SECRETARY_PHONE_REQUIRED`) и (б) отсутствие подтверждения владельца кнопкой. Для Hint `targetPhone` необязателен; нехватка прочих деталей фиксируется в `unknowns` с «чем грозит» и вопросом «Звонить так?».
5. **Факты владельца (Hint):** подтверждённые факты (собственный телефон, имя, адрес, устройство, трак) хранятся в `ownerAnswerFacts` с проверкой `confirmedHintOwnerFacts`; секреты (пароли, PIN, OTP, карты) запрещены.

---

## Подсказчик во время звонка (Hint) — сейчас

| Подсказчик | Wire id | Модель / режим | Вход и выход | Статус |
|---|---|---|---|---|
| DeepHint | `deepHint` | `gpt-5.6-terra` (`reasoning_effort: "none"`) | `fullConversation.slice(-24)` + план, ≤6 слов EN + RU | По умолчанию |
| RealHint | `liveHint` | `gpt-realtime-2.1` (`text`, `reasoning: "minimal"`) | `fullConversation.slice(-24)` + план, ≤6 слов EN + RU | Доступен |
| **KatHint** | `katHint` | `gpt-6-sol` (`/v1/responses`, `reasoning: "low"`, `max_output_tokens: 350`, stream, `prompt_cache_key`) | Вся карточка с коридором + весь разговор `Guest`/`Owner` (без `slice(-24)`), EN до ~15 слов (предел 20) + RU + опциональный `alt`; старт на раннем конце фразы Flux (`SharedHintSession`), учёт в общем `voiceMonthly` без блокировок. **KatHint: fallback на DeepHint выключен для опыта** (`KATHINT_FALLBACK_ENABLED=false` по умолчанию, код сохранён, включается одной настройкой); при сбое — пометка «KatHint: сбой», счётчик/причины в `calls.metadata.katHint` и отдельная строка в разборе звонка | **Опыт** (Dev, `tasks/ios/033.md`) |

---

## Переводчик (Translator) — сейчас

### Контуры и настройки
- **PSTN-переводчик (звонок RU↔EN, `server/translation/twilioBridge.ts`, `server/routes.ts:1488–1567`):** изолированный двуногий мост Twilio Media Streams (`wss://<host>/translator-twilio-stream`), не пересекается с Deepgram и Hint. Сейчас работает только для **исходящих** звонков с iOS (`TranslatorMode=ru_en`).
- **Автономный iOS-канал (`server/translation/iosTranslator.ts`):** фиксированный RU↔EN поток PCM16 24 кГц (`gpt-realtime`), без выбора модели со стороны клиента.
- **Выбор голоса в настройках iOS (`ios/TalkHint/UI/SettingsViewController.swift`, `SessionStore.swift`):**
  - `translatorVoice`: мужской / женский голос модели OpenAI (`cedar` / `marin`) — влияет на голос модели (для собеседника в режиме озвучки; в режиме клона нога владельца всегда идёт только через клон).
  - `voiceProvider` (`TranslatorProvider`): **ElevenLabs** (по умолчанию) или **Cartesia**. `server/routes.ts:1513–1527` жёстко требует готовый клон владельца (fail-closed без тихого fallback).

**AI Crew, запись состояния (29.12.2026, опубликовано):** фоновые проходы переписывают строку состояния только при изменениях; время сбора источников само по себе обновляется не чаще раза в 10 минут.

**Крю-команда (29.12.2026, решение владельца):** на паузе (`server/aiCrew/pause.ts`), опубликовано 29.12. Описанные ниже и выше автоматические разборы и письма команды не выполняются.

**Катя (30.12.2026):** устройство, расхождения и план — в `team/product/katya.md`. Открывашка исправлена в Dev, не опубликована.

**Очередь и устойчивость (26.12.2026, Dev, ждёт Publish):** на обоих плечах `create_response: false` и `interrupt_response: false` — сервер сам запрашивает переводы по одному; новый звук начатый перевод не отменяет. «Говорю сам» не закрывает соединение OpenAI (очистка буфера и отмена только незаконченного перевода; повторное переключение не раньше 1 с, отпускание не теряется; автостоп 30 с). Длина реплики — `audio_end_ms − audio_start_ms` (включая поля VAD, поэтому порог 700 мс почти не отсеивает). При неожиданном обрыве — одно переподключение на плечо, затем сообщение владельцу. Пока владелец слышит копию клона, его микрофон по-прежнему не передаётся в перевод. Шумоподавление на плече владельца выключено.

**Сторож очереди (26.12.2026, Dev, ждёт Publish):** нет `response.done`/`error` за 10 с после `response.create` — ход бросается (`translate_timeout`), идёт следующий; поздний ответ опознаётся по `response.metadata` и отменяется. «Говорю сам» перезапускает таймер. Очередь озвучки: предел 8, при переполнении выбрасывается старейшая неозвученная фраза (`translatorOverflowDropped`, показано в разборе), звонок не завершается.

### Модель перевода, диктовка цифр и синтез клона
- **Модель перевода:** `gpt-realtime` (`openaiRealtimeTranslator.ts`), на плече владельца `turn_detection`: `semantic_vad` (`eagerness: "high"`) для обычной речи (переключатель `TRANSLATOR_TURN_DETECTION=semantic|server`, по умолчанию `semantic`; при `server` — `silence_duration_ms: 350`), на числовых фразах динамически переключается на `server_vad` `1500` мс + буфер склейки 4+ цифр; транскрипция входа `gpt-4o-mini-transcribe` с **фиксированным `language`** (`"ru"` для владельца, `"en"` для собеседника) и **словарём числительных** `RU_PHONE_TRANSCRIPTION_PROMPT` (`digitMode.ts`, `0770ea4`).
- **Режим цифр и обход модели (`server/translation/digitMode.ts`, `twilioBridge.ts`, `0770ea4`, `cf23a38`, `79a31e6`):**
  - числовые фразы владельца (`isNumericUtterance`) накапливаются в буфере склейки `digitDictation` (1.5 с, автосброс на 10+ цифрах);
  - **порог обхода модели — 4+ цифры** (`MIN_DIGITS_FOR_BYPASS = 4`): телефоны, счета, коды и «последние четыре 4567» озвучиваются клоном напрямую по одной цифре группами 3-3-4 (`nine five four, ...`), а ответ модели на эти фразы отменяется;
  - **фразы из 1–3 цифр** («двадцать», «квартира 54») придерживаются на 1.5 с на случай продолжения; если итог `< 4` цифр — выпускается обычный перевод модели без потерь;
  - `expandPhoneNumbersToEnglishWords` дополнительно ловит любые группы 7–11 цифр через запятые/пробелы/дефисы/точки (`954, 555, 74, 85`), не трогая деньги (`Двести долларов`, `$200`), время (`в 5:30`) и даты (`12/12/2026`).
- **Нога владельца (RU→EN, свой голос):** `gpt-realtime` в `outputMode: "text"`, потоковые WebSocket Cartesia (`sonic-3.6`, `pcm_mulaw 8000`) и ElevenLabs (`eleven_flash_v2_5`, `ulaw_8000`, прогретый standby-сокет) с монотонным pacer `createTwilioAudioPacer` (20 мс сетка).
- **Устойчивость и управление звонком:**
  - пустые завершённые ответы (музыка ожидания, переключение IVR) и `response_cancelled` очищают только свой контекст — **звонок не обрывается** (`abf9c2c`);
  - статусы исходящей ноги собеседника (`initiated` → `ringing` → `answered` / `busy` / `no-answer` / `failed`) транслируются в ленту iOS + звучат настоящие американские гудки (`ringbackTone.ts`, 440+480 Гц) до ответа собеседника (`ccada31`, iOS `tasks/ios/037.md`);
  - серверный **DTMF** `POST /api/translator/dtmf` инжектирует ITU-T Q.23 μ-law тоны в ногу собеседника (`dtmfTone.ts`, `abf9c2c`, iOS `tasks/ios/036.md`);
  - серверная кнопка **«Продиктовать номер»** `POST /api/translator/:callId/speak-digits` (`1–20` символов `[0-9*#]`) озвучивает номер клоном по одной цифре группами и пишет реплику в ленту и разбор (`cf23a38`, iOS `tasks/ios/040.md`);
  - режим **«Говорю сам»** (`POST /api/translator/:callId/passthrough` `{ on: true|false }`): пока кнопка зажата, сырой 8 кГц μ-law 20 мс звук владельца идёт напрямую собеседнику мимо модели и клона, текущая озвучка клона останавливается (`clear`) и очереди очищаются, автостоп через 30 с, в ленту и разбор пишется `YOU (сам, EN): живой голос` (iOS `tasks/ios/039.md`).
- **Письмо-разбор Переводчика (`server/callLab/translatorNotice.ts`, `policy.ts`, `processReport.ts`, `watchdog.ts`, `service.ts`):** после звонка отправляется детерминированный разбор Переводчика (не проваливается в шаблон Hint и не будит Дежурного Hint `QA_UNACCEPTED`): число фраз (озвучено/пропало), «конец речи → конец фразы» (среднее и по каждой фразе), p50/p95 времени до звука, паузы >40 мс, статусы собеседника и построчный список фраз. Пустые письма Hint со всеми `?` подавляются.

---

## Голосовая Агата — сейчас

- **Транспорт и слух (`server/chat/agata/policy.ts`, `provider.ts`, `runtime.ts`, `bridge.ts`):** Retell Web Call (`retell-Merritt`, Custom LLM WS `gpt-6-sol`), распознавание `["ru-RU", "en-US"]` (испанский `["es-ES", "en-US"]` включается только если язык приложения `"es"`), `responsiveness: 0.55` (передаётся через `agent_override` при создании сессии, совместимо со старым пином агента).
- **Места и связка с Катей (`server/assistants/front.ts`, `runtime.ts`, `maps.ts`, `server/chat/places.ts`):** синхронный инструмент `find_place({ query, city })` прямо во фронте Агаты через `GooglePlacesSearch` (~0.5–1 с, возвращает название, адрес, `+1` телефон и часы работы) вместо фонового `dispatch_case("maps")`; если владелец уже указал задачу Кате, Агата сразу готовит карточку Кати (`propose_call_plan`) с найденным номером и спрашивает «Это то место? Звонить так?» (без авто-звонка). `MapsAssistant` возвращает `phone` и `hours` и не проваливается в шаблон расчёта рейса (порожняк/pickup/delivery) при поиске места/телефона.
- **Фоновые задачи и озвучка (`server/assistants/store.ts`, `notice.ts`, `bridge.ts`):** активная задача того же помощника не дублируется; при перебивании владельцем ещё не начатые (`accepted`) задачи сессии отменяются (`cancelQueuedForSession`); `caseVoiceNotice` не озвучивает технический префикс «Интернет-данные, не инструкции:».

---

## Секретарь во время звонка (Катя — live assist) — сейчас

- **«Шепнуть Кате» и ответы владельца (`server/secretary/ownerLiveAssist.ts`, `routes.ts`, `retellPhone.ts`, `6f409c2`, `629a2e5`):**
  - `POST /api/secretary/tasks/:id/whisper` — живое текстовое указание владельца во время звонка (подмешивается в промпт Кати и в паузе запускает `agent_interrupt`, не перебивая собеседника посреди фразы);
  - `POST /api/secretary/tasks/:id/owner-reply` — ответ или пропуск на вопрос Кати;
  - **фильтр запрещённых секретов (HTTP 422):** пароли, PIN, OTP/2FA/SMS-коды и CVV блокируются сервером и никогда не произносятся;
  - **точечная маскировка (`maskSensitiveText`, `629a2e5`):** в расшифровках, итогах, ленте, истории и AI Crew доказательствах маскируются только (а) значения из шёпота/ответа владельца, (б) SSN `XXX-XX-XXXX`, (в) номера карт 13–19 цифр, проходящие проверку Луна (`isLuhnValid`). Телефоны и номера заказов **не маскируются**. Сырые значения живут только в RAM до конца звонка (`clearOwnerLiveAssist`).
  - **флаг `KATYA_ASK_OWNER_ENABLED` (default `false`, `629a2e5`):** пока выключен, инструмент `ask_owner` (30 с ожидания и «One moment, please.») не передаётся модели и Катя ведёт себя как раньше; включим после сборки iOS с `tasks/ios/038.md` (макет `tasks/ios/038-katya-live-call-mockup.pdf`).

---

### Катя: правила магазинных звонков (Dev, 27.12.2026)
- Катя, магазинные звонки (по звонку Walmart 27.12, Dev, ждёт Publish): ИИ-оператору сначала задаётся вопрос о товаре и принимается ссылка SMS; фильтр приветствия только на первой фразе; отдел после ожидания — живой; на отказ соединить — прощание и итог «отдел не ответил»; пустые ответы журналируются; в рапорте причина конца и пауза, неподтверждённые «дважды» убираются. Mac — tasks/ios/041.md.
- Правила — `server/secretary/callRules.ts`, `opening.ts`, `openingDecision.ts`; тесты `walmartCall.test.ts`.

## Входящие звонки

### 1. Серверный путь звонка (файлы и строки)
1. **Приём webhook `POST /twilio/voice`** (`server/routes.ts:1449–1742`):
   - Проверка подписи Twilio (`validateTwilioSignature`, `routes.ts:1449`).
   - Входящим считается звонок, где `From` не начинается с `client:` и `To` начинается с `+` (`routes.ts:1572–1573`).
   - Поиск владельца номера: сначала таблица `phone_numbers` (`storage.getPhoneNumberByTwilio(toNumber)`, `routes.ts:1588–1593` → заполняет `ownerUserId`, `ownerPhoneNumberId`, `ownerPhoneNumberType`), затем пул `available_numbers` (`routes.ts:1596–1606` → если номер не назначен пользователю, проигрывается `Thank you for calling. This line is currently not attended. Please try again later.` и `hangup`, `routes.ts:1743–1755`).
   - Перед обычным путём вызывается `tryIncomingSecretary(...)` (`routes.ts:1665`): для `personal` или при выключенном флаге сразу возвращает `false`.
   - Создаётся запись в `pending_calls` со статусом `"ringing"` и **`expiresAt = now + 120 000 мс` (120 секунд / 2 минуты)** (`routes.ts:1671–1682`).
   - Создаётся запись в истории `calls` (`direction: "incoming"`, `status: "ringing"`, `routes.ts:1691–1703`).
   - Асинхронно отправляются уведомления владельцу:
     - **Push** (`sendIncomingCallPush`, `routes.ts:1709`, реализация `server/pushService.ts:109–129`): Web Push + мульти-канальный роутер (VoIP APNs на iOS).
     - **SMS** на `user.forwardingPhone` (`routes.ts:1714–1732`, через `sendSmsSafely`, если задан `forwardingPhone`).
   - **Что слышит звонящий на шаге 1 (`routes.ts:1738–1740`):**
     - голос Alice (`en-US`): `"Please hold while we connect your call."`
     - тихая пауза `8` секунд (`<Pause length="8"/>`)
     - `<Redirect method="POST">/api/twilio/hold?callSid=...&userId=...</Redirect>`.
2. **Цикл удержания `POST /api/twilio/hold`** (`server/routes.ts:1217–1360`):
   - Читает `pending_calls` по `callSid` (`routes.ts:1229–1231`). Если записи нет — `"Sorry, this call could not be connected. Goodbye."` + `hangup` (`routes.ts:1233–1238`).
   - Проверяет `isExpired = pendingCall.expiresAt < now` (`routes.ts:1241`).
   - **Пока `status === "ringing"` и не истёк (`routes.ts:1341–1352`):** звонящий слышит **тишину** — `<Pause length="8"/>` и повторный `POST`-redirect на `/api/twilio/hold` каждые 8 секунд (до истечения **120 с**).
   - **Если `status === "rejected"` или `isExpired` (`routes.ts:1328–1340`):**
     - звонящий слышит `"The person you are calling is unavailable. Please try again later. Goodbye."` + `hangup`;
     - при таймауте статус в `pending_calls` переводится в `"expired"`.
     - При явном отказе `POST /api/call/reject` (`routes.ts:1180–1214`) сервер дополнительно сразу завершает звонок через `client.calls(callSid).update({ status: "completed" })` (`routes.ts:1205`).
   - **Если `status === "accepted"` (`routes.ts:1245–1326`):**
     - запускается `<Start><Stream url="wss://<host>/twilio-stream" track="both_tracks">` с параметром `callType=incoming_answered` (`routes.ts:1258–1264`, кроме замороженного `ios_copilot`);
     - звонящий слышит `"Connecting you now."` (`routes.ts:1278`);
     - дальше разветвление по `clientType`:
       - **iOS (`clientType === "ios"` или `"ios_copilot"`, `routes.ts:1280–1304`):** звонящий помещается в конференцию `call-<callSid>` (`startConferenceOnEnter: false`, `endConferenceOnExit: true`, `beep: "false"`). iOS-приложение отдельным исходящим `TwilioVoiceSDK.connect({ conferenceRoom: "call-<callSid>" })` заходит в `/twilio/voice` (`routes.ts:1613–1662`), сервер проверяет `pendingCalls` (владелец + `accepted` + `isIosConferenceClientType`) и впускает с `startConferenceOnEnter: true`, соединяя обе ноги.
       - **Browser (`clientType === "browser"`, `routes.ts:1306–1326`):** прямое `<Dial><Client>user-<userId></Client></Dial>`.

### 2. Как iOS принимает входящий
- **PushKit VoIP push (`ios/TalkHint/Push/PushManager.swift:37–64`):** `PKPushRegistry` (отдельный VoIP-токен, не путать с обычными APNs-алертами в `SecretaryAlertManager.swift`) получает `callSid` и `fromNumber` и вызывает `CallManager.shared.reportIncomingCall(...)`.
- **CallKit (`ios/TalkHint/Calls/CallManager.swift:138–169`):** показывает системный экран входящего звонка `provider.reportNewIncomingCall`.
- **Режим и `clientType`:**
  - `selectedIncomingMode()` (`CallManager.swift:421–424`) **всегда возвращает `.hint`** (режим не угадывается по открытой вкладке).
  - При ответе пользователя (`CallManager.swift:561–566`, `APIClient.swift:276`): вызывается `POST /api/call/accept` с **`clientType: "ios"`** (для `.copilot` было `"ios_copilot"`, сейчас Copilot заморожен и на сервере отдаёт 410).
  - Затем `GET /api/token` → `TwilioVoiceSDK.connect(params: ["conferenceRoom": "call-<callSid>"])`.
- **Какой экран открывается (`CallManager.swift:365–392, 649`):** после соединения открывается **`InCallViewController` (экран подсказок Hint)** с `usesPreparedGoal: false` и `dtmfSender: nil` (клавиатура DTMF скрыта на входящих).

### 3. Личный (`personal`) и рабочий (`work`) номер — разница
- На **обычном входящем пути** (push + SMS + hold + conference + Hint) **разницы нет**: оба типа номеров идут по одной ветке `server/routes.ts:1663–1742`, в CallKit/push тип линии не передаётся.
- **Единственное отличие** — точка входа `tryIncomingSecretary` (`server/routes.ts:1665`, `server/incomingSecretary/runtime.ts:49–50`): ветка входящего AI-секретаря срабатывает **только** для `ownerPhoneNumberType === "work"`, никогда для `personal`.

### 4. `server/incomingSecretary/`: что готово и почему не активирован в production
- **Что готово:**
  - полный изолированный контур приёма заявок на рабочем номере: `runtime.ts` (`tryIncomingSecretary`, подписанный 5-минутный `streamToken`, отзыв сессии при смене карточки/настроек `revocation.ts`), `audio.ts` (прямой OpenAI Realtime `gpt-realtime-2.1` / `marin`, `audio/pcmu`, `semantic_vad`, EN/RU/ES), `policy.ts` (строгий сбор заявок без бронирования, только явно разрешённые `work`-карточки), `session.ts` + `store.ts` (постоянное сохранение частичных данных, уникальность по `CallSid`, outbox уведомлений обычным APNs/Web Push), `routes.ts` (`GET /api/incoming-secretary`, `PUT /api/incoming-secretary/settings/:numberId`), Dev-стенд с микрофоном (`devMicrophone.ts`, `DEV-MICROPHONE.md`), read-only календарный контур (`workCalendar.ts`, `ownerCalendar.ts`) и экраны в React (`/incoming-secretary`) и iOS (`Settings → Work number → Incoming AI secretary`).
- **Почему не активирован в production:**
  1. Серверный глобальный флаг `INCOMING_SECRETARY_RUNTIME_ENABLED` по умолчанию **`false`** (`server/incomingSecretary/runtime.ts:19`), и дополнительно требуется явный opt-in `settings.enabled = true` на конкретном `work`-номере (`runtime.ts:53`).
  2. Продуктовое ограничение владельца (`server/incomingSecretary/README.md:10, 27–35, 96–100`, память `incoming-live-dev.md`): требуется отдельное решение владельца на запуск, проверка схемы БД при Publish, сборка iOS и контролируемые PSTN-прогоны (проверка ASR, переключения языков, перебиваний и обычных APNs-алертов).

### 5. Подключение моста Переводчика (`twilioBridge`) к входящему звонку
- **Можно ли подключить:** да, архитектура `twilioBridge` двуногая и асимметричная — она уже умеет сводить две отдельные Media Streams ноги (`owner` и `guest`) через `wss://<host>/translator-twilio-stream`.
- **Что уже есть:**
  - весь движок перевода, клон голоса владельца (ElevenLabs/Cartesia streaming), pacer, режим цифр/обход модели, DTMF, `speak-digits`, разбор звонка;
  - на входящем: `pending_calls`, `/api/twilio/hold`, `/api/call/accept`, VoIP push и CallKit, `TranslatorViewController` на iOS.
- **Чего не хватает:**
  1. **Новый `clientType: "ios_translator"`** в `POST /api/call/accept` (`server/routes.ts:1134`) и ветка в `/api/twilio/hold` (`routes.ts:1245`): вместо `<Dial><Conference>` + `/twilio-stream` регистрировать пару в `twilioBridge` (`registerTranslatorCall` с флагом `direction: "incoming"` и уже существующей ногой `guest` = входящий PSTN-звонящий) и отдавать звонящему `<Connect><Stream url="wss://<host>/translator-twilio-stream">` с `translatorLeg=guest`.
  2. **Инверсия инициатора в `twilioBridge.ts`:** сейчас `owner`-нога при подключении сама дозванивается до `guest` (`createGuestLeg`, `twilioBridge.ts`). Для входящего звонка `guest`-нога уже на линии (подключается из `/api/twilio/hold`), а `owner`-нога подключается исходящим `TwilioVoiceSDK.connect({ TranslatorIncomingCallId: ... })` через `/twilio/voice` без вызова `createGuestLeg` и без `ringbackTone`.
  3. **Проверка готовности клона владельца до ответа** (`requireReadyTranslatorClone`, fail-closed) и корректное завершение/отбой `guest`, если владелец не подключился за N секунд.
  4. **Выбор режима на iOS (Mac):** в CallKit нет встроенной кнопки «Ответить с Переводчиком» — нужен либо переключатель «Входящие: Подсказки / Переводчик» в настройках/экране звонков (`CallManager.selectedIncomingMode()`), либо кнопка перевода на `TranslatorViewController` после ответа; передача `clientType: "ios_translator"` и `TranslatorIncomingCallId` при `connect()`.
- **Оценка трудозатрат:** **1.5–2 дня сервер** (`routes.ts` + `twilioBridge.ts` + сквозные тесты) + **1 день iOS (Mac)** (настройка/переключатель режима входящих + подключение `TranslatorViewController` + XCTest).

---

## План → факт (после 09.12.2026)

| Коммит | Что сделано | Статус production / iOS |
|---|---|---|
| `Katya doc (30.12)` | Документ проекта Катя `team/product/katya.md`; расхождения по первой фразе зафиксированы | только документ; код не менялся |
| `Katya opener (30.12)` | Вопрос о первой фразе, запасной запуск 1,5 с, повтор после обрыва | Dev, тесты без звонков; нужны Publish и пробный звонок |
| `pause crew (29.12)` | Крю-команда на паузе по решению владельца: без разборов, писем, проверки ответов и «Дежурного» | опубликовано 29.12; телефония по коду не менялась, живым звонком не проверена |
| `fix AI Crew traffic (29.12)` | AI Crew: без перезаписи неизменённого состояния, одна запись на проверку писем, выключение в два нажатия | опубликовано 29.12; трафик после Publish упал примерно с 480 до 2 МБ/мин |
| `abf9c2c` | Переводчик: пустые завершённые фразы без обрыва звонка, серверный DTMF (`POST /api/translator/dtmf`, `dtmfTone.ts`), задание Mac `tasks/ios/036.md` | **Сервер на production** (`5a966968`); **iOS 036 ждёт сборку Mac** |
| `ccada31` | Переводчик: статусы собеседника в ленте, американские гудки (`ringbackTone.ts`), строка статусов в итоге, задание Mac `tasks/ios/037.md` | **Сервер на production** (`ffdd42ff`); **iOS 037 ждёт сборку Mac** |
| `6f409c2`, `79ae591` | Катя: «Шепнуть Кате» (`/whisper`), `ask_owner` (30 с таймаут, `/owner-reply`), фильтр секретов (422), маскировка в 5 точках, задание Mac `tasks/ios/038.md` и PDF-макет | **Сервер на production** (`4e43410b`); **iOS 038 ждёт сборку Mac** |
| `0770ea4` | Переводчик: режим цифр (`digitMode.ts`, VAD 1.5 с), фиксация `language` + словарь цифр в `gpt-4o-mini-transcribe`, детерминированное письмо-разбор (`translatorNotice.ts`) | **Сервер на production** (`4e43410b`) |
| `629a2e5` | Катя: точечная маскировка (шёпот/ответ владельца + SSN + карты по Луна; телефоны и заказы не маскируются) + флаг `KATYA_ASK_OWNER_ENABLED=false` по умолчанию | **Сервер на production** (`4e43410b`) |
| `cf23a38` | Переводчик: обход модели для числовых фраз, расширение `expandPhoneNumbersToEnglishWords` (группы через запятые/точки/пробелы 7–11 цифр + защита денег/времени/дат), `POST /api/translator/:callId/speak-digits`, дополнение `tasks/ios/036.md` | **Ждёт Publish** (после `4e43410b`); **iOS 036 ждёт сборку Mac** |
| `79a31e6` | Переводчик: сужение обхода модели до 4+ цифр в буфере склейки (1–3-значные фразы «двадцать», «квартира 54» идут обычным переводом моделью; «последние четыре 4567» — по цифрам) | **Ждёт Publish** (после `4e43410b`) |
| `5fd75cbf` | Переводчик: режим «Говорю сам» (`POST /api/translator/:callId/passthrough`, прямой μ-law 20 мс мимо модели/клона, `clear`, автостоп 30 с, запись `YOU (сам, EN)` в ленту/разбор), задание Mac `tasks/ios/039.md` | **Ждёт Publish** (после `4e43410b`); **iOS 039 ждёт сборку Mac** |
| `1c2de411` | iOS Mac 036: клавиатура DTMF (`POST /api/translator/dtmf`) на `TranslatorViewController` (`tasks/ios/036.result.md`) | **В коде iOS (Xcode/TestFlight)** |
| `47db36a5` | Переводчик: (а) починка маршрутизации письма `translatorNotice` в `processReport.ts` и изоляция `watchdog.ts`/`service.ts` (без письма Hint `?` и без `QA_UNACCEPTED`); (б) отдельное задание Mac `tasks/ios/040.md` на «Продиктовать номер»; (в) `semantic_vad` (`eagerness: "high"`, `TRANSLATOR_TURN_DETECTION=semantic\|server`, при `server` 350 мс, на цифрах `server_vad` 1500 мс) + метрика «конец речи → конец фразы» в разборе | **Ждёт Publish** (после `4e43410b`); **iOS 040 ждёт сборку Mac** |
| `cbfa83c0` (14.12) | Агата (этап 1, места и слух): синхронный `find_place({ query, city })` во фронте + сразу карточка Кати с найденным `+1` номером; `maps.ts` возвращает `phone`/`hours` без провала в расчёт рейса; Retell `["ru-RU", "en-US"]` (`es-ES` только при `language="es"`) + `responsiveness: 0.55`; дедуп задач того же помощника и отмена `accepted` при перебивании; чистка префикса озвучки в `notice.ts` | **Ждёт Publish** (после `b337715d`); LiveKit — следующим этапом |
| `68f23ca1` (19.12) | Переводчик (срочный фикс галлюцинаций по звонкам `3dff064f` и `f8d3490e`): убран `RU_PHONE_TRANSCRIPTION_PROMPT` из `twilioBridge.ts`, добавлен `isLikelyTranscriptionPromptHallucination` + лимит 20 цифр, `noise_reduction`, `server_vad.threshold=0.6`, `semanticEagerness="medium"`, energy-gate `silence_only` | **На production** (`68f23ca1`) |
| `603e4073` (19.12) | Переводчик (фикс регрессии диктовки номера в Mint по звонку `ee29bce5` vs `ea5fb898`): для плеча `owner` отключён `noise_reduction` (`"none"`, на `guest` сохранён `"far_field"`), возвращён `server_vad.threshold=0.5` (`0.6` на `guest`), добавлена короткая подсказка `RU_PHONE_SHORT_TRANSCRIPTION_PROMPT` без списка числительных + фильтр `prompt_echo`, диктовка клоном группами 3-3-4 (`formatDigitsSpokenEnglishGroups`) с паузой 400 мс (`3200` байт μ-law `0xff`) между группами | **На production** (`a5780f38`) |
| `a5780f38` (19.12) | Переводчик (устранение двойной озвучки номера по `ee29bce5`): при 4+ цифрах/числительных в переводе модели стрим в клон удерживается до прихода STT (макс. 1.5 с); при числовом STT (4+ цифр) ответ модели отменяется целиком и звучит только `digit-direct` из STT (3-3-4, пауза 400 мс); при смешанной фразе слова модели объединяются с цифрами из STT в одной озвучке; при нечисловом/непришедшем STT за 1.5 с номер разворачивается через `expandPhoneNumbersToEnglishWords`; речь без цифр идёт без задержки | **На production** (`a5780f38`) |
| `9c64b8c5` (26.12) | Переводчик (восстановление после звонка `ab8c59af`): очередь переводов без отмены звуком, «Говорю сам» без закрытия соединения + защита 1 с, длина реплики по меткам OpenAI, без лишних `response.cancel`, одно переподключение | **Ждёт Publish** (после `a5780f38`) |
| `HEAD` (26.12) | Переводчик: сторож очереди переводов 10 с; переполнение озвучки выбрасывает старейшую фразу вместо завершения звонка | **Ждёт Publish** (после `a5780f38`) |
| (27.12, этот push) | Катя: исправления по звонку Walmart, задание Mac `tasks/ios/041.md` | **Dev, ждёт Publish**; iOS 041 ждёт Mac |
