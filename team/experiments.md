# Журнал экспериментов (TalkHint)

Формат: дата · что поменяли · что ожидали · что получили.

---

## 09.12.2026 — Фикс звука «урывками» в Переводчике: монотонный pacer с опережением 250 мс и метрики пауз (Dev)

- **Причина (по разбору production-звонков `CAf5e764`, `CA0cd3e4` после `0f824560`):** `translatorCloneCancelled` = 0 во всех 3 звонках; причиной «урывками» был поштучный `await delay(20)` после каждого 160-байтового пакета (`setTimeout(20)` реально спал 22–26 мс, отдавая звук на 15–30% медленнее реального времени в пустой буфер Twilio).
- **Что поменяли (`server/translation/twilioBridge.ts`, `server/callLab/hintSummary.ts`; модель, VAD, провайдеры, форматы, БД и production не трогали; Publish владельца):**
  - Внедрён `createTwilioAudioPacer` (одинаково для ElevenLabs и Cartesia, потокового и непотокового пути): 1-й чанк TTS отдаётся в Twilio целиком по 160 байт подряд (до 1 с опережения), дальше поддерживается опережение ≥ 250 мс (не выше 1 с) по монотонной сетке `nextSendAt += 20` (`performance.now()`, без накопленного дрейфа).
  - В `calls.metadata.translatorCloneTiming` добавлены `maxPacketGapMs` и `gapsOver40Ms` по каждой фразе + агрегаты `maxPacketGapP50Ms`, `maxPacketGapP95Ms`, `gapsOver40MsTotal` и вывод в `formatTranslatorCloneTimingLine`.
- **Что получили (Dev, `tsc` PASS, `vitest` 65/65 PASS; живой прогон длинной фразы из 3 предложений через `handleTranslatorTwilioStream` + `gpt-realtime`, записи 8 кГц μ-law в `generated-artifacts/pacer-verify/`, не в Git):**
  - **ElevenLabs (`eleven_flash_v2_5`):** 586 пакетов (**11.70 с**), до 1-го пакета **~0.36 с**, `maxPacketGapMs = 32 мс`, **`gapsOver40Ms = 0`**.
  - **Cartesia (`sonic-3.6`):** 644 пакета (**12.88 с**), до 1-го пакета **~0.46 с**, `maxPacketGapMs = 37 мс`, **`gapsOver40Ms = 0`**.
  - Отмена во время озвучки (`response_cancelled`) по-прежнему шлёт `clear` обеим ногам и не обрывает звонок.

---

## 09.12.2026 — ElevenLabs в потоковом режиме WebSocket `stream-input` (как у Cartesia, Dev)

- **Что поменяли (модель `gpt-realtime`, VAD, БД и production не трогали; Publish владельца):**
  - `server/translation/elevenLabsStream.ts`: WebSocket `stream-input` (`eleven_flash_v2_5` по умолчанию + env `TRANSLATOR_ELEVENLABS_MODEL`, `output_format=ulaw_8000`), заранее прогретый standby-сокет для следующей фразы, проверка `isSafeEnglishDelta` на каждом куске, отмена закрытием сокета без влияния на звонок.
  - `server/translation/twilioBridge.ts`: ElevenLabs подключён к тому же потоковому конвейеру, что и Cartesia (`translated_transcript_delta` без ожидания `turn_completed`, сразу в Twilio по 160 байт / 20 мс без `Buffer.concat`, параллельный синтез до `mark`, `response_cancelled` без обрыва звонка, 4-точечные замеры в `calls.metadata.translatorCloneTiming` + p50/p95).
- **Что получили (Dev, `tsc` PASS, `vitest` 65/65 PASS; живой прогон через `gpt-realtime` + клон владельца ElevenLabs, 8 образцов До/После в `generated-artifacts/elevenlabs-streaming-samples/`, не в Git):**
  - Короткая 1: ДО **0.60 с** → ПОСЛЕ **0.46 с** (текст 0.30 с → 1-й байт 0.46 с → Twilio 0.46 с).
  - Короткая 2: ДО **0.65 с** → ПОСЛЕ **0.55 с** (текст 0.33 с → 1-й байт 0.55 с → Twilio 0.55 с).
  - Короткая 3: ДО **0.80 с** → ПОСЛЕ **0.57 с** (текст 0.42 с → 1-й байт 0.57 с → Twilio 0.57 с).
  - Длинная: ДО **1.11 с** → ПОСЛЕ **0.76 с** (текст 0.58 с → 1-й байт 0.76 с → Twilio 0.76 с; −0.35 с).
  - **Итог (4 фразы, от `speech_stopped` до 1-го пакета в Twilio):** ДО p50 **0.65 с** / p95 **1.11 с** → ПОСЛЕ p50 **0.55 с** / p95 **0.76 с** (цель ≤ 1.0 с выполнена и по p50, и по p95).
  - **Пауза 0.6 с + продолжение (`handleTranslatorTwilioStream` + `gpt-realtime` + ElevenLabs WebSocket):** `status=cancelled reason=turn_detected`, звонок остался жив (`alive: true`), новая фраза полностью озвучена (`168` пакетов μ-law 8 кГц = 3.36 с, `mark: translation-owner-2`).

---

## 09.12.2026 — Фикс перед Publish: `response_cancelled` во время озвучки клона больше не обрывает звонок (Cartesia и ElevenLabs, Dev)

- **Проблема (блокировала Publish `3e05da18`):** при `response_cancelled` во время активного воспроизведения клона (`playbackStarted`) вызывался `finishBridge(true, ...)`, обрывая звонок. При потоковом старте Cartesia через 0.5 с это происходило бы на каждой паузе владельца с продолжением речи.
- **Что поменяли (`server/translation/twilioBridge.ts`, `server/callLab/hintSummary.ts`; БД и production не трогали; Publish владельца):**
  - При `response_cancelled` во время воспроизведения (и для Cartesia, и для ElevenLabs): отправляется `clear` обеим ногам, освобождается `ownerPlaybackTokens` / `cloneMarkWaiters`, отменяется текущий контекст/abort, **звонок НЕ завершается** (`finishBridge` убран), следующая фраза владельца переводится и озвучивается как обычно.
  - В `calls.metadata` добавлен счётчик `translatorCloneCancelled: { total, duringPlayback }` (и дублируется в `translatorCloneTiming.cancelled`), в разборе звонка (`hintSummary.ts`) — строка `Отменено фраз клона: N (во время озвучки: M).`.
- **Что получили (Dev, `tsc` PASS, `vitest` 64/64 PASS):**
  - Юнит-тесты подтвердили сохранение звонка и озвучку следующей фразы после `clear` во время воспроизведения для обоих путей (Cartesia и ElevenLabs).
  - Живой прогон в Dev (`handleTranslatorTwilioStream` + `gpt-realtime` + Cartesia WebSocket: фраза → пауза 0.6 с → продолжение): `gpt-realtime` выдал `response.done status=cancelled reason=turn_detected`, звонок остался жив (`ownerClosed: undefined, guestClosed: undefined`), новая фраза полностью озвучена (`184` пакета μ-law 8 кГц = 3.68 с, `mark: translation-owner-2`).

---

## 09.12.2026 — Cartesia в потоковом режиме WebSocket (переводчик начинает говорить во время перевода, только Cartesia, Dev)

- **Гипотеза владельца:** переводчик со своим голосом начинает говорить, пока перевод ещё дописывается. Цель: от конца фразы владельца до 1-го звука Cartesia в линии **p50 ≤ 1.0 с**. ElevenLabs, `gpt-realtime`, VAD, БД и production не трогались; Publish владельца.
- **Что поменяли:**
  - `server/translation/cartesiaStream.ts`: постоянный WebSocket-клиент `wss://api.cartesia.ai/tts/websocket` (`sonic-3.6`, `pcm_mulaw 8000`, `context_id` + `continue: true/false`, `cancel: true`), проверка `isSafeEnglishDelta` на каждом куске.
  - `server/translation/twilioBridge.ts`: для Cartesia подаём `translated_transcript_delta` по границам слов сразу (не ждём `turn_completed`), аудио-чанки режем по 160 байт (20 мс) и шлём в Twilio сразу без `Buffer.concat` всей фразы; следующая фраза открывает свой `context_id` и синтезируется до `mark` предыдущей (воспроизведение строго последовательно без наложения); `response_cancelled` отменяет контекст (до старта тихо, во время воспроизведения `clear` + fail-closed). В `calls.metadata.translatorCloneTiming` сохраняются 4 точки (`speechStoppedAtMs` → `firstDeltaAtMs` → `firstByteAtMs` → `firstTwilioPacketAtMs`) + p50/p95 в `hintSummary.ts`.
- **Что получили (Dev, `tsc` PASS, `vitest` 64/64 PASS; живой прогон через `gpt-realtime` + клон владельца Cartesia, 3 короткие + 1 длинная из 3 предложений, образцы в `generated-artifacts/cartesia-streaming-samples/`, не в Git):**
  - Короткая 1: ДО **0.83 с** → ПОСЛЕ **0.51 с** (текст 0.32 с → 1-й байт 0.51 с → Twilio 0.51 с).
  - Короткая 2: ДО **1.02 с** → ПОСЛЕ **0.46 с** (текст 0.22 с → 1-й байт 0.46 с → Twilio 0.46 с).
  - Короткая 3: ДО **0.96 с** → ПОСЛЕ **0.51 с** (текст 0.25 с → 1-й байт 0.51 с → Twilio 0.51 с).
  - Длинная (3 предл., 12 с звука): ДО **1.75 с** (перевод 0.69 с + HTTP 1.05 с) → ПОСЛЕ **0.53 с** (текст 0.30 с → 1-й байт 0.53 с → Twilio 0.53 с; **−1.22 с / −70%**).
  - **Итог (4 фразы, от `speech_stopped` до 1-го пакета в Twilio):** ДО p50 **0.96 с** / p95 **1.75 с** → ПОСЛЕ p50 **0.51 с** / p95 **0.53 с** (цель ≤ 1.0 с выполнена в Dev с запасом 2×).

---

## 09.12.2026 — Переводчик со своим голосом: прямой формат линии `ulaw_8000` + `eleven_flash_v2_5` + замеры клона (Dev)

- **Что поменяли (модель `gpt-realtime`, VAD, очередь и БД не трогали; Publish владельца):**
  - `server/translation/cloneSpeech.ts`: добавлена поддержка формата линии 8 кГц μ-law напрямую от провайдера — ElevenLabs `?output_format=ulaw_8000` с моделью `eleven_flash_v2_5` по умолчанию (запасная `eleven_multilingual_v2` через env `TRANSLATOR_ELEVENLABS_MODEL=eleven_multilingual_v2` без правки кода) и Cartesia `encoding: "pcm_mulaw", sample_rate: 8000` (`sonic-3.6`). Путь Секретаря (`pcm_24000` по умолчанию) сохранён без изменений.
  - `server/translation/twilioBridge.ts`: клон переводчика больше не проходит через `pcm24ToMulaw` (отправка напрямую по 160 байт = 20 мс; `pcm24ToMulaw` оставлен только для голоса модели OpenAI). Для каждой фразы клона в `calls.metadata.translatorCloneTiming` пишутся `firstByteMs` и `firstTwilioPacketMs` отдельно по ElevenLabs и Cartesia.
  - `server/callLab/hintSummary.ts`: добавлена строка разбора `Клон переводчика: ... p50 / p95`.
- **Что получили (Dev, `tsc` PASS, `vitest` 62/62 PASS; 3 живые фразы клоном владельца в 8 кГц μ-law, файлы в `generated-artifacts/translator-voice-samples/`, не в Git):**
  - **ElevenLabs ДО** (`eleven_multilingual_v2` + `pcm24→mulaw`): 1-й байт **598 / 239 / 282 мс** (p50 282 мс), весь буфер **643 / 273 / 344 мс** (p50 344 мс).
  - **ElevenLabs ПОСЛЕ** (`eleven_flash_v2_5` + нативный `ulaw_8000`): 1-й байт **408 / 111 / 116 мс** (p50 **116 мс**, −59%), весь буфер **512 / 180 / 178 мс** (p50 **180 мс**, −48%).
  - **Cartesia ДО** (`sonic-3.6` + `pcm24→mulaw`): 1-й байт **988 / 120 / 143 мс** (p50 143 мс), весь буфер **1340 / 590 / 536 мс** (p50 590 мс).
  - **Cartesia ПОСЛЕ** (`sonic-3.6` + нативный `pcm_mulaw 8000`): 1-й байт **736 / 125 / 139 мс** (p50 **139 мс**), весь буфер **1077 / 630 / 621 мс** (p50 **630 мс**), без алиасинга `pcm24ToMulaw`.

---

## 09.12.2026 — Честные цифры подсказок (3 статуса использования, `[скобки]`, время до экрана iPhone + `tasks/ios/034.md`)

- **Что поменяли (KatHint мозг/промпт/модель не трогали; без изменений БД; без Publish):**
  - `server/hintUsage.ts`: счётчик «использовано» разделён на 3 статуса — **дословно** (`verbatim`), **по смыслу** (`semantic` — ключевые факты/намерение, выбор ветки `[A / B]`, добавки владельца, стемминг, произнесённые цифры и защита от ложного срабатывания при отрицании fill-in подсказки) и **не использована** (`unused`). Добавлен подсчёт пропусков в `[квадратных скобках]` (`countBracketGaps`, `computeHintBrackets`: число подсказок со скобками и всего пропусков).
  - `server/liveHint/policy.ts`, `server/liveHint/runtime.ts`: добавлен приём кадра `hint_device_timing` с монотонным `receiveToRenderMs` (получение кадра → отрисовка на iPhone, без смешения часов и без `Date()`/`renderedAtMs`); сервер складывает `(card_sent − EndOfTurn)` + половину ACK + `receiveToRenderMs`, записывая все три части отдельно и итог (`basis: "server_plus_half_ack_plus_phone_render_ms"`). В `calls.metadata` сохраняются `hintUsage` (3 статуса), `hintBrackets` и `hintDeviceTiming`.
  - `server/callLab/hintSummary.ts`: все три метрики выводятся отдельными строками в разборе звонка (письме владельцу) в рамках лимита ≤10 строк; строка экрана — `До экрана iPhone: p50/p95 (сервер + доставка + отрисовка; замеров K).`.
  - Обновлено задание для Mac `tasks/ios/034.md` (только отправка монотонного `receiveToRenderMs` + `hintId` после реальной отрисовки карточки, без изменений интерфейса).
- **Пересчёт живого звонка KatHint `b6835902` (было 6/12 = 50%):**
  - Стало: **8 из 12 (67%)** — **дословно 3**, **по смыслу 5**, **не использована 4** (исправлены ложное `partial` на #9 «I didn't see any ZIP code» и ложные `ignored` на #6 «without changes» и #11 «now it's working»).
  - Скобки: **7 из 12 подсказок со скобками** (всего **8 пропусков** в `[...]`).
  - Время до экрана iPhone в `b6835902`: **0 замеров** (появится после `tasks/ios/034.md` и Publish).

---

## 09.12.2026 — KatHint: первый живой звонок владельца в production (сборка iOS 40, сервер `b4100e30`)

- **Что проверяли:** живой звонок в поддержку Mint Mobile (`b6835902`, `02:07:45–02:12:03 UTC`, 4.3 мин) с включённым `KatHint` (`gpt-6-sol`, `flux-eager-shared`, `contractVersion=2`, `KATHINT_FALLBACK_ENABLED=false`) и привязанным планом из `app_chat` (`3fbae63e`, цель: восстановить мобильный интернет, факт номера владельца, без модели телефона и истории проблемы).
- **Цифры (`calls.metadata.katHint` и события сервера):**
  - Подсказок дано: **12**, сбоев: **0**, fallback: **выключен** (`fallbackEnabled: false`).
  - Авто-совпадение с речью владельца (`hintUsage`, прокси, не прочтение): **6 / 12 (50%)** — 1 full, 5 partial, 6 ignored.
  - Задержка на сервере (`EndOfTurn → firstCard`): **p50 782 мс**, **p95 2370 мс** (min −866 мс на раннем `EagerEndOfTurn`, max 2370 мс). До полной карточки (`EndOfTurn → finalCard`): **p50 1080 мс**, **p95 2546 мс**.
  - Время до экрана iPhone (`hintDeviceTiming.measurements`): **не замерено (0 записей)**; зафиксирован только серверный ACK (~97–237 мс, не равен экрану) и `opening` в `hintUiVisibility` (`build: 40`).
  - Расход (`hintVoiceCosts`, 30 запросов включая 17 отменённых на `TurnResumed`): **$0.1601**.
- **Вывод по качеству:** цель звонка достигнута (мобильный интернет заработал), сбоев 0, подмены на DeepHint не было, секреты не выдумывались, известный номер владельца подставлен точно. Наблюдения для улучшения: (1) три пика задержки 1.65–2.37 с в середине/конце звонка; (2) в 12/12 карточках не использован второй вариант (`alt: null`), в т.ч. когда собеседник попросил продиктовать ZIP, хотя владелец ранее сказал, что не знает ZIP и находится в LA; (3) `hintDeviceTiming` с iPhone не пришёл.

---

## 08.12.2026 — KatHint: выключен fallback на DeepHint для чистоты опыта (`KATHINT_FALLBACK_ENABLED=false`)

- **Что поменяли:**
  - `server/hintEager/policy.ts`, `server/hintEager/controller.ts`, `server/liveHint/runtime.ts`: код fallback KatHint → DeepHint сохранён, но выключен по умолчанию серверной настройкой `KATHINT_FALLBACK_ENABLED` (`false` по умолчанию; включается одной env-настройкой без правки кода).
  - Пока выключено: при сбое KatHint подсказка не подменяется DeepHint; на экран уходит короткая пометка `hint_status` «KatHint: сбой», а в `calls.metadata.katHint` пишутся `hintsGiven`, `failuresCount` и `failures[]` с причиной каждого сбоя.
  - `server/callLab/hintSummary.ts`, `server/callLab/hintJournal.ts`: в разбор звонка добавлена отдельная строка `KatHint: подсказок X, сбоев Y (...)`.
- **Что ожидали:** при искусственном сбое KatHint и выключенном `KATHINT_FALLBACK_ENABLED` DeepHint не вызывается, есть пометка «KatHint: сбой», счётчик/причина и строка в разборе; при `KATHINT_FALLBACK_ENABLED=true` работает прежний fallback на DeepHint.
- **Что получили (Dev, без БД/Publish, `tsc` PASS, 44/44 тестов PASS):**
  - `KATHINT_FALLBACK_ENABLED=false` (default): `deepCalled: 0`, `statusFrame: "KatHint: сбой"`, `failuresCount: 1` (`brain_error:SIMULATED_KATHINT_TIMEOUT`), строка разбора `KatHint: подсказок 0, сбоев 1 (brain_error:SIMULATED_KATHINT_TIMEOUT).`.
  - `KATHINT_FALLBACK_ENABLED=true`: `fallbackStarted: true`, реальный DeepHint (`gpt-5.6-terra`) ответил за `1179 мс` («My mobile data isn't working.»).

---

## 08.12.2026 — Внедрение KatHint в продукт (Dev) + `tasks/ios/033.md`

- **Что поменяли:**
  - Добавлен третий провайдер `katHint` (label `"KatHint"`) в `/api/settings/hint-provider` (`contractVersion=2`) и `preference` (`calls.metadata->>'hintPreferredProvider'`, без изменений БД).
  - Реализованы `katHintBrain` (`gpt-6-sol`, `/v1/responses`, `reasoning: "low"`, `max_output_tokens: 350`, `stream: true`, `prompt_cache_key: "talkhint-kathint-v1"`), `katHintPrompt` (полная карточка с коридором + весь разговор `Guest`/`Owner` без `slice(-24)`), `katHintCardSchema` (EN до ~15 слов, предел 20, обязательный RU, опциональный `alt`, запрет секретов), учёт стоимости в `voiceMonthly` без блокировок (`server/hintEager/accounting.ts`), старт в `SharedHintSession` на раннем конце фразы Flux и fallback на DeepHint при ошибке. DeepHint, RealHint и движок Кати не менялись.
  - Создано задание для Mac `tasks/ios/033.md` (третья кнопка «KatHint» в «Hint engine», перенос длинной фразы и второго варианта без обрезки, тест в `verify-xcresult.py`).
- **Что ожидали:** 16/16 валидных карточек на тех же репликах Mint (07.12 и 08.12) уже через продуктовый `SharedHintSession`, сопоставимая скорость, рабочий fallback на DeepHint.
- **Что получили (Dev, без БД/Publish, `tsc` PASS, 83/83 unit-тестов PASS):**
  - Продуктовый `SharedHintSession(..., "katHint")` на 16 репликах Mint: **16/16 валидных**, p50 до первой карточки (`firstCard`) **1002 мс**, p50 total **1359 мс** (среднее 1360 мс), расход **$0.4111**. Пойманы ошибки «Mint app» (07.12 G11) и запрет на раскрытие activation code (08.12 G17).
  - Живой fallback при имитации отказа `katHint` (`SIMULATED_KATHINT_503`): **`ok: true`**, `fallback_started` → реальный DeepHint (`gpt-5.6-terra`) выдал валидную карточку за **909 мс**.

---

## 08.12.2026 — Стенд KatHint vs DeepHint vs RealHint на записях Mint (07.12 и 08.12)

- **Что поменяли:** код продукта и iOS не менялись; создан автономный стенд `scripts/bench-kathint-mint.ts` (`gpt-6-sol`, `reasoning: low`, полная карточка + полная история с метками `Guest`/`Owner`, фраза EN до ~15 слов + перевод + запасной вариант).
- **Что ожидали:** проверить на одних и тех же 16 ключевых репликах реальных звонков Mint (`f9b48b5d` 07.12 и `bcf7de42` 08.12), выигрывает ли KatHint по качеству и укладывается ли в приемлемую задержку при расходе ≤ $5.
- **Что получили:** расход **$0.4378** из $5.00.
  - **KatHint:** 16/16 валидных карточек, p50 TTFT 551 мс, p50 total 1037 мс (avg 1013 мс). Единственный поймал недопонимание «Mint mobile app» (07.12 G11) и ложную посылку про eSIM + запрос activation code (08.12 G17).
  - **DeepHint (`gpt-5.6-terra`, `none`):** 14/16 валидных (2 срыва по лимиту 6 слов), p50 TTFT 619 мс, p50 total 879 мс (avg 929 мс).
  - **RealHint (`gpt-realtime-2.1`, `minimal`, без prewarm сокета):** 13/16 валидных (3 сбоя обёртки JSON), p50 TTFT 1141 мс, p50 total 1435 мс (avg 1468 мс).

---

## 08.12.2026 — Исправление трёх ошибок ночной очереди (`a18c8cc4`, `76d62b63`): язык звонка, неизменность подписанной инструкции, пустой `recipient`

- **Что поменяли:**
  1. **Язык звонка ≠ язык разговора с владельцем:**
     - `server/callPlans/questionnaire.ts`: возвращён `language: "en"` по умолчанию для опросника Hint (другой язык — только по явной просьбе владельца говорить по-русски/по-испански на линии).
     - `server/assistants/front.ts` и `server/chat/plans.ts`: для звонков в США (`+1` и Hint без не-US номера, если владелец явно не просил иначе) `language` принудительно `"en"`; `sayAsk` и первая фраза (`sayAsk[0]` / `secretaryOpening.firstPhrase`) — целиком на английском, без русских слов внутри.
  2. **Подписанный текст = исполняемый текст (`/api/secretary/tasks`):**
     - `server/secretary/routes.ts`: убрано переписывание `instruction` через `normalizeManualSecretaryInstruction` после `verifySecretaryConfirmation`; структурированная карточка готовится только в `POST /api/secretary/prepare-card` **до подписи**.
     - `server/callPlans/manualSecretary.ts`: удалена `normalizeManualSecretaryInstruction`; для `callLang === "en"` первая фраза составляется целиком на английском без вставки русского `goal`.
  3. **Никакой заглушки «Получатель» в `recipient`:**
     - `shared/callPlan.ts`: `secretaryOpening.recipient` разрешает пустую строку `""`.
     - `server/chat/plans.ts` и `server/callPlans/manualSecretary.ts`: если адресат неизвестен (или модель подставила заглушку «Получатель»), поле `recipient` остаётся `""` и добавляется запись в `unknowns` с «чем грозит».
- **Что ожидали:**
  - Все 5 звонков (Hint Mint, Катя шиномонтаж, Катя массаж, Hint врач, Катя без номера), ручной ввод Секретаря (`prepare-card`) и опросник Hint выдают `language: "en"` для США, чистую английскую первую фразу без кириллицы, пустой `recipient` + `unknowns` при неизвестном адресате, и точное совпадение подписанного и исполняемого `instruction`.
- **Что получили (Dev, без БД/Publish, `tsc` PASS, `vitest` 32/32 PASS):**
  - 1) Hint Mint (4.5 с): `language: "en"`, `targetPhone: null`, `firstPhrase` 100% EN (`HAS_CYRILLIC: false`), `SAY_ASK_HAS_CYR: false`, `ownerAnswerFacts` (`phone`, `device`), 3 `unknowns`.
  - 2) Катя шиномонтаж (5.1 с): `language: "en"`, `+13055550199`, `firstPhrase` 100% EN, `recipient: "Love's Tire Shop"`, `SIGNED_EQUALS_EXEC: true`.
  - 3) Катя массаж (5.6 с): `language: "en"`, `+13055550144`, `firstPhrase` 100% EN, `recipient: "Relax Spa"`, `SIGNED_EQUALS_EXEC: true`.
  - 4) Hint врач (4.1 с): `language: "en"`, `targetPhone: null`, `firstPhrase` 100% EN, `ownerAnswerFacts` (`name`, `phone`).
  - 5) Катя без номера (0.8 с): `proposal: null`, спросила номер `+1XXXXXXXXXX`.
  - 6) Экран Секретаря (`prepare-card`, без адресата): `language: "en"`, `firstPhrase` 100% EN, `recipient: ""` (без «Получатель»), запись про адресата в `unknowns`, `SIGNED_EQUALS_EXEC: true`.
  - 7) Опросник Hint (`questionnairePlan`): `language: "en"`, `firstPhrase` 100% EN, `ownerAnswerFacts` (`phone`, `name`, `device`), `unknowns`.
