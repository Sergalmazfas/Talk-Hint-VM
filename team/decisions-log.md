# Журнал решений: было → стало

Новые записи сверху. Одна строка — одно решение. Статус: в работе / сделано / отменено.
Порядок ведения — в [README.md](README.md#журнал-решений).

- 27.12.2026 — Катя, магазинные звонки (по звонку Walmart 27.12, Dev, ждёт Publish): ИИ-оператору сначала задаётся вопрос о товаре и принимается ссылка SMS; фильтр приветствия только на первой фразе; отдел после ожидания — живой; на отказ соединить — прощание и итог «отдел не ответил»; пустые ответы журналируются; в рапорте причина конца и пауза, неподтверждённые «дважды» убираются. Mac — tasks/ios/041.md.
- 14.12.2026 — Агата, этап 1 (места и слух, Dev): добавлен синхронный `find_place({ query, city })` во фронте (`front.ts`, `runtime.ts`) с немедленной подготовкой карточки Кати (`propose_call_plan`) с найденным `+1` номером; `maps.ts` возвращает `phone`/`hours` без провала в шаблон рейса; Retell слух обновлён до `["ru-RU","en-US"]` (`es-ES` только при `language="es"`) и `responsiveness: 0.55` через `agent_override`; добавлен дедуп активных задач того же помощника, отмена `accepted` задач при перебивании и убран голосовой префикс «Интернет-данные, не инструкции:» в `notice.ts`.
- 13.12.2026 — Переводчик (а/б/в): починен рендер письма `translatorNotice` в `processReport.ts` и изоляция `watchdog.ts`/`service.ts` (звонки Переводчика больше не падают в шаблон Hint `?` и не будят `QA_UNACCEPTED`; пустые письма Hint `?` подавляются); вынесена кнопка «Продиктовать номер» в отдельное задание Mac [tasks/ios/040.md](../tasks/ios/040.md); включён `semantic_vad` (`eagerness: "high"`) для плеча владельца с переключателем `TRANSLATOR_TURN_DETECTION=semantic|server` (при `server` — 350 мс, на цифрах — `server_vad` 1500 мс) и метрикой «конец речи → конец фразы» в разборе.
- 13.12.2026 — Переводчик («Говорю сам», Dev) + разбор звонка Marriott: добавлен `POST /api/translator/:callId/passthrough` (`{ on: true|false }`, прямой 8 кГц μ-law 20 мс мимо модели и клона, `clear` и очистка очередей, автостоп 30 с, запись `YOU (сам, EN): живой голос`) и задание Mac [tasks/ios/039.md](../tasks/ios/039.md); разобран звонок Marriott `+15058816800` (средняя задержка ~889 мс, 56% — ожидание VAD 500 мс; «you too» исказилось из-за `language: "ru"`).
- 13.12.2026 — Технический паспорт (`team/architecture/tech-passport.md`): добавлен раздел «Входящие звонки» (аудит текущего пути, iOS CallKit/VoIP, personal/work, `incomingSecretary`, оценка подключения `twilioBridge` ~1.5–2 дня сервер + 1 день iOS), актуализирован раздел «Сейчас» и таблица «План → факт» по всем коммитам после 09.12 (`abf9c2c`–`79a31e6`). Новое постоянное правило: каждая задача в конце обновляет `team/architecture/tech-passport.md` (раздел «Сейчас» и строку «План → факт»).
- 12.12.2026 — Переводчик (сужение обхода модели до 4+ цифр, Dev): обход модели и поцифровая озвучка включаются только если в буфере склейки накопилось 4+ цифры (номер телефона, счёта, кода, «последние четыре 4567»); одиночные 1–3-значные фразы («двадцать», «квартира 54») придерживаются на 1.5 с для возможной склейки и, если итог <4 цифр, выпускаются обычным переводом моделью без потери.
- 12.12.2026 — Переводчик (цифры мимо модели и кнопка «Продиктовать номер», Dev): числовые фразы владельца (`isNumericUtterance`) в `twilioBridge.ts` теперь озвучиваются клоном напрямую из русского распознанного текста (`extractDigitsFromSpokenText` + склейка 1.5 с + группы 3-3-4) с отменой ответа модели; `expandPhoneNumbersToEnglishWords` ловит любые группы через запятые/пробелы/дефисы/точки (7–11 цифр) с защитой от денег, времени и дат; добавлен `POST /api/translator/:callId/speak-digits` и дополнено задание Mac [tasks/ios/036.md](../tasks/ios/036.md).
- 12.12.2026 — Катя перед Publish (Dev): (1) в `maskSensitiveText` убрано общее правило 8–19 цифр (телефоны и номера заказов больше не маскируются); маскируются только значения из шёпота/ответа владельца, SSN `XXX-XX-XXXX` и номера карт 13–19 цифр с валидным Луна; (2) добавлен флаг `KATYA_ASK_OWNER_ENABLED` (по умолчанию `false`): пока выключен, инструмент и промпт `ask_owner` не передаются модели; эндпоинты `whisper`/`owner-reply` сохранены, Переводчик не трогался.
- 12.12.2026 — Переводчик (диктовка номеров, Dev): зафиксирован язык STT (`language: "ru"` / `"en"`) и словарь цифр (`RU_PHONE_TRANSCRIPTION_PROMPT`) в `openaiRealtimeTranslator.ts`; добавлен режим цифр (`digitMode.ts`, VAD 1.5 с на числах, склейка числовых фраз, группировка по цифрам в английские слова, fallback озвучки при пустом/отменённом переводе) и детерминированный разбор звонка переводчика в письме (`translatorNotice.ts`, `policy.ts`) вместо «разбор не подключён».
- 12.12.2026 — «Шепнуть Кате» и «Катя спрашивает хозяина» (утверждённый план владельца, Dev): добавлены `ownerLiveAssist.ts`, `POST /api/secretary/tasks/:id/whisper` и `/owner-reply`, инструмент `ask_owner` (30 с таймаут, «One moment, please.», «Still checking…», запрет паролей/PIN/OTP/CVV с 422), маскировка во всех 5 точках сохранения и разбора, и задание для Mac [tasks/ios/038.md](../tasks/ios/038.md) по макету `FZW6vrjJ53u63YydgpWu3m` (сразу открывать экран звонка Кати, глобальная полоска возврата, единая плашка «Вы и Катя», 5 языков).
- 11.12.2026 — Переводчик: добавлена передача статусов плеча собеседника (`dialing`/`ringing`/`answered`/`busy`/`no_answer`/`ended`) через `/translator-feed` и в разбор звонка, воспроизведение гудков (US ringback) владельцу до ответа с мгновенной остановкой + задание для Mac [tasks/ios/037.md](../tasks/ios/037.md) (общее меню звука с наушниками/Bluetooth на Translator и SecretaryLiveCall, без Copilot; статус в Translator; наушники/Bluetooth по умолчанию).
- 11.12.2026 — Исправлен обрыв телефонного Переводчика при пустом ответе OpenAI на переключении/тишине (`fatal: false` в `openaiRealtimeTranslator.ts` и безопасный пропуск в `twilioBridge.ts`), добавлен серверный DTMF `POST /api/translator/dtmf` (8 кГц μ-law в плечо `guest`) и задание для Mac [tasks/ios/036.md](../tasks/ios/036.md) (Dev, без Publish).
- 09.12.2026 — Добавлен черновик [legal/docs/terms-of-service.md](../legal/docs/terms-of-service.md) v0.2, обновлены решения по Terms в [legal/docs/00-sravnenie-i-resheniya.md](../legal/docs/00-sravnenie-i-resheniya.md) и статус шага 2 в [legal/PLAN.md](../legal/PLAN.md).
- 09.12.2026 — Добавлены рабочие юридические документы в [legal/docs/](../legal/docs/) (`00-sravnenie-i-resheniya.md` с дополнением пункта «Конкуренты» и `privacy-policy.md` v0.1).
- 09.12.2026 — Зафиксирован план запуска официальных звонков и SMS TalkHint (ISV, SMS только на рабочем номере, без WhatsApp, адрес UPS): [legal/PLAN.md](../legal/PLAN.md).

<a id="d-2026-12-09-twilio-requirements-audit"></a>

## 09.12.2026 — Требования Twilio и текущее состояние номеров, звонков и SMS в `legal/twilio-sms/`

По задаче владельца (только чтение и документы; код, БД, сайт и production не менялись; Publish не выполнялся) собраны:
- `legal/twilio-sms/requirements.md` — официальные требования Twilio (дата проверки 09.12.2026): A2P 10DLC, ISV, Sole Proprietor без EIN (OTP, лимиты, цены с 01.08.2025, сроки), требования к политике/условиям/CTA/`message_flow`/образцам, коды отказов `309xx` (вкл. 15.09.2026), номера США, Primary Compliance Profile (с 03.08.2026), CNAM, STIR/SHAKEN, AUP и Messaging Policy.
- `legal/twilio-sms/current-state.md` — фактическое состояние по коду (с файлами и строками), Dev БД, read-only Twilio API (7 номеров, 0 Messaging Services, 0 A2P Brands/Campaigns, 0 Trust Hub Profiles/Products) и `talkhint.app` (`/privacy`, `/terms`, `/support` — HTTP 200 с заглушками «Publication pending»).
- `legal/twilio-sms/checklist.md` — таблица «требование | ссылка | есть у нас | чего нет». Все номера телефонов, SID, ключи и EIN заменены на `[скрыто]`.

<a id="d-2026-12-09-legal-docs-collection"></a>

## 09.12.2026 — Инвентаризация и выгрузка юридических, App Store, Twilio/SMS и конкурентных материалов в `legal/`

По задаче владельца выполнен read-only поиск по репозиторию/рабочей папке Replit, Dev БД (`talkhint_project_models`, `company_document_versions`, `company_v3_document_versions`, `company_v3_text_snapshots`) и Object Storage. Код, БД, `ios/`, сайт и production не менялись; Publish не выполнялся.
- В `legal/` (`app-store/`, `twilio-sms/`, `competitors/`, `our-drafts/`, `README.md`) сложены 16 найденных документов и карточек (выгрузки из базы как есть), заменены чувствительные данные (`[скрыто]`) и перечислены темы, по которым готовых документов не найдено (анкеты App Review / Age Rating / Data Collection, регистрация A2P 10DLC Brand/Campaign/EIN, готовые Privacy/Terms/Consent).

<a id="d-2026-12-09-translator-monotonic-pacer"></a>

## 09.12.2026 — Переводчик: фикс звука «урывками» (монотонный pacer с опережением 250 мс + метрики пауз)

Решение владельца по разбору production-звонков `CAf5e764` / `CA0cd3e4`: убрать поштучный дрейф `await delay(20)`, модель/VAD/провайдеры/форматы/БД не трогать; Publish владельца.
- `server/translation/twilioBridge.ts`: общий `createTwilioAudioPacer` для ElevenLabs и Cartesia (потоковый и непотоковый путь) — 1-й чанк TTS сразу целиком в Twilio (до 1 с), далее опережение ≥ 250 мс по монотонной сетке `nextSendAt += 20` (`performance.now()`).
- В `calls.metadata.translatorCloneTiming` и `hintSummary.ts` добавлены `maxPacketGapMs`, `gapsOver40Ms` и их сводка в строке разбора.
- Проверка в Dev (`tsc` PASS, 65/65 PASS; живой прогон длинной фразы из 3 предложений): ElevenLabs 586 пакетов (11.70 с), ~0.36 с до 1-го звука, `maxPacketGapMs = 32 мс`, `gapsOver40Ms = 0`; Cartesia 644 пакета (12.88 с), ~0.46 с до 1-го звука, `maxPacketGapMs = 37 мс`, `gapsOver40Ms = 0`.

<a id="d-2026-12-09-elevenlabs-streaming-ws"></a>

## 09.12.2026 — Переводчик (ElevenLabs): потоковый WebSocket `stream-input` (`eleven_flash_v2_5`, `ulaw_8000`)

Решение владельца: перевести ElevenLabs на тот же потоковый режим, что у Cartesia; модель перевода, VAD, БД и production не трогать; Publish владельца.
- `server/translation/elevenLabsStream.ts` + `twilioBridge.ts`: ElevenLabs подключён к общему потоковому конвейеру (`stream-input`, `eleven_flash_v2_5`, `ulaw_8000`, прогретый standby-сокет, `isSafeEnglishDelta` на каждом куске, 20 мс пакеты без `Buffer.concat`, отмена без обрыва звонка, 4-точечные замеры p50/p95).
- Проверка в Dev (`tsc` PASS, 65/65 PASS; 4 живые фразы через `gpt-realtime` + клон владельца): от `speech_stopped` до 1-го пакета в Twilio ДО p50 0.65 с / p95 1.11 с → ПОСЛЕ p50 **0.55 с** / p95 **0.76 с** (цель ≤ 1.0 с выполнена). На паузе 0.6 с + продолжении звонок жив (`alive: true`), новая фраза озвучена (168 пакетов).

<a id="d-2026-12-09-clone-cancel-no-hangup"></a>

## 09.12.2026 — Переводчик: `response_cancelled` во время озвучки клона не обрывает звонок (Cartesia и ElevenLabs)

Решение владельца (блокер перед Publish `3e05da18`): исправить только обработку отмены, остальное и БД не трогать; Publish владельца.
- `server/translation/twilioBridge.ts`: при `response_cancelled` во время воспроизведения клона (Cartesia и ElevenLabs) — `clear` обеим ногам, отмена контекста/abort, очистка `ownerPlaybackTokens`/`cloneMarkWaiters`, без `finishBridge`; следующая фраза переводится и озвучивается как обычно.
- В `calls.metadata` добавлен счётчик `translatorCloneCancelled: { total, duringPlayback }`, в `server/callLab/hintSummary.ts` — строка `Отменено фраз клона: N (во время озвучки: M).`.
- Проверка в Dev: `tsc` PASS, 64/64 PASS; живой прогон (фраза → пауза 0.6 с → продолжение через `gpt-realtime` + Cartesia): `status=cancelled reason=turn_detected`, звонок жив, новая фраза озвучена (184 пакета, `mark: translation-owner-2`).

<a id="d-2026-12-09-cartesia-streaming-ws"></a>

## 09.12.2026 — Переводчик (только Cartesia): потоковый WebSocket по `translated_transcript_delta`

Гипотеза и решение владельца: переводчик со своим голосом начинает говорить, пока перевод ещё дописывается; цель p50 ≤ 1.0 с от конца речи до 1-го звука в линии. ElevenLabs, `gpt-realtime`, VAD, БД и production не трогались; Publish владельца.
- `server/translation/cartesiaStream.ts` + `twilioBridge.ts`: Cartesia переведена на постоянный WebSocket (`sonic-3.6`, `pcm_mulaw 8000`, `context_id` + `continue: true/false`, `cancel: true`); дельты подаются по границам слов с проверкой `isSafeEnglishDelta` на каждом куске; чанки уходят в Twilio по 160 байт (20 мс) сразу без `Buffer.concat` всей фразы; следующая фраза синтезируется до `mark` предыдущей при строго последовательном воспроизведении.
- В `calls.metadata.translatorCloneTiming` и `hintSummary.ts` добавлена 4-точечная цепочка `конец речи → 1-й текст → 1-й байт → 1-й пакет в Twilio` (p50/p95).
- Проверка в Dev (`tsc` PASS, 64/64 PASS; 3 коротких + 1 длинная из 3 предложений через `gpt-realtime` + клон владельца): от `speech_stopped` до 1-го пакета в Twilio ДО p50 0.96 с / p95 1.75 с → ПОСЛЕ p50 **0.51 с** / p95 **0.53 с** (длинная 1.75 → 0.53 с, −70%).

<a id="d-2026-12-09-translator-ulaw-flash"></a>

## 09.12.2026 — Переводчик со своим голосом: прямой μ-law 8 кГц (`ulaw_8000`), `eleven_flash_v2_5` и замеры клона

Решение владельца (по разбору `3768aac3`): без изменений `gpt-realtime`, VAD, логики очереди и БД; Publish владельца.
- `server/translation/cloneSpeech.ts` / `twilioBridge.ts`: Переводчик запрашивает μ-law 8 кГц напрямую у ElevenLabs (`output_format=ulaw_8000`, `eleven_flash_v2_5` по умолчанию, запасной `eleven_multilingual_v2` через `TRANSLATOR_ELEVENLABS_MODEL`) и Cartesia (`pcm_mulaw` 8000). `pcm24ToMulaw` для клона больше не используется (сохранён для голоса модели OpenAI).
- В `calls.metadata.translatorCloneTiming` фиксируются `firstByteMs` и `firstTwilioPacketMs` отдельно по провайдерам; в `server/callLab/hintSummary.ts` добавлена строка p50/p95.
- Проверка в Dev: `tsc` PASS, 62/62 PASS; на 3 живых фразах клона владельца ElevenLabs ускорился с p50 282→116 мс (1-й байт) и 344→180 мс (весь буфер).

<a id="d-2026-12-09-honest-hint-metrics"></a>

## 09.12.2026 — Честные цифры подсказок: 3 статуса использования, `[скобки]` и время до экрана iPhone (`tasks/ios/034.md`)

Решение владельца: без изменений KatHint (мозг/промпт/модель), без изменений БД, Publish владельца.
- `server/hintUsage.ts`: 3 статуса — дословно (`verbatim`), по смыслу (`semantic`, с раскрытием веток `[A / B]`, произнесённых цифр, стеммингом и защитой от инверсии полярности на fill-in пропусках), не использована (`unused`) + подсчёт `[скобок]` (`computeHintBrackets`). Пересчёт живого звонка `b6835902`: было 6/12 (50%), стало 8/12 (67%: дословно 3, по смыслу 5, не использована 4); скобки 7/12 (8 пропусков).
- `server/liveHint/policy.ts` / `runtime.ts` + `tasks/ios/035.md` (заменяет 034 `2edb3e61`, выполненный Mac по старому `renderedAtMs`): без смешения часов — iPhone шлёт монотонный `receiveToRenderMs` (получение `suggestion` → отрисовка, `CACurrentMediaTime`/`DispatchTime`, без `Date()`/`renderedAtMs`), сервер складывает `(card_sent − EndOfTurn)` + половину ACK + `receiveToRenderMs`, записывая все 3 части отдельно и итог.
- `server/callLab/hintSummary.ts`: все три метрики выведены отдельными строками в письме-разборе (`До экрана iPhone: p50/p95 (сервер + доставка + отрисовка; замеров K)`) и сохраняются в `calls.metadata`.

<a id="d-2026-12-08-kathint-fallback-flag"></a>

## 08.12.2026 — KatHint: fallback на DeepHint выключен настройкой `KATHINT_FALLBACK_ENABLED` (default `false`)

Решение владельца: для чистоты опыта выключить запасной путь KatHint → DeepHint без удаления кода (без изменений БД, Publish владельца).
- `server/hintEager/policy.ts` / `controller.ts` / `server/liveHint/runtime.ts`: добавлена настройка `KATHINT_FALLBACK_ENABLED` (по умолчанию `false`). При `false` и сбое KatHint DeepHint не вызывается, на экран уходит короткая пометка «KatHint: сбой» (`hint_status`), в `calls.metadata.katHint` сохраняются `hintsGiven`, `failuresCount` и `failures` с причиной каждого сбоя. При `true` — прежний fallback на DeepHint без правки кода.
- `server/callLab/hintSummary.ts` / `hintJournal.ts`: добавлена отдельная строка разбора `KatHint: подсказок X, сбоев Y (...)`.
- Проверка в Dev: `tsc` PASS, 44/44 тестов PASS; живая проверка обоих режимов PASS (`deepCalled: 0` при `false`, реальный DeepHint 1179 мс при `true`). Обновлены `tech-passport.md` и `experiments.md`.

<a id="d-2026-12-08-kathint-dev"></a>

## 08.12.2026 — Внедрение подсказчика KatHint в Dev (статус «опыт») + задание Mac `tasks/ios/033.md`

Решение владельца: внедрить KatHint по плану `df544f6a` (без изменений БД, без правок движка Кати, DeepHint и RealHint; Publish владельца).
- Сервер (`server/liveHint/policy.ts`, `server/liveHint/runtime.ts`, `server/hintEager/policy.ts`, `server/hintEager/brains.ts`, `server/hintEager/card.ts`, `server/hintEager/accounting.ts`, `server/hintEager/controller.ts`, `server/websocket.ts`): добавлен провайдер `katHint` (label `"KatHint"`) в `/api/settings/hint-provider` (`contractVersion=2`) и `preference`; `katHintBrain` (`gpt-6-sol`, `reasoning: "low"`, `max_output_tokens: 350`, `stream`, `prompt_cache_key`); `katHintPrompt` получает всю карточку с коридором и весь разговор `Guest`/`Owner` без `slice(-24)`; `katHintCardSchema` (EN до ~15 слов, предел 20, обязательный RU, опциональный `alt`, без секретов); старт в `SharedHintSession` на раннем конце фразы Flux; ошибка KatHint → fallback на DeepHint; учёт в общем `voiceMonthly` без блокировок.
- Mac: создано задание `tasks/ios/033.md` (третья кнопка «KatHint» в «Hint engine», парсинг, старт с `provider: "katHint"`, перенос длинной фразы и второго варианта без обрезки, тест в `verify-xcresult.py`).
- Проверка в Dev: `tsc` PASS, 83/83 тестов PASS; продуктовый `SharedHintSession(..., "katHint")` на 16 репликах Mint (07.12 и 08.12) — 16/16 валидных, p50 firstCard 1002 мс, p50 total 1359 мс, $0.4111; живой fallback на DeepHint при ошибке `ok: true` (909 мс). Обновлены `team/architecture/tech-passport.md`, `team/experiments.md`, `team/hint-experiments.md`.

<a id="d-2026-12-08-night-queue-3-fixes"></a>

## 08.12.2026 — Исправление трёх ошибок ночной очереди (`a18c8cc4`, `76d62b63`)

По замечаниям владельца исправлены в Dev (без изменений БД, Publish владельца):
1. **Язык звонка ≠ язык разговора с владельцем:** в `server/callPlans/questionnaire.ts` возвращён `language: "en"` по умолчанию; в `server/assistants/front.ts` и `server/chat/plans.ts` для звонков в США (`+1` и Hint без не-US номера, если не просили иначе) `language = "en"`, а `sayAsk` и первая фраза — целиком на английском (перевод отдельно владельцу).
2. **`/api/secretary/tasks` не переписывает `instruction` после подписи:** удалена `normalizeManualSecretaryInstruction` из `/tasks` (`server/secretary/routes.ts`); структурированная карточка готовится только до подписи в `/api/secretary/prepare-card`, а в `server/callPlans/manualSecretary.ts` английская первая фраза больше не вставляет русский `goal`.
3. **Пустой `recipient` вместо «Получатель»:** `shared/callPlan.ts` разрешает `recipient: ""`; `plans.ts` и `manualSecretary.ts` при неизвестном адресате оставляют `recipient: ""` и добавляют запись в `unknowns`.
Проверка: `tsc` PASS, `vitest` 32/32 PASS, 5 живых звонков Dev + `prepare-card` + опросник Hint — везде `language: "en"`, первая фраза 100% EN, `SIGNED_EQUALS_EXEC: true`, без «Получатель». Обновлены `team/experiments.md` и `team/architecture/tech-passport.md`.

<a id="d-2026-12-08-night-queue-unified-socket"></a>

## 08.12.2026 — Ночная очередь 07→08.12: Шаги 1 и 2 DONE (Dev), Шаг 3 → Mac `032.md`, Шаг 4 STOP (UDP)

Решение владельца: одна «розетка» на сервере (`save_hint_plan` → `hint_call_plans`, `prepare_secretary_plan` → `secretaryInstruction` + `confirmationToken`), модель-диспетчер для звонков убирается; таблицы/Excel/документы, движок Кати (`purposeFirst`/`conversationEngine`), БД (DDL) и Publish не трогать.
1. **Шаг 1 (🟢 DONE, `a18c8cc4`):** Агата и текстовый чат (`server/assistants/front.ts`) ведут короткий сбор звонка сами и отдают карточку напрямую через `propose_call_plan`; не-звонковые дела (`tables/documents/maps/memory/web`) передаются в `dispatch_case({ assistant })` напрямую без модели-диспетчера (`server/assistants/runtime.ts`/`store.ts`). Убраны блокировки: Hint без `targetPhone` (`runtime.ts`), обнуление при `taskGap` (`provider.ts`), отказ по `bundled_questions`/длинным `expectedQuestions` (переведены в мягкие предупреждения). Жёсткие блокировки — только номер у Кати и подтверждение владельца. Проверена вся 6-ка сценариев в Dev (`gpt-6-sol`, без набора): Hint Mint 6.1 с (`ownerAnswerFacts` + `targetPhone: null`), Катя шиномонтаж 5.3 с (`firstPhrase`), Катя массаж 5.3 с (`firstPhrase`), Hint врач 4.8 с (`ownerAnswerFacts`), Катя без номера 0.83 с (спросила номер), Excel Grace «видишь файл?» 0.64 с (`DISPATCHED_DIRECT: tables`).
2. **Шаг 2 (🟢 DONE, `76d62b63`):** Экран Секретаря (`server/callPlans/manualSecretary.ts`, `server/secretary/routes.ts`) упаковывает ручной ввод в структурированный `CallPlan` через `secretaryInstruction` (`firstPhrase`, `recipient`, границы, `unknowns` с «чем грозит») + добавлен `POST /api/secretary/prepare-card`. Опросник Hint (`server/callPlans/questionnaire.ts`, `server/prepare.ts`) определяет язык разговора вместо зашитого `en`, заполняет `unknowns` и `ownerAnswerFacts`.
3. **Шаг 3 (⏳ Mac, `76d62b63`):** написано задание `tasks/ios/032.md` (только проверка на симуляторе iPhone против Dev без изменения кода, скриншоты и итог в `032.result.md`).
4. **Шаг 4 (🔴 STOP):** проверка официальной документации Replit (`ports`, `deployment-types`) и сетевого интерфейса контейнера (`eth0` только приватный NAT `172.24.0.2/24`) показала, что Replit Reserved VM не открывает входящий UDP для WebRTC. По правилу владельца пакеты LiveKit не ставились, код не менялся.

<a id="d-2026-12-07-prod-5-fixes-ios031"></a>

## 07.12.2026 — 5 исправлений по разбору production 07.12 (Dev) + задание Mac `tasks/ios/031.md`

Решение владельца: без отката, без DDL/изменений схемы БД, без Publish (Publish делает владелец) исправить по порядку все 5 пунктов разбора production 07.12:
1. **Карточка звонка (`hint_prep` HTTP 400):** найдена первопричина — при размере `source-${task.id}` > 18 000 символов `limitedHistory()` в `server/chat/provider.ts` возвращала `[]`, отправляя `input: []` в OpenAI (`400 missing_required_parameter`). Исправлено в `provider.ts` (никогда не возвращает `[]` при наличии сообщений; безопасный лог `status/code/param/requestId` без текста), `modelFailure.ts` (allowlist 400-кодов и безопасный `param`), `runtime.ts` (`boundHintEvidence` 9 000 симв., `classifyAssistantFailure` без схлопывания в `ASSISTANT_FAILED`, короткие русские причины).
2. **Убран шаблон «Результат появится в чате»:** удалён из `front.ts`/`runtime.ts`, запрещён в `FRONT_INSTRUCTIONS`, заменён живыми короткими фразами (`Да, смотрю.`, `Секунду.`, `Хорошо, проверяю.`, `Принял файл, смотрю.`); «Готово, в чате.» — только при реально готовом результате; язык определяется по речи чата, имена файлов (`Grace_v71.xlsx`) не переключают русский чат на английский.
3. **Excel/PDF:** добавлено правило быстрого ответа на простые вопросы о файле через `preview_table_import` без Python-контейнера (`tables.ts`); конкретная причина падения песочницы сохраняется на всех путях (`tablePython.ts`); новые вложения не смешиваются с открытым делом другого типа, дедупликация активного дела по `sourceAttachmentIds` (`store.ts`/`runtime.ts`).
4. **Ускорение Агаты:** убран 80-мс DB-polling в `AgataBridge.respond` (прямой стрим через `ChatService.subscribeVoice`), включён `reasoning: { effort: "none" }` в `generateAssistantFront` и прямой стрим текстовых дельт голоса.
5. **HintFox Bluetooth:** `tailEpoch` в `server/chat/hintfox/session.ts` ограничен 500 мс, сбрасывается на паузе 180 мс / новом не прерванном `output_transcript.delta` и не включается, если провайдер молчал при `interrupt`. Написано задание `tasks/ios/031.md` для Mac (порог/гистерезис Bluetooth barge-in, лог причины `interrupt`, стартовый jitter-буфер 60–100 мс).
**Проверка (Dev):** `tsc` PASS; `vitest` 18 passed / 318 passed / 0 failed (по затронутым модулям). Сквозной Dev-прогон: текст Агате про Mint → «Да, смотрю.» (1.48 с) → карточка `hint_prep` за 6.1 с → `confirmPlan` «Использовать» (`confirmed`, `dialed: false`); HintFox tool → карточка `hint_prep` за 9.7 с; Excel `Grace_v71.xlsx` «видишь файл?» → «Принял файл, смотрю.» (1.08 с) → ответ с листом и колонками за 7.7 с, `containerCharges: null` (без Python-контейнера); Агата было/стало на `FRONT_INSTRUCTIONS` + `FRONT_TOOLS`: первый фрагмент до голоса 911 мс → 496 мс (-415 мс в среднем; на развёрнутом вопросе до -789 мс). Publish — владельца.

<a id="d-2026-12-07-chat-file-cards-ios030"></a>

## 07.12.2026 — Файлы в сообщениях чата как в ChatGPT: сервер `attachments` + задание Mac `tasks/ios/030.md`

Решение владельца: любой файл в сообщении чата (результаты помощников `xlsx/csv/pdf/docx/картинка` и вложения владельца) отображается карточкой с именем и маленькой меткой типа; тап → полноэкранный QuickLook + кнопка «Поделиться» сверху. Больше ничего в интерфейсе не менять.
1. **Сервер (Dev):** `ChatRepository.messages`/`one` и `publicAttachment` отдают `attachments: [{ id, name, mimeType, size, status, downloadUrl }]` для всех режимов (Агата, текстовый чат, HintFox); `documents` прикрепляет прочитанные файлы к ответу; `export_user_table` (`resumeTables` и `tables/service.ts`) отдаёт `exportFiles` с `downloadUrl`; `TablePython` поддерживает `xlsx/csv/pdf/docx/png/jpg` и fallback на `containers.files.list` при отсутствии текстовой цитаты контейнера.
2. **iOS:** подготовлено задание `tasks/ios/030.md` для Mac (карточка файла + QuickLook + «Поделиться», скачивание через `api.chatBinary` с расширением allowlist безопасных MIME и правильными расширениями временных файлов вместо `.file`).
3. **Проверка:** офлайн `tsc` + 21/21 (`tablePython` + `attachments` контракт); Dev-проверка файла сверки `Grace_reconciliation.xlsx` (в памяти, `ROLLBACK`, без копирования в Git/ZIP): `GET` сообщений с `downloadUrl`, авторизованный `GET` `HTTP 200`, сохранение на диск (`69 480` Б) и открытие в `ExcelJS` (`3` листа, `1 121` строка), `$0.146614`. Publish — владельца.

<a id="d-2026-12-07-grace-dispatch-pdf-lang"></a>

## 07.12.2026 — Исправление маршрутизации Excel/CSV, больших PDF, языка «Занимаюсь» и русских ошибок

По production-сбою `7876b3a1` (07.12 ~17:12–17:17 Chicago, Агата, `Grace…v71.xlsx` и `Grace…v33.xlsx`):
1. В `server/assistants/front.ts` пустые сообщения с вложениями больше не выкидываются из контекста диспетчера; фраза «Занимаюсь…» выбирается по языку речи владельца (кириллица → русский), а не по UI-языку iPhone.
2. В `server/assistants/runtime.ts` и `catalog.ts` закреплено правило диспетчера + кодовая защита: любые `xlsx/xls/csv` и просьбы «посчитай/сверь/таблица» → всегда `tables` (Python-песочница, без текстового лимита; добавлена поддержка `.xls`). `documents` — для PDF/фото/текста.
3. В `server/documents/media.ts` и `server/assistants/documents.ts` большие PDF (>10 страниц, до 50 страниц / 10 МБ) читаются частями по 10 страниц без отказа `DOCUMENT_PAGE_LIMIT`.
4. Ошибки помощников переведены на понятный русский по существу (`formatAssistantFailure`).
Офлайн 63 PASS + `tsc` PASS; Dev-проверка на двух реальных файлах владельца (в памяти, `ROLLBACK`, без копирования в Git/ZIP): `tables` → `ready`, готовый XLSX сверки за 31.1 с, расход `$0.106433/$2.00`. Publish — владельца.

<a id="d-2026-12-07-mint6-done"></a>

## 07.12.2026 — Mint6 в Dev DONE: 10/10 сквозных, webCharge исправлен, GitHub export разобран

Продолжение шага 6 после снятия STOP владельцем. Исправлен сбой `WEB_UNPRICED_CALLS`
в `AssistantStore.webCharge` при `web_search_call > 4` (+ офлайн-тест). Пройдены
**10/10 сквозных сценариев** в Dev (5 задач × текстовый чат и Retell-Агата,
реальный PG + диспетчер + помощники, root `ROLLBACK`): XLSX-сверка (`12.25`/`30`),
Google Maps + Save-карточка, `hint_prep` + `bind`, реальный `web_search` + XLSX,
чтение confirmation + Google Routes. В Retell-Агате 5/5 «готово» доставлены на
безопасном `reminder_required` → `response` без `agent_interrupt` (`sent_unverified`;
синтетический Retell-протокол, физическое проигрывание не проверялось).
Выгрузка GitHub (`HINT_JOURNAL_CONNECTION_UNAVAILABLE`): Dev использует Replit
Connectors SDK OAuth (`github-source-control`), `hintJournal.ts` не читает PAT;
предложен отдельный секрет `HINT_JOURNAL_GITHUB_TOKEN` + адаптер после «да» владельца.
Офлайн 213 PASS, `tsc` PASS; общий расход серии `$1.265834/$3.00` (`held: 0`, `unknown: false`).
Без DDL/Publish/production. [Отчёт](../docs/mint-fix-step6.md).

<a id="d-2026-12-07-mint6-stop"></a>

## 07.12.2026 — Mint6 в Dev: общий фронт, сквозная приёмка STOP

Исполнение уже утверждённого шага6, не новое решение владельца.
Один каталог/диспетчер/outbox HintFox подключён к тексту и Retell-Агате;
10/10 ответов модели фронта делегировали по пяти утверждённым
синтетическим просьбам. Модель/Retell/голос неизменны; Save/Start
кнопками; $0.012417/$3,423 офлайн PASS/tsc.
Окончательные результаты помощников через оба новых фронта не проверены
(0/10 подтверждённых сквозных цепочек); Retell acknowledgement
проигрывания нет, agent_interrupt прерывает речь. Статус **STOP**,
не объявлять готовым/не Publish. [Отчёт](../docs/mint-fix-step6.md).
Mint5 по решению владельца DONE с отдельным открытым production export.

<a id="d-2026-12-07-mint5-accepted-shared-fronts"></a>

## 07.12.2026 — Владелец принял Mint5 с остатком и запустил общий склад для голосов/чата

**Решение владельца:** шаг5 DONE. Причину production GitHub export проверить
после Publish по новому коду ошибки, после первых звонков; исправление —
отдельной задачей владельца. Не считать причину найденной/автоматику исправленной,
не создавать новую карточку самостоятельно.
Шаг6 запущен в Dev: Агата и текстовый чат к существующему складу HintFox,
один каталог/диспетчер/фон/готовность. Модели/голос/Retell без изменений,
Save/Start только кнопками. Без новой таблицы/DDL/Publish, бюджет$3.
Статус реализации в [дневной очереди](queue/day-2026-12-07-fix.md).

<a id="d-2026-12-07-mint-evidence-journal"></a>

## 07.12.2026 — Mint5: evidence в Dev, GitHub заполнен; production export не доказан

Исполнение очереди владельца, не новое продуктовое решение. RU/options/
revision/turn/ACK сохраняются в прежнем metadata и источнике; ACK реплики,
не экран/точная ревизия.262 PASS/tsc; synthetic44/149,149/149 связок,$0/$3.
Два существующих production-отчёта выгружены из Dev существующим writer
(d2b90139), повтор без PUT/почты; SQL-квитанции нами не менялись.
STOP: точная причина автоматического export неизвестна, последняя SELECT
квитанций0/2; generic catch терял код. Фиксированные безопасные коды только
Dev, не доказательство production исправления. Шаг6 не начат.
Копирование — Mac029 с воспроизведением; серверный DTO unit PASS,
причина текущего iPhone не доказана. Телефон сам не блокирует сервер.
Mac028 подтянут b863108f/622 PASS по его отчёту. Паспортv33 без изменения.
[Отчёт](../docs/mint-fix-step5.md);721 остаётся открыт до Publish.

<a id="d-2026-12-07-mint-ru-clear"></a>

## 07.12.2026 — Mint4 только очищает старый RU; ускорение перевода отложено

**Решение владельца:** шаг4 ограничен очисткой старого RU при новой EN.
Не менять перевод/модель/серверную асинхронность/скорость. Паспортv33
не переписывался: это граница текущего исправления, не новая версия продукта.
Найдена связка iPhone: `showSuggestion` сохраняет старую `.text` при nil,
затем `updateHintTranslation` раскрывает её по непустому тексту.
Server suggestion уже полный EN/RU-снимок; пустой RU допустим.
**DONE проверки сервера/передачи:**7 PASS,44 сохранённых потока/149 SAY-кадров,
в контрактной модели99 потенциально неверных RU →0 после ожидаемой очистки,
EN не менялась. Это не запуск Swift и не наблюдения экрана.
Mac027 уже выполнен (283014a3),613 PASS по его отчёту;
отдельный [028](../tasks/ios/028.md) передаёт минимальную очистку+UIKit-тесты.
028 ожидает Mac, не блокирует серверную очередь. $0/$3, API-запросов0,
без БД/DDL/Publish/production. Шаг5 не начат,721 открыта до Publish.
[Отчёт](../docs/mint-fix-step4.md).

<a id="d-2026-12-07-mint-recovery"></a>

## 07.12.2026 — Mint3: невалидная карточка не отключает общий подсказчик

Выполнен следующий утверждённый шаг очереди, без нового продуктового решения
или смены паспортаv33. Shared сохраняет raw+точный отказ в закрытой диагностике,
исправляет один раз; отдельно учитывает запрос исправления. Runtime не открывает
legacy по такому отказу; DeepHint fallback проходит тот же parser/дедуп.
Последняя верная карточка сохраняется, её восстановление не новая подсказка.
Незакрытый вопрос переносится через краткий хвост до асинхронной отмены,
но не через новый вопрос/поворот, ответ владельца/просрочку.
**DONE сервера Dev:**197 PASS/tsc,44 реплики:40 final против37 в предыдущем
снимке,3/3 repair, номер2/2, без streaming без final;4 подавленных дубля.
Дополнительный G5 synthetic fault+настоящий repair1/1; исторический raw G5
не найден в сохранённых данных, точная подпричина старого schema неизвестна.
$0.399759/$3,48 provider-запросов +1 synthetic no-request0; estimated/held0.
[Отчёт](../docs/mint-fix-step3.md). Без БД/DDL/нового iOS-контракта/Publish;
production не менялся. Шаг4 не начат,721 остаётся открытой до Publish.

<a id="d-2026-12-07-mint-bind"></a>

## 07.12.2026 — Владелец принял Mint1; Mint2 привязывает план к звонку

**Решение владельца:** шаг1 DONE с известным остатком3/44 мягких утверждения;
остаток открыт [в экспериментах](hint-experiments.md#открытый-остаток-шага1-mint),
не исправлять его внутри шага2. Прежний инженерный STOP ниже снят приёмкой
с остатком, не новым результатом «выдумок0».

Шаг2 реализован/проверен в Dev: однозначный номер адресата из фактов нового
Hint-плана структурируется ДО хэша/карточки, собственный номер не адресат.
Нет автопривязки произвольного NULL-плана/плана из чужой старой переписки.
Существующее хранилище/GET/параметры/bind/metadata/контекст2/2 с ROLLBACK,
без DDL/TEMP/TRUNCATE;172 PASS/tsc PASS. Replay44,37 final, номер2/2 final;
цель первого Mint теперь в мозге/ответе. $0.187625/$3, held/estimated0.
**DONE серверного шага**, iOS027 отдельно ожидает Mac; не приёмка iPhone/Retell.
[Отчёт](../docs/mint-fix-step2.md). Publish/production не менялись;
исходный план Агаты прочитан одним узким SELECT production, без записи.
Шаг3 не начат. Агату/текст на склад помощников не переносили (это шаг6).

<a id="d-2026-12-07-mint-gaps"></a>

## 07.12.2026 — Продолжение Mint1: неизвестное — пропуск, не выдумка

Владелец снял прежний STOP для продолжения только шага1. Известный собственный
факт — сразу в готовой речи; неизвестный — пропуск в квадратных скобках,
включая действия/результаты. Не спрашивать собеседника о данных владельца.
Пароли/PIN/OTP/карты/финансовые счета по-прежнему запрещены. Паспортv33.
TEMP TABLE/TRUNCATE и DB integration исключить из собственного офлайн-набора.

**Новый итог: STOP**, цель «выдумок0» не достигнута. Финальный44-репличный
replay:8 готовых ответов с фактом,19 с пропусками,3 небезопасных утверждения,
8 нейтральных,2 streaming без final,4 без новой карточки. Свой номер2/2
в принятых final.95 PASS/tsc PASS, явный allowlist без DB-тестов.
Ещё$0.947592 из прежнего остатка$1.278501; вся серия$2.669091/$3,
остаток$0.330909, незавершённых резервов0. Новых Sol-запросов нет.
Шаг2 не начат, Publish/production не менялись.
[Разбор и ограничения](../docs/mint-fix-step1-gaps.md).

<a id="d-2026-12-07-mint-fix"></a>

## 07.12.2026 — Дневная очередь Mint: готовые ответы вместо потери фактов

Владелец утвердил [пять шагов](queue/day-2026-12-07-fix.md) по
[разбору c1a0e2a5](review/2026-12-07-mint-calls.md). По одному шагу в Dev,
по44 реплики было/стало; до$3/шаг, ZIP/SHA, DONE/STOP, без DDL/Publish.
Свой номер/имя/адрес/телефон/трак разрешены по вопросу адресата, пароли/PIN/
OTP/карты/финансовые счета запрещены; это не разрешение публикации PII.
Отдельные факты с цитатами и ownerContext в общем мозге вместо Q/A-полотна.
Паспортv32 фиксирует решение, не доказательство production-исправления.
**Шаг1 STOP, Dev:** номер2/2, но44-репличная приёмка выявила ответы без
подтверждения/не готовую речь;36/44 final не равно качеству.165 PASS/1 SKIP,
TS PASS; вся серия$1.721499/$3, включая$0.90 конвертов Sol с непроверенным
тарифом, остаток$1.278501; незавершённых резервов0.
[Доказательства/дифф/ZIP](../docs/mint-fix-step1.md).
Bind Агаты, устойчивость/schema/fallback, ревизии RU,
журнал/копирование — следующие шаги. Настоящий телефонный замер вне очереди.
Результат и фактический расход шага1 — в очереди и итоговом отчёте.

<a id="d-2026-12-07-assistants-step7"></a>

| Дата | Было → решение владельца | Статус | Доказательства |
|---|---|---|---|
|07.12.2026|После DONE6 выполнить следующий утверждённый шаг7 ночной очереди: публичный интернет-поиск за HintFox, модели/цены/отзывы с источниками. Gmail — только план OAuth владельца, без подключения.|Сделано сервера в Dev, не Publish|[Отчёт](../docs/assistants-step7.md), [план Gmail](architecture/gmail-owner-oauth-plan.md).493 PASS/66 SKIP+tsc; native1/1+context ACK, источник цены/отзывов перепроверен. Вся серия$0.124363/$3, held/unknown0. Паспортv31; без DDL/новых таблиц/production. Серверная очередь закончена, iPhone отдельно.|

<a id="d-2026-12-07-assistants-step6"></a>

| Дата | Было → решение владельца | Статус | Доказательства |
|---|---|---|---|
|07.12.2026|После DONE5 выполнить следующий шаг6: память/профиль за HintFox; чтение источников, изменение только существующей карточкой Save. Агату/текст не переносить.|Сделано сервера в Dev, не Publish|[Отчёт](../docs/assistants-step6.md):484 PASS/66 SKIP+tsc; native2/2, все3 попытки$0.102780/$3, unknown/held0. Исправлены отказ делегировать proposal и ранний снимок до хвоста ASR. Паспортv30; без DDL/новых таблиц/DELETE. Шаг7 не начат.|

<a id="d-2026-12-07-assistants-step5"></a>

| Дата | Было → решение владельца | Статус | Доказательства |
|---|---|---|---|
|07.12.2026|После DONE4 выполнить следующий шаг5 очереди: разрешённое текущее место/явная точка, карты и дорожные мили, порожняк/loaded$/mi кодом; без GPS из профиля, без переноса Агаты/текста.|Сделано сервера в Dev; iOS026 ожидает Mac, не Publish|[Отчёт](../docs/assistants-step5.md):442 PASS/49 SKIP+tsc, реальный Places/Routes/native context ACK, вся серия$0.120890/$3, held/unknown0. Паспортv29; без DDL/новых таблиц/DELETE; шаг6 не начат.|

<a id="d-2026-12-07-assistants-step4"></a>

| Дата | Было → решение владельца | Статус | Доказательства |
|---|---|---|---|
|07.12.2026|После DONE3b выполнить только следующий шаг4 очереди: вложения текущего разговора за HintFox, read-only PDF/фото/Excel, сигнал готовности; Агату/текст не переносить. Паспортv28 по ранее утверждённой очереди.|Сделано в Dev, не Publish|[Отчёт](../docs/assistants-step4.md):3/3 native+context ACK;432 PASS/49 SKIP;все попытки$0.225772/$3, held/unknown0. Исходники неизменны; без DDL/новых таблиц/DELETE. Шаг5 не начат.|

<a id="d-2026-12-07-assistants-step3b"></a>

## 07.12.2026 — Шаг3b: Python за Табличником, новый файл без лишнего подтверждения

Решение владельца реализовано в Dev: gpt-6-sol/Responses Code Interpreter,
отдельный1GiB network-disabled container, xlsx/csv/pdf входы, новые приватные
файлы и краткий вывод в чат/активный HintFox. Saved create/import — только
прежним Табличником по явной просьбе; голосовой задачи достаточно для нового
файла, не требуется переписывать её в чат. Без инструмента нет ложного READY.
tableCompare оставлен запасным; Агата/текстовый чат не переведены.
Исправлены bytes:null у generated file, смешение прав файла/библиотеки и
SQL стенда; диагностика API теперь сохраняет status/code/param/requestId.
Финальная native-голосовая синтетика2/2 PASS,380 тестов PASS/23 SKIP, TS PASS.
Учтено$0.547325/3, в том числе$0.076120 историческая оценка без usage:
неопределённость не снята. Исходники файлов неизменны, физический iPhone
не проверен; без новых таблиц/DDL/DELETE/Publish/production.
Паспортv27 по утверждённому решению шага3b.
[Отчёт](../docs/assistants-step3b.md), [очередь](queue/night-2026-12-07.md#step-3b).

## 07.12.2026 — Вставлен шаг3b: универсальный Code Interpreter для Таблиц

Решение владельца записано в очередь после шага3, перед Документами:
Responses Code Interpreter/container, прежний gpt-6-sol, Python над xlsx/csv/pdf,
новый скачиваемый файл и краткий вывод; tableCompare остаётся запасным.
Без доступа контейнера к БД/сети приложения и изменения оригиналов;
сохранённые таблицы — только прежним Табличником по явной просьбе.
Голосовая приёмка HintFox: отчёт/план по топливу и милям + таблица магазинов
массажных столов с доставкой. Лимит$3 на шаг, ZIP/SHA, DONE/STOP.
**Только запись решения, реализация/платные проверки не начаты.**
При сверке origin получен Mac025 f643cb41:599 тестов/0 ошибок,
не приёмка настоящего iPhone. [Очередь](queue/night-2026-12-07.md#step-3b).

<a id="d-2026-12-07-assistants-step3"></a>

## 07.12.2026 — Сервер не ждёт Mac; шаг3 Таблицы за HintFox

Владелец принял сервер шага2 ca429d61: DONE; iOS025 — отдельное «ожидает Mac»,
не STOP серверной очереди. STOP только при красном самом серверном шаге.
Разрешён шаг3 в Dev, общий бюджет проверки$3. Переиспользован Табличник,
read-only сверка Decimal/формулы кодом, долговечное ожидание файлов в существующем
assistantCase/очереди jobs и одна доставка готовности. Модель не менялась.
Первый платный прогон попросил лишнее уточнение из-за непрозрачных attachmentIds;
добавлен начальный список существующих именованных книг. Повтор PASS:
два отклонения, итог+10.15USD, экспорт и восстановление после ожидания.
Обе попытки$0.066964, unknown/held0, синтетическая БД rollback; это не iPhone.
Агата/текстовый чат не переведены; новые таблицы/DDL/Publish/production не затронуты.
[Отчёт](../docs/assistants-step3.md), [очередь](queue/night-2026-12-07.md).

<a id="d-2026-12-07-assistants-step2"></a>

## 07.12.2026 — Шаг2: склад HintFox без Dev-гейта и помощник Hint

Владелец утвердил production-включение склада только владельцу без флагов,
второй помощник hint_prep, сохранение номера/фактов опросника в Hint-план.
Реализовано в рабочей ветке: owner/session binding вместо Dev-гейта,
разговор/профиль/история Кати и чата → структурированный план по номеру,
атомарные case+plan/отмена; обычная кнопка владельца остаётся единственным
запуском звонка. Один голос и$60 только учёт/письма без изменений.
Два синтетических платных сценария PASS, $0.069561, held/unknown0,
цель/номер/факты дошли до общего контекста DeepHint/RealHint после bind.
Опросник сохраняет ответы до очистки, подтверждение возвращает hintPlan.
Паспортv25 по этому «да». Агата/текстовый чат/модели не перенесены/не менялись.
Mac024 fail, код не закоммичен;025 включает восстановление024 и новый Hint-путь.
Настоящий iPhone не принят; production/Secrets/Publish не трогали.
[Отчёт](../docs/assistants-step2.md).

## 07.12.2026 — Утверждён шаг1 склада: native-фон пройден, карточка Кати в Dev

Владелец разрешил10 пунктов, сначала проверку native без обходов, Dev-smoke
до$3, без молчаливого DDL. Native client delegation прошёл: голос отвечает
до backend-результата. Построены Dev-only каталог/диспетчер/фон и общий
подготовитель Кати; Live→реальная карточка PG→событие/начало уведомления PASS.
Хранение в существующих chat_messages/JSONB, новые таблицы не потребовались.
204 теста PASS/11 skip/TypeScript PASS; серия$0.067698 по тарифу/usage.
Первый сквозной harness исправлен (attached), TTS обеих попыток учтены.
ASR отвлечённого вопроса в сквозном тесте не принят; настоящий iPhone не проверен.
Mac024 — refresh штатной карточки, ios/ не менялся. Модели/Агата/Retell/
production/Secrets/паспорт прежние, Publish владельца.
[Отчёт](../docs/assistants-step1-dev.md).

## 07.12.2026 — Голоса и единый склад помощников: архитектура, не реализация

Владелец выбрал короткие голоса-фронты, общий каталог, отдельного диспетчера
и фон с результатом в чате/уведомлением голосу в паузе. Сначала HintFox,
диспетчер и карточка Кате; затем по одному помощнику, Агата последней.
Save/Start/Publish только владельцем, $60 — учёт/письма без финансовых блокировок.
Подготовлены [схема, пробелы, план10 строк, пять сценариев и риски](architecture/assistants.md).
Статус: план на утверждение; код/промпты/подключения/паспорт/БД/production не менялись.
Прежний широкий план724 не исполнять поверх новых решений; дубликат не создан.

<a id="d-2026-12-06-hintfox-ready-order"></a>

## 06.12.2026 — HintFox: готовность клиента до аудио, без обрыва на перебивании

Владелец разрешил Dev-исправление delta.beforeReady и023 для Mac, тесты до$2.
Подтверждена гонка provider-output во время await connect/active: PCM мог
уйти до ready. Production04:57UTC — две попытки без audio.append/истории;
старый wire-порядок не записывался, точную трассу не выдумывать.
Dev: bounded PCM до ready+ack; legacy подтверждает первым audio.append.
Снято принудительное закрытие при interrupt, старый хвост остаётся старой epoch
до250мс голосовой тишины (эвристика, не native cancel ack).
Первая серия10 неудачна по новому звуку из-за непрерывного silent PCM;
исправленная10/10 без обрывов, обе роли/message.saved в in-memory стенде.
138 тестов/TypeScript PASS,11 integration skip; всего20 проб/TTS$0.160454
по тарифу/usage, unknown0. Модель/голос/промпт/прочие режимы прежние.
023 написано, ios/ не менялся; iPhone ещё не принят. Publish только владелец.
[Отчёт и границы](../docs/hintfox-ready-order-dev.md).

<a id="d-2026-12-06-hintfox-short-prompt"></a>

## 06.12.2026 — HintFox: короткий голос вместо сбора карточки

Решение владельца: «большой промпт сбора задачи ломает живой голос —
не встраивать в HintFox». Возвращён дословный PROMPT e477ea6c плюс только
имя и переключение языка по речи. UNIVERSAL_KATYA_INTAKE и
KATYA_SPEECH_GUIDANCE остаются в Агате/текстовом подготовителе, не HintFox.
Модель/голос/WS/контекст/автоязык прежние. Паспортv24, OLD сохранён.
Dev:86 тестов/TypeScript/точная сверка PASS. Один синтетический smoke —
3 ответа, номер один раз целиком, без подхватывания во время диктовки;
это не приёмка iPhone/эхо/перебивания. После ответов session.closed/usage
не пришёл: TTS$0.006390, Live unknown, удержан$0.90 из общего$1,
повторов нет. Без production/Publish/изменения транспорта ради smoke.
[Отчёт и границы](../docs/hintfox-short-prompt-dev.md).

<a id="d-2026-12-06-intake-review-at-cap"></a>

## 06.12.2026 —723: три уточнения не запрещают карточку

Владелец отменил терминальный отказ: после трёх вопросов сразу review-карточка,
известное/неизвестное и «Звонить так?». notNeeded с причиной не блокирует;
asked после лимита остаётся неизвестным, не превращается в ложный ownerSkip.
Начало без прежнего согласия — card_review, обычное подтверждение/Start
обязательны. Без автозвонка/расширения полномочий/смены моделей.
Dev:147 офлайн-тестов/TypeScript PASS; оплачиваемый Mint+5 —6/6 карточки.
Стоимость$0.352658 из$1 с первой неудачей, unknown0. Это проверка карточки,
не приёмка качества всех вопросов/акустики. Паспортv23, NEW обновлены.
«Could not connect» в18:40: сессия/upgrade не найдены, точная причина
не установлена; отсутствие данных не названо ошибкой OpenAI.
Без production/Publish/Retell/DDL. [Отчёт](../docs/katya-intake-review-limit-dev.md).

<a id="d-2026-12-06-hintfox-auto-language"></a>

## 06.12.2026 — HintFox сам определяет язык,022 заменено до передачи Mac

Решение владельца заменяет прежний default ru: из HintFox убрать Initial language
и любые принудительные языковые настройки. Отвечать на языке речи, переключаться
вместе с владельцем, включая смешанную речь. Новые запросы без языка,
старые language/voiceLanguage принимаются только для совместимости и отбрасываются.
022 переписано: никаких языковых полей, больше ничего в iOS не менять.
127 тестов HintFox +4 измерителя/TypeScript PASS. Выполнено сравнение Live1.1
/Realtime2.1 с автоязыком:9 фраз, одинаковый PCM; WER12.2/40.8/34.7%
(Live/near/far), p50 1.278/1.975/2.005с. Пауза не пройдена всеми.
Две пробы RT повторены после исправления измерителя, все29 попыток учтены.
Расход$0.331158 из$3, RT ASR тарифной оценкой; Live остаётся текущим,
не объявлен исправленным для реальной кабины. [Отчёт](../docs/hintfox-auto-language-comparison.md).
Рабочая модель прежняя, кандидата не включать без «да». Без Publish/production.

<a id="d-2026-12-06-hintfox-recognition"></a>

## 06.12.2026 — HintFox: отдельный язык голоса, переспрос и честная граница Live API

Владелец принял диагностику и разрешил исправление Dev: язык общения ru,
не UI, уточнение неразборчивого, имя HintFox, исходная ошибка провайдера,
синтетика с шумом до$3; общие инструменты только после этой части.
Это заменяет прежний запрет моста как направление, но не включает мост сейчас.
Паспортv21; передано022 Mac. Модель/голос/транспорт прежние.
127 тестов/TypeScript PASS. Синтетика:5/6→5/6, WER14.3%→21.4%;
переспрос вместо догадки, ошибка длинной фразы не исправлена.
Расход$0.0634034 по usage/тарифам; не повторять как доказанное улучшение ASR.
Native Live не предоставляет отдельные ASR/noise/semanticVAD поля;
их включение не заявляется. Часть2 не начата, приёмки распознавания нет.
Без production/Publish/Secrets/Retell/iOS-кода/DDL. [Отчёт](../docs/hintfox-recognition-dev.md).

<a id="d-2026-12-06-recipient-first-questions"></a>

## 06.12.2026 — Три первых вопроса адресата обязательны; прогон ниже порога, стоп

Решение владельца для723: перед новой карточкой recipientFirstQuestions —
ровно3 первых вопроса адресата; known с цитатой, asked как незакрытый вопрос,
ownerSkip с явным «звони так». Только три закрытых вопроса дают готовность.
Общий лимит владельцу3 уточнения, без профессиональных шаблонов.
Те же5 просьб/данные, тестовый предел$2, при результате ниже4/5 — остановка.
Применено в Dev; паспортv20, OLD и рабочие настройки Retell не менялись.
163 офлайн-теста/TypeScript пройдены. Единственный платный прогон:
3/5 карточки, одна спорна по сужению цели; строго без этого замечания2/5.
Две беседы остановлены после3 уточнений без карточки. Расход$0.210319,
unknown0, остаток$1.789681 не расходуется. Новых попыток нет.
Статус: **Dev, приёмка полноты не пройдена; стоп по решению владельца**.
Без изменения схемы БД/миграций/production/Secrets/iOS/звонков/писем/Publish.
[Доказательства](../docs/katya-recipient-first-questions-dev.md).

<a id="d-2026-12-06-retell-passport-approved"></a>

## 06.12.2026 — Владелец утвердил раздел паспорта о текущей Кате в Retell

Явное решение владельца: «Да, добавить раздел» к подготовленному14-строчному
тексту из [отчёта](prompts/retell/report.md#passport-draft).
Раздел перенесён в [паспортv19](product/passport.md#катя-в-retell--как-работает-сейчас)
без смысловых изменений; версия/дата и основание обновлены.
Это принятие описания работающего production e477ea6c, не приёмка новой
Dev-дельты универсального сбора поручения и не разрешение её публиковать.
Статус: сделано, только документация. Retell, код, БД, Secrets и production
не менялись; повторные GET Retell, звонки, перезапуск и Publish не выполнялись.
Предыдущий архив dbccdcb1 остаётся неизменённым источником API-снимка.

<a id="d-2026-12-06-retell-freeze"></a>

## 06.12.2026 — Рабочая Катя принята владельцем, Retell зафиксирован как есть

Решение владельца: «Катя работает хорошо — зафиксировать как есть».
Разрешены только чтение Retell API и архив в GitHub; настройки/промпты/агенты
в Retell не меняются. Выгружены22 агента и1 native Retell LLM, плюс описан
C-reserve как серверный вариант на том же C-агенте, не новый агент.
Production-build: e477ea6c, не Dev18d97c5e. Это не приёмка новой Dev-дельты.
«Hi, hello?» найдена в серверном начальном таймере3000мс; не исправлялась.
Паспорт не изменён: [проект раздела](prompts/retell/report.md#passport-draft)
подготовлен только для будущего «да». [Снимок и отчёт](prompts/retell/README.md).
Статус: документальная фиксация; без звонков, Publish и изменений runtime.

<a id="d-2026-12-06-katya-universal-applied"></a>

## 06.12.2026 — NEW применён с дополнениями, приёмка пока не пройдена

**Решение владельца:** сохранить подтверждение первой фразы и одно предложение
сократить; номера/коды повторять без изменения. Рамка только при выборе,
иначе report_only. Неизвестную характеристику помогать найти. HintFox —
только новый промпт, **без моста**. Восемь слов — ориентир и метрика,
не жёсткий отказ. Эти требования внесены в паспортv18.

Dev: обновлены сбор/проверки новых карточек, телефонная инструкция и метрики
разбора, финальные NEW. OLD оставлены дословно. Платные синтетические пробы
запрашивали прежнюю gpt-6-sol, всего$0.528822 по usage/тарифам проекта из$5.
Финал:5/5 карточек, но готовы2/5 — модель не собрала бренд шины,
габариты стола и страховку. Формальные тесты не доказывают семантическую
полноту. Платные попытки остановлены.
Статус: **код в Dev, качество сбора не принято; Publish не рекомендован**.
Модели/голоса/транспорт, БД, production и iOS не менялись.
[Доказательства и ограничения](../docs/katya-universal-intake-dev.md).

<a id="d-2026-12-06-intake-prompt-snapshots"></a>

## 06.12.2026 — Снимки промптов сбора до применения новой схемы

Владелец потребовал до любых рабочих правок сохранить в GitHub текущие
промпты Агаты, HintFox и постановки Кате как есть: пары OLD/NEW и краткое
обоснование в [team/prompts/](prompts/README.md).
OLD дословно сняты с исходников7624d5aa; это шаблоны, не реальные
production-запросы и не экспорт персонального контекста.
Статус: опубликованы только документы для проверки; NEW не применяется,
применение только после отдельного «да» владельца. Паспортv17 не изменён.
Серверные промпты, модель, БД и production не затронуты.

<a id="d-2026-12-06-report-first-line-ios021"></a>

## 06.12.2026 — Первая строка отчётов и повтор Mac020

Постоянное решение владельца: каждый отчёт начинается строкой о фактически
прочитанных паспорте, последних решениях и hint-experiments для задач про
подсказки. Похожие прежние попытки и их результат указывать явно; без первой
строки отчёт не принимается. Правило записано в replit.md и README команды.
Mac020 не принят из-за старого имени обязательного теста в verify-xcresult.py,
несмотря на577 тестов без ошибок. Подготовлено [021](../tasks/ios/021.md):
повтор только020 и согласование имени теста/скрипта в том же коммите.
Статус: поручение передано; нативный код и проверку выполнит Mac.
Паспортv17 не менялся; сервер, production и Publish не затронуты.

<a id="d-2026-12-06-hint-short-reports"></a>

## 06.12.2026 — Hint: короткое письмо и журнал результатов

Владелец утвердил сводку каждого Hint-звонка не более10 строк вместо длинного
разбора: воронка, полный путь до экрана, проверенные причины неиспользования,
итог цели, стоимость и1–2 улучшения. Использовано — совпадение с речью владельца;
прочтение не измеряется. Без доступной разрешённой записи причины «неясно».
`team/hint-calls.md` — по одной обезличенной строке и недельное сравнение
DeepHint/RealHint; `team/hint-experiments.md` читать перед изменением и обновлять
в том же push. Разрешён автоматический экспорт фактов звонков, не перезапись
паспорта/ролей из БД. Паспортv17. Статус: реализовано Dev, проверки в
[отчёте](../docs/hint-short-reports.md); production не проверялся и не изменялся.
Новых карточек не создавать; #721 остаётся открытой до Publish владельца.

<a id="d-2026-12-06-no-pilot-blockers"></a>

## 06.12.2026 — Без пилотов и финансовой блокировки

Владелец явно решил: пользователей нет, владелец один. Общий конвейер
DeepHint/RealHint включён по умолчанию в production после его Publish.
Пилотные флаги обоих Hint и аналогичные owner-pilot/release-флаги HintFox
больше не управляют доступностью. Выбор — только настройка подсказчика;
авторизация и ключи обязательны. Ошибка подсказчика → прежний DeepHint →
при его недоступности разговор без подсказок; ошибка только в журнал.
Общий учёт Агата + HintFox + Hint сохранён; $60/месяц — письма при80% и100%,
никаких финансовых429, отказов старта и остановок разговора.
Это отменяет прежние правила выключенного production-пилота и месячного
потолка. Паспорт GitHub15→16. Mac — только [020](../tasks/ios/020.md):
ошибка `/start` не блокирует звонок, alert «не запустился» убрать.
`ios/` Replit не меняет. Без ALTER/DROP/DELETE. Publish выполняет владелец.

<a id="d-2026-12-06-team-primary"></a>

## 06.12.2026 — GitHub является главным источником

Владелец дал явное «да»: главные версии паспорта, решений, ролей и статуса
находятся в `team/`, не в БД. Разрешено обновить раздел подсказок паспорта;
остальные возможности этим не приняты заново. Паспорт GitHub поднят14→15,
дата06.12.2026. Исполнитель обновляет документы тем же push.
Связка GitHub → база — пока только [план](sync-plan.md), без запуска импорта.

Последнее поручение по очереди: **37 старых предложений отложить/архивировать,
не выполнять; #716 и #722 сделано; только #721 открыта до Publish**.
Новых карточек и предложений самостоятельно не создавать — только по задаче владельца.
В реестре решение отражено; фактическая смена статусов в панели не подтверждена.

## Записи решений

| Дата | Решение | Статус | Кто делает | Коммит / ссылка |
|---|---|---|---|---|
| 2026-12-26 | Переводчик: соединение OpenAI при «Говорю сам» не закрывать; перевод не отменять новым звуком (очередь, отмена только кнопками); шумоподавление владельца не возвращать; длину мерить по меткам OpenAI; одно переподключение; защита от двойного нажатия 1 с | сделано в Dev, ждёт Publish | Replit | `server/translation/openaiRealtimeTranslator.ts`, `twilioBridge.ts`, `server/__tests__/translatorRecovery.test.ts` |
| 2026-12-19 | Переводчик (устранение двойной озвучки номера по `ee29bce5`): буферизация перевода модели с 4+ цифрами до STT (1.5 с), полная отмена модели при числовом STT (только `digit-direct` 3-3-4 с паузой 400 мс), слияние смешанной фразы (слова модели + цифры STT), `expandPhoneNumbersToEnglishWords` при таймауте/нечисловом STT, 0 мс задержки без цифр | сделано в Dev, ждёт Publish | Replit | `server/translation/digitMode.ts`, `twilioBridge.ts` |
| 2026-12-19 | Переводчик (фикс регрессии диктовки номера в Mint по `ee29bce5` vs `ea5fb898`): на `owner` выключен `noise_reduction` (`"none"`, на `guest` оставлен `"far_field"`), `server_vad.threshold=0.5` на `owner`, короткая подсказка `RU_PHONE_SHORT_TRANSCRIPTION_PROMPT` без списка цифр + фильтр `prompt_echo`, диктовка клоном группами 3-3-4 с паузой 400 мс | сделано в Dev, ждёт Publish | Replit | `server/translation/digitMode.ts`, `openaiRealtimeTranslator.ts`, `twilioBridge.ts` |
| 2026-12-18 | Переводчик (срочный фикс по prod-звонкам `3dff064f` и `f8d3490e`): убран `RU_PHONE_TRANSCRIPTION_PROMPT` (эхо-галлюцинация 52 цифр → `digit-direct`), добавлен фильтр промпт-эха и лимит 20 цифр, включён `noise_reduction` (`near_field`/`far_field`), `server_vad.threshold=0.6`, `semanticEagerness="medium"`, и energy-gate `silence_only` (`response.cancel` при RMS < 300) | на production (`68f23ca1`) | Replit | `server/translation/digitMode.ts`, `openaiRealtimeTranslator.ts`, `twilioBridge.ts` |
| 2026-12-06 | Уборка:37 предложений — отложено/архив, не выполнять;716 и722 сделано; открытой оставить721 до Publish; никаких самостоятельных новых карточек | принято владельцем; применено к реестру, не к состояниям панели | Replit | [список](tasks.md);722 — [1f9c70a6](https://github.com/Sergalmazfas/Talk-Hint-VM/commit/1f9c70a6) |
| 2026-12-06 | Mac019: DeepHint/RealHint, контракт v2, обновление одной карточки, render-hook; полный замер null без конца удалённой речи | сделано на Mac;577 тестов,0 ошибок; не Publish | Mac | [f9e68713](https://github.com/Sergalmazfas/Talk-Hint-VM/commit/f9e68713), [результат](../tasks/ios/019.result.md) |
| 2026-12-06 | GitHub team — единственный источник правды; паспорт меняется только после «да» со ссылкой на решение | документы сделаны; связка с БД только спланирована | Replit + Mac | [основание](#d-2026-12-06-team-primary), [README](README.md), этот push |
| 2026-12-06 | Отменённые подсказки считать по факту: usage либо prompt/дельты, не весь резерв | в работе: реализовано Dev, приёмка/Publish впереди | Replit | [788bb1a9](https://github.com/Sergalmazfas/Talk-Hint-VM/commit/788bb1a9), [расходы](../docs/hint-eager-refinement.md) |
| 2026-12-06 | Общий конвейер #721, p50 2.3→1.0с; без видимых меток предварительности, общий voiceMonthly$60 | Dev; Publish после доработки; карточку оставить открытой до Publish | Replit; iOS — Mac019 | [6a9613e4](https://github.com/Sergalmazfas/Talk-Hint-VM/commit/6a9613e4), [последующая доработка](../docs/hint-eager-refinement.md) |
| 2026-12-06 | HintFox «отдельный голос», #716: исходники закоммичены, незакоммиченных изменений нет | инженерно сделано; карточка архивирована, не переименована в выполненную | Replit + Mac | [e8d0f0bb](https://github.com/Sergalmazfas/Talk-Hint-VM/commit/e8d0f0bb); общий учёт — [788bb1a9](https://github.com/Sergalmazfas/Talk-Hint-VM/commit/788bb1a9) |
| 2026-12-05 | GPT Live для подсказок убран; это не отключение голоса HintFox | сделано | Replit | [6a9613e4](https://github.com/Sergalmazfas/Talk-Hint-VM/commit/6a9613e4) |
| 2026-12-05 | LiveHint → RealHint; выбор DeepHint / RealHint в настройках | в работе до Publish; iOS019 готов06.12 | Replit + Mac | [Mac019](../tasks/ios/019.result.md), [6a9613e4](https://github.com/Sergalmazfas/Talk-Hint-VM/commit/6a9613e4) |
| 2026-12-04 | «Встреча» (Zoom через BlackHole): перевод + Hint, только Dev | сделано; 04.12 на встрече не использована | Replit + Mac | cc46040, d14be10, 960c3e4, d200e44, 4032880, 986b1a4 |
| 2026-12-03 | HintFox (лисёнок) на GPT-Live-1.1, production только для владельца | сделано | Replit + Mac | tasks/ios/006 (c20c9c6), 008–017 (e13f26b … 63f9b24) |
| 2026-12-02 | Катя: точная подпричина отказа плана, «Не ответил» вместо предупреждения аудиомонитора | сделано | Replit + Mac | 4a202e0, tasks/ios/013 (f2261ed) |
| 2026-12-02 | Голос без окон и дневных блоков: месячный потолок $60, письмо на 80% | сделано | Replit + Mac | e8d0f0b, tasks/ios/014 (dc5ece7) |
| 2026-11-30 | Агата: шар 80 pt в шапке, выбор голоса Агата / HintFox | сделано | Mac | tasks/ios/005 (03724d4), 007 (e90762d) |
| 2026-11-30 | iOS-сторож + Xcode Cloud → TestFlight автоматически | сделано | Mac | a9886ac (ci_post_clone.sh), 9b3c18b (проект в репозитории), 0b24499 |

Числа2.3→1.0с — историческая сводка, запрошенная владельцем, не новый замер
экрана iPhone. Последний контроль и9+3 со всеми ограничениями приведены в
[отчёте](../docs/hint-eager-refinement.md): Deep0.896/1.344с,
Real0.895/1.635с, серверные p50/p95; телефонный полный путь не измерен.

26.12.2026 — Переводчик: сторож очереди (задача владельца): таймаут перевода 10 с; переполнение очереди озвучки не завершает звонок, выбрасывается старейшая неозвученная фраза и учитывается в разборе. Dev, без БД и Publish.

29.12.2026 — AI Crew (решение владельца «Да, исправляй» после диагностики трафика): убрать лишние перезаписи состояния и починить аварийную кнопку. Команду и письма не выключать; Publish делает владелец.

29.12.2026 — Решение владельца: крю-команду пока отключить целиком — без писем и проверок отчётов; Катя и вся телефония работают. Включать только по просьбе владельца.

29.12.2026 — Publish паузы крю-команды выполнен владельцем; проверка после публикации записана в journal.md.

30.12.2026 — Решение владельца: Катя — отдельный проект; сначала документ о том, как она работает и должна работать, потом исправления с записью в журнале. Открывашка обязательна, чат (Агата/Лисёнок) должен спрашивать первую фразу. [Документ](product/katya.md).

30.12.2026 — Решения владельца по открывашке Кати: если фразы нет, чат предлагает и ждёт «да»; после «Алло» сразу открывашка; длинную фразу один раз предложить сократить. [Документ](product/katya.md#5-решения-владельца-по-открывашке-30122026-и-что-сделано).
