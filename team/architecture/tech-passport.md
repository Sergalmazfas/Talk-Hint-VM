# Технический паспорт TalkHint

Актуальное описание серверных контуров и инвариантов. Изменения обновляются синхронно с кодом.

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

## Подсказчик во время звонка (Hint)

| Подсказчик | Wire id | Модель / режим | Вход и выход | Статус |
|---|---|---|---|---|
| DeepHint | `deepHint` | `gpt-5.6-terra` (`reasoning_effort: "none"`) | `fullConversation.slice(-24)` + план, ≤6 слов EN + RU | По умолчанию |
| RealHint | `liveHint` | `gpt-realtime-2.1` (`text`, `reasoning: "minimal"`) | `fullConversation.slice(-24)` + план, ≤6 слов EN + RU | Доступен |
| **KatHint** | `katHint` | `gpt-6-sol` (`/v1/responses`, `reasoning: "low"`, `max_output_tokens: 350`, stream, `prompt_cache_key`) | Вся карточка с коридором + весь разговор `Guest`/`Owner` (без `slice(-24)`), EN до ~15 слов (предел 20) + RU + опциональный `alt`; старт на раннем конце фразы Flux (`SharedHintSession`), учёт в общем `voiceMonthly` без блокировок. **KatHint: fallback на DeepHint выключен для опыта** (`KATHINT_FALLBACK_ENABLED=false` по умолчанию, код сохранён, включается одной настройкой); при сбое — пометка «KatHint: сбой», счётчик/причины в `calls.metadata.katHint` и отдельная строка в разборе звонка | **Опыт** (Dev, `tasks/ios/033.md`) |

---

## Переводчик (Translator)

### Контуры и настройки
- **PSTN-переводчик (звонок RU↔EN, `server/translation/twilioBridge.ts`, `server/routes.ts:1500–1565`):** изолированный двуногий мост Twilio Media Streams (`wss://<host>/translator-twilio-stream`), не пересекается с Deepgram и Hint.
- **Автономный iOS-канал (`server/translation/iosTranslator.ts`):** фиксированный RU↔EN поток PCM16 24 кГц (`gpt-realtime`), без выбора модели со стороны клиента.
- **Выбор голоса в настройках iOS (`ios/TalkHint/UI/SettingsViewController.swift`, `SessionStore.swift`):**
  - `translatorVoice`: мужской / женский голос модели OpenAI (`cedar` / `marin`) — влияет на голос модели (для собеседника в режиме озвучки; в режиме клона нога владельца всегда идёт только через клон).
  - `voiceProvider` (`TranslatorProvider`): **ElevenLabs** (по умолчанию) или **Cartesia**. Отдельной кнопки «голос модели вместо клона» в PSTN-переводчике нет: `server/routes.ts:1513–1527` жёстко требует готовый клон владельца (fail-closed без тихого fallback).

### Модель перевода и синтез клона (production)
- **Модель перевода:** `gpt-realtime` (`TRANSLATOR_SPIKE_MODEL || "gpt-realtime"`, `openaiRealtimeTranslator.ts:19`, `twilioBridge.ts:13`), `server_vad` (`threshold: 0.5`, `prefix_padding_ms: 300`, `silence_duration_ms: 500`), транскрипция входа `gpt-4o-mini-transcribe` (`openaiRealtimeTranslator.ts:282–288`). Адаптер `gpt-realtime-translate` (`openaiRealtimeTranslateAdapter.ts`) существует только в dev-стенде `/translator-spike`, в production не подключён.
- **Нога владельца (RU→EN, свой голос):** `gpt-realtime` запускается в `outputMode: "text"` (`twilioBridge.ts`). Оба провайдера работают в **едином потоковом режиме WebSocket** с прямым форматом линии **8 кГц μ-law** (лимит 120 КБ = 15 с, без `pcm24ToMulaw`; `pcm24ToMulaw` остаётся только для голоса модели OpenAI):
  - **Cartesia (`cartesiaStream.ts`, `twilioBridge.ts`):** постоянное соединение `wss://api.cartesia.ai/tts/websocket` (`sonic-3.6`, `pcm_mulaw 8000`, `context_id` + `continue: true/false`, `cancel: true`), прогревается при старте ноги владельца.
  - **ElevenLabs (`elevenLabsStream.ts`, `twilioBridge.ts`):** WebSocket `stream-input` (`output_format=ulaw_8000`, `eleven_flash_v2_5` по умолчанию; запасная `eleven_multilingual_v2` через `TRANSLATOR_ELEVENLABS_MODEL`), с заранее прогретым standby-сокетом для следующей фразы.
  - **Общий потоковый конвейер (`twilioBridge.ts`):** `translated_transcript_delta` подаются по границам слов по мере прихода (без ожидания `turn_completed`); `isSafeEnglishDelta` проверяется на каждом куске; отправка в Twilio идёт через монотонный pacer `createTwilioAudioPacer` без поштучного дрейфа `delay(20)` — 1-й чанк TTS отдаётся сразу целиком (по 160 байт подряд), дальше держится опережение ≥ 250 мс (не выше 1 с) по монотонной сетке `nextSendAt += 20` (одинаково для ElevenLabs и Cartesia, потокового и непотокового пути). Следующая фраза начинает синтез до прихода `mark` предыдущей при строго последовательном воспроизведении без наложения. При `response_cancelled` во время воспроизведения отправляется `clear` обеим ногам, освобождается `ownerPlaybackTokens` и отменяется только текущий контекст — **звонок не обрывается**, следующая фраза озвучивается как обычно.
  - **Телеметрия клона (`calls.metadata.translatorCloneTiming`, `translatorCloneCancelled`):** для каждой фразы фиксируются `speechStoppedAtMs` → `firstDeltaAtMs` → `firstByteAtMs` → `firstTwilioPacketAtMs`, а также `maxPacketGapMs` и `gapsOver40Ms` с p50/p95 и счётчиком отменённых фраз (`total`, `duringPlayback`) в разборе звонка (`hintSummary.ts`).
- **Клоны владельца (БД):** ElevenLabs (создан в Dev 26.09.2026 из записи 29.9 с, прилинкован в prod 26.09.2026) и Cartesia (создан в Dev 26.09.2026 из записи 21.1 с, прилинкован в prod 26.09.2026); в production `duration_ms = 0` из-за `link-existing`, метрики качества исходных записей (SNR/частота) в БД не хранятся.

### Путь звука и известные узкие места
1. **Телефон → модель (`mulawToPcm24`, `twilioBridge.ts`):** μ-law 8 кГц → PCM16 24 кГц 3-кратным повторением сэмпла (zero-order hold, без фильтра).
2. **Модель → клон:** оба провайдера — потоковый WebSocket по `translated_transcript_delta`: Cartesia p50 **0.51 с** / p95 **0.53 с**, ElevenLabs p50 **0.55 с** / p95 **0.76 с** от `speech_stopped` до 1-го пакета в Twilio (Dev, 4 фразы включая длинную).
3. **Клон → линия:** прямой μ-law 8 кГц от провайдера по 160 байт / 20 мс (алиасинг `pcm24ToMulaw` для клона устранён; `pcm24ToMulaw` сохранён только для голоса модели OpenAI).

