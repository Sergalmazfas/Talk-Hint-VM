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
- **Нога владельца (RU→EN, свой голос):** `gpt-realtime` запускается в `outputMode: "text"` (`twilioBridge.ts`). Оба провайдера отдают звук **напрямую в формате линии 8 кГц μ-law** (лимит 120 КБ = 15 с, без `pcm24ToMulaw`; `pcm24ToMulaw` остаётся только для голоса модели OpenAI):
  - **Cartesia (`cartesiaStream.ts`, `twilioBridge.ts`) — потоковый режим WebSocket:** постоянное соединение `wss://api.cartesia.ai/tts/websocket` прогревается при старте ноги владельца; `translated_transcript_delta` подаются по мере прихода (по границам слов с `continue: true`, `isSafeEnglishDelta` проверяется на каждом куске; при `response_cancelled` во время воспроизведения — `clear` обеим ногам, отмена контекста `{ context_id, cancel: true }` и освобождение `ownerPlaybackTokens` **без обрыва звонка**, то же для ElevenLabs), `model_id: "sonic-3.6"`, `language: "en"`, `pcm_mulaw 8000`. Аудио-чанки уходят в Twilio сразу по 160 байт (20 мс) без `Buffer.concat` всей фразы. Следующая фраза начинает синтез по своему `context_id` до прихода `mark` предыдущей; воспроизведение остаётся строго последовательным без наложения.
  - **ElevenLabs (`cloneSpeech.ts`) — без изменений потоковости:** после `turn_completed` `/stream?output_format=ulaw_8000`, по умолчанию `eleven_flash_v2_5`; запасная `eleven_multilingual_v2` через `TRANSLATOR_ELEVENLABS_MODEL=eleven_multilingual_v2`.
  - **Телеметрия клона (`calls.metadata.translatorCloneTiming`):** для каждой фразы фиксируются `speechStoppedAtMs` (конец речи владельца) → `firstDeltaAtMs` (1-й текст перевода) → `firstByteAtMs` (1-й байт провайдера) → `firstTwilioPacketAtMs` (1-й пакет в Twilio) с дельтами `speechToFirstDeltaMs` / `speechToFirstByteMs` / `speechToFirstPacketMs` и p50/p95 в разборе звонка (`formatTranslatorCloneTimingLine`).
- **Клоны владельца (БД):** ElevenLabs (создан в Dev 26.09.2026 из записи 29.9 с, прилинкован в prod 26.09.2026) и Cartesia (создан в Dev 26.09.2026 из записи 21.1 с, прилинкован в prod 26.09.2026); в production `duration_ms = 0` из-за `link-existing`, метрики качества исходных записей (SNR/частота) в БД не хранятся.

### Путь звука и известные узкие места
1. **Телефон → модель (`mulawToPcm24`, `twilioBridge.ts`):** μ-law 8 кГц → PCM16 24 кГц 3-кратным повторением сэмпла (zero-order hold, без фильтра).
2. **Модель → клон:** для Cartesia — потоковый WebSocket по `translated_transcript_delta` (p50 от `speech_stopped` до 1-го пакета в Twilio **0.51 с** в Dev на 4 фразах, включая 3-предложенную); для ElevenLabs — прежнее ожидание `turn_completed` и буферизация ответа.
3. **Клон → линия:** прямой μ-law 8 кГц от провайдера по 160 байт / 20 мс (алиасинг `pcm24ToMulaw` для клона устранён; `pcm24ToMulaw` сохранён только для голоса модели OpenAI).

