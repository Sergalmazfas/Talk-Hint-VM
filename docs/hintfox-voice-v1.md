# HintFox — серверный контракт v1 и передача Mac

**Дополнение:** Dev v1/008 сохранён. По новому решению владельца подготовлен
отдельный [production owner-пилот v2/009](hintfox-production-pilot.md) с двумя
OFF-флагами. Ни production Secrets, ни Publish Replit не выполнял.
Ограничение «только Dev» ниже относится к исходной реализации v1;
актуальные production-условия и общий жёсткий $5 описаны в дополнении.

## Статус

Mac завершил [008](../tasks/ios/008.result.md): полный `validate-native.sh`,
498 тестов без ошибок. Лисёнок006 сохранён, второй голос подключён отдельно.
После этого выполнен **один** согласованный Dev smoke GPT-Live-1.1 / marin:
13 секунд, расчёт $0.010834, известный расход, история и Stop проверены.
`hintFoxVoice.available:true` только владельцу в Dev, подтверждено HTTP-запросом.
Это **не проверка живого звука на физическом iPhone** и не включение TestFlight.
[Отчёт, границы и состав будущего Publish](hintfox-dev-smoke-report.md).

Publish/production, «Встреча», её репетиция, Катя, настройки Retell и Swift в
Replit не затрагиваются. Модель/голос/промпт/аудиотранспорт Агаты сохранены.
Действующее право на smoke не разрешает дополнительные A/B-пробы.

## Схема

`iPhone ↔ WSS TalkHint ↔ GPT-Live-1.1 (marin)`

Собственный серверный адаптер. Без Retell, Twilio, внешнего TTS, CrewAI,
gpt-6-sol или второго запроса на генерацию текстового ответа.
`server/voice/liveTransport.ts` — нейтральный вход в уже проверенный нативный
Live-клиент. Действующие стенды не переписывались. Для будущей «Встречи»
переиспользуется транспорт, но не промпт помощника и не правила аудиомаршрутизации.

Контекст: до 20 законченных сообщений своего чата, до 12000 символов,
свой сохранённый профиль с provenance до 4000 символов. Скрытые документы,
внутренние сообщения и superseded-реплики исключены. Усечение явно отмечено.
Профиль передаётся как ограниченная строка данных с происхождением; неполная
строка не является структурированным JSON-контрактом модели. Инструментов
исполнения/поиска/звонка/записи в этом пилоте нет. Голосовое «да» ничего не запускает.

## Общие правила телефона

- Тот же HTTPS origin, что и API; только его WSS. Не принимать произвольный URL.
- Стандартный `Authorization: Bearer <app-session>`; не OAuth/MCP credential.
- `Cache-Control:no-store`; токены только RAM, не лог/Keychain/UserDefaults.
- Никаких redirect, автоматического повторного создания или paid reconnect.
- Без capability не запрашивать микрофон, не создавать сессию и не открывать WS.
  Обычная авторизованная загрузка capabilities/истории разрешена.
- Все JSON-запросы strict; дополнительные поля запрещены. Неизвестные поля
  ответа можно игнорировать. Идентификаторы UUID, время expiresAt ISO8601 UTC.
- День денег — `America/Chicago`, деньги — целые microUSD.

## REST

### 1. Возможность

`GET /api/chat-v1/capabilities`, новые поля наряду со старыми:

```json
{
  "hintFoxVoice": {
    "available": false,
    "reason": "DISABLED",
    "contractVersion": 1,
    "transport": "talkhint-live-ws",
    "model": "gpt-live-1.1",
    "voice": "marin",
    "maxSeconds": 300,
    "idleTimeoutSeconds": 30,
    "environment": "development",
    "budgetScope": "chat-voice-shared",
    "clientRevisionRequired": 8
  }
}
```

`reason`: DISABLED / OWNER_ONLY / DEV_ONLY / NOT_CONFIGURED / BUDGET_BLOCKED.
При `available:true` reason отсутствует. В 007 понимается только available;
самого протокола ещё нет. В 008 требуются также contractVersion=1,
environment=development и поддерживаемый transport.
В production всегда false, даже при наличии локального release-файла.
Чтение capability не открывает OpenAI.

### 2. Бюджет

`GET /api/chat-v1/voice-sessions/budget`:

```json
{
  "scope": "chat-voice-shared",
  "day": "YYYY-MM-DD",
  "timeZone": "America/Chicago",
  "limitMicroUsd": 5000000,
  "occupiedMicroUsd": 0,
  "remainingMicroUsd": 5000000,
  "revision": "<64 hex>",
  "blockedByUnknown": false,
  "activeSession": null
}
```

Вместо null: `{"persona":"agata|hintfox","sessionId":"<UUID>"}` (persona — enum,
не буквальная строка с `|`). Revision меняется с тарифом/лимитом, не с текущим расходом.
Нельзя запускать второй голос параллельно с первым.

### 3. Подготовить (ещё без платного OpenAI connect)

`POST /api/chat-v1/conversations/:conversationId/hintfox/sessions`

Дополнительный заголовок: `X-TalkHint-Voice-Revision: 8`.

```json
{
  "clientRequestId": "<UUID>",
  "contractVersion": 1,
  "language": "ru",
  "consent": {
    "accepted": true,
    "budgetScope": "chat-voice-shared",
    "budgetRevision": "<revision из бюджета>"
  }
}
```

language: ru/en/es, язык начала, не принудительное ограничение распознавания.
Снимок настроек фиксируется до первого await. Разрешение микрофона запрашивается
до prepare, после проверки capability; системный отказ не создаёт резерв.
Подтверждение расходов можно встроить в существующую голосовую UX-модель,
не добавлять новые кнопки в шапку. Не трактовать голосовое «да» как это согласие.

HTTP201:

```json
{
  "sessionId": "<UUID>",
  "conversationId": "<UUID>",
  "state": "prepared",
  "model": "gpt-live-1.1",
  "voice": "marin",
  "transport": "talkhint-live-ws",
  "socketPath": "/chat-hintfox-stream",
  "connectToken": "<43 base64url символа>",
  "expiresAt": "<ISO8601 UTC>",
  "maxSeconds": 300,
  "idleTimeoutSeconds": 30,
  "audio": {
    "encoding": "pcm16le",
    "sampleRateHz": 24000,
    "channels": 1,
    "frameMs": 20
  },
  "budget": {
    "scope": "chat-voice-shared",
    "reservedSessionMicroUsd": 266667
  }
}
```

Здесь budget сокращён для чтения: реально включает **все** поля ответа бюджета,
плюс reservedSessionMicroUsd, а occupied/remaining уже учитывают новый резерв.
Билет одноразовый, TTL30 секунд, привязан к владельцу/сессии/чату, в БД только hash.
Это не ключ OpenAI. Повтор requestId —409 REQUEST_ALREADY_USED, без новой сессии.
Если потерялся ответ prepare, GET budget позволяет найти активную собственную
сессию и остановить/сверить её; не создавать новый requestId автоматически.

### 4. Статус и остановка

`GET /api/chat-v1/hintfox/sessions/:sessionId`

```json
{
  "sessionId": "<UUID>",
  "conversationId": "<UUID>",
  "state": "active",
  "endReason": null,
  "lastMessageSequence": null,
  "budget": {},
  "errorCode": null,
  "usage": {
    "providerSeconds": null,
    "costMicroUsd": null,
    "kind": "estimate_not_invoice"
  }
}
```

budget — полный общий бюджет. Состояния: prepared/connecting/active/ended/unknown;
в процессе локального Stop клиент может показывать closing.

`POST …/:sessionId/stop`, body `{}` — идемпотентно закрыть и вернуть статус.
Сначала локально остановить микрофон/плеер, затем сетевую уборку.
`POST …/:sessionId/reconcile`, body `{}` — сверить сохранённое состояние без нового
OpenAI connect. Не предполагается несуществующий API восстановления потерянной
Live-квитанции: неизвестный расход остаётся unknown и блокирует новый голос.
Свои status/stop/reconcile доступны владельцу в Dev даже при закрытом release-gate.
Чужая сессия и ID Агаты в HintFox endpoint —404.

### 5. Задержка двух голосов

`POST /api/chat-v1/voice-sessions/latency`:

```json
{
  "measurementId": "<UUID>",
  "sessionId": "<UUID>",
  "persona": "agata",
  "segmentId": null,
  "method": "device_signal_estimate_v1",
  "speechEndMonoMs": 1000000000,
  "firstRenderMonoMs": null,
  "outputLatencyMs": null,
  "delayMs": null,
  "association": "unavailable",
  "reason": "no_render_hook",
  "route": "unknown",
  "interrupted": false
}
```

persona: agata/hintfox; association: single_pending/ambiguous/unavailable;
route: speaker/receiver/headphones/bluetooth/unknown.
reason — null или технический код до80 букв/цифр/подчёркиваний, **не речь**.
Ответ200 `{"saved":true,"measurementId":"<UUID>"}`, дедуп measurementId.
Сервер проверяет владельца и соответствие персоны сессии, пересчитывает delayMs.
Только при single_pending, не interrupted и наличии обоих времён:
`firstRenderMonoMs - speechEndMonoMs + outputLatencyMs`; иначе null.
Допустимый интервал0..600000ms, output latency0..10000ms; uptime не ограничен.
Не смешивать часы устройства с серверными UTC.

Без безопасного PCM/render hook Агаты **отправить null**, не внедрять
аудиоперехват и не менять Retell/WebRTC ради цифры. Первый RTP, energy stats,
подпись или talking — не первый звук. Для HintFox — исходный VAD voiced-sample
и первый ненулевой PCM в render callback + AVAudioSession.outputLatency.
При перекрытиях/неясной связи — ambiguous/null. Это оценка сигнала устройства,
не доказательство физического слышимого звука.

## WS v1

URL: WSS того же origin + socketPath.
Заголовки `Authorization: Bearer <app-session>`,
`X-TalkHint-Voice-Token: <connectToken>`. Без query, Origin, subprotocol-токена.
Токен проверяется/потребляется до101; повтор запрещён.

В течение5s после открытия:
`{"type":"start","contractVersion":1,"sessionId":"<UUID>"}`.
Только здесь запускается платный upstream, не при prepare/upgrade.

Сервер после проверенного handshake:
`{"type":"ready","sessionId":"…","model":"gpt-live-1.1","voice":"marin","inputSampleRateHz":24000,"outputSampleRateHz":24000,"contextTruncated":false}`.
Передавать микрофон только после ready.

Все кадры JSON text <=64KiB. PCM16LE, mono24kHz, 20ms=960bytes до base64:

- Вход: `{"type":"audio.append","seq":0,"audio":"<base64>"}`.
  seq строго с0 +1; chunk2..960bytes, чётный. Реальное время, не быстрая загрузка.
- Выход: `{"type":"audio.delta","seq":0,"epoch":0,"audio":"<base64>"}`.
  seq монотонный, chunk<=960bytes. Плеер с bounded очередью; не копить секунды звука.
- `{"type":"ping","id":"<UUID>"}` → `{"type":"pong","id":"<UUID>"}`.
- `{"type":"stop","reason":"user"}`; причины user/background/audio_interruption/persona_changed.
- `{"type":"interrupt"}` — немедленно приглушить/сбросить свой плеер, сообщить серверу.
  Ответ `{"type":"playback.reset","epoch":1}`; сброс очереди, epoch не сбрасывает seq.
  При отсутствии недавнего voiced-выхода соединение сохраняется.
  При активном хвосте <250ms безопасная граница новой реплики не доказана:
  **INTERRUPTED_RESTART_REQUIRED**, завершение без автоматического переподключения.
  Это честное ограничение первой версии Live, не обещание бесшовного barge-in.
  Нативный duplex может сам уступать; это проверит разрешённый smoke.
- Дополнительное `{"type":"state","state":"listening"}` — UI-подсказка.
  Thinking и speaking клиент выводит из собственных сигналов, не из выдуманного
  provider turn-end. Сами audio.delta могут содержать тишину.

Тишина30s по энергии входного PCM; watchdog завершает до300s с запасом на close.
Ошибка очереди/пакета/обрыв останавливают upstream, не переводят на Агату.

### Реплики

```json
{"type":"transcript.partial","segmentId":"<UUID>","role":"user","text":"Полный текущий текст сегмента","startMs":null,"endMs":null}
```

role user/assistant. text до6000 символов — **заменить**, не дописывать целиком.
Группировка локальная: до700ms тишины подписей, не provider turnId.

После записи в обычную историю:

```json
{"type":"message.saved","segmentId":"<UUID>","messageId":"<UUID>","sequence":1,"role":"user","text":"…","source":"hintfox_voice","completeness":"uncertain","playback":"unverified"}
```

playback может быть interrupted. Никогда не отправлять реплики через обычный
sendChatMessage — это вызвало бы второй мозг/платёж. Дедуп по segmentId/messageId.
После перезагрузки GET messages возвращает стандартное сообщение с дополнительным
`voiceSource:{persona:"hintfox",sessionId,segmentId,completeness:"uncertain",playback:"unverified|interrupted"}`.
Расшифровка ответа не доказывает, что весь ответ услышан. Незавершённые подписи
честно остаются uncertain. Ошибка БД — HISTORY_UNAVAILABLE и остановка, без
message.saved. Не создаём отдельную базу истории, аудио на диск не пишется.

### Завершение / ошибки

WS error:
`{"type":"error","code":"LIVE_TRANSPORT_CLOSED","fatal":true,"retryable":false,"sessionId":"…"}`.

WS ended:
`{"type":"ended","sessionId":"…","reason":"user","state":"ended","usage":{"providerSeconds":12,"costMicroUsd":10000,"kind":"estimate_not_invoice"},"stages":{}}`.
В unknown — usage null. stages — необязательные серверные монотонные отметки,
не audible latency; записываются также в журнал сессии.

HTTP ошибки: `{"error":"CODE"}` (клиент не должен требовать retryable).
Upgrade-отказ дополнительно содержит retryable:false. Закрытие обычно1000 после
ошибки/ended; при нарушении размера WS-библиотека может1009. Не выводить
«успех» только по1000: смотреть error/ended/status.

| HTTP | Коды |
|---|---|
|400|INVALID_REQUEST / INVALID_AUDIO|
|401|UNAUTHORIZED|
|403|OWNER_ONLY / DEV_ONLY / CHAT_ORIGIN_REJECTED|
|404|NOT_FOUND|
|409|AUDIO_BUSY / REQUEST_ALREADY_USED / BUDGET_REVISION_CHANGED / USAGE_UNRECONCILED / SESSION_NOT_ACTIVE|
|410|TOKEN_EXPIRED_OR_USED|
|426|CLIENT_UPGRADE_REQUIRED|
|429|SHARED_VOICE_BUDGET_REACHED|
|503|HINTFOX_DISABLED / NOT_CONFIGURED / CHAT_STORAGE_UNAVAILABLE|

Другие WS-коды: START_TIMEOUT, LIVE_NOT_READY, INVALID_SEQUENCE, INPUT_TOO_FAST,
LIVE_BACKPRESSURE, LIVE_START_UNKNOWN, LIVE_PROTOCOL_ERROR,
LIVE_INVALID_TRANSCRIPT, LIVE_TOOLS_DISABLED, HISTORY_UNAVAILABLE,
SETTLEMENT_UNAVAILABLE, INTERRUPTED_RESTART_REQUIRED.
После фатальной ошибки сначала локально закрыть звук/микрофон, затем сверка,
никакого автоматического нового оплачиваемого запуска.

## Деньги и изоляция

Используется **одна существующая** таблица chat_agata_sessions, общий per-user
advisory lock66218 и уникальный индекс одной незавершённой сессии.
HintFox: agent_id=hintfox-live-v1, evidence.persona=hintfox; это метка транспорта,
не Retell-agent. Ни копирования балансов, ни новых таблиц/миграций.
Агата уже суммирует все эти резервы и при создании, и при model-round reserve.
Её endpoint не принимает ID HintFox. Dev-лимит capped $5, меньшая настройка
сохраняется; production-конфигурация dailyLimit не меняется.

Предварительный тариф существующего Live-стенда $0.05/min, резерв
ceil((300+20)*50000/60)=266667microUSD ($0.266667), не invoice.
Перед smoke обязательны текущие тарифы и расчёт полного верхнего резерва всей
пробы <=$3. Никакой новой отдельной квоты сверх общего дневного бюджета.
usage.seconds из session.closed позволяет оценить расход; потеря квитанции —
полный hold и unknown, не ноль. Истечение только prepared/attached без попытки
upstream освобождает резерв. Автоматического повторного smoke нет.

## Release после Mac

`releaseReady` по умолчанию false. Понадобятся:
1. `tasks/ios/008.result.md` с честными `HINTFOX_008_VALIDATION=PASS` и
   `validate-native.sh: PASS`, результатами и ограничениями проверки.
2. Проверенный один smoke и локальный (игнорируемый Git/deploy)
   `generated-artifacts/hintfox/release.json` с:
   enabled=true; iosResultSha256=SHA256 **полного текста** результата008;
   smoke.passed=true, model=gpt-live-1.1, voice=marin, такой же iosResultSha256,
   totalBoundMicroUsd<=3000000, providerSeconds<=320, unknownSpend=false,
   completedAt/tariffVerifiedAt ISO8601.

Этот файл создан после единственного прошедшего smoke и сверки квитанции.
Он не доказывает smoke сам по себе:
перед созданием нужна квитанция/журнал реальной пробы и проверка итогов.
Smoke выполняется через тот же runtime с доверенным внутренним допуском после
проверки008, не через публичный обход capability; новый публичный bypass не нужен.
Если результат008 изменится, прежняя квитанция не включит capability автоматически.

## Проверки и ограничения

- 796 тестов чата/общего Live и регрессии прошли, 87 штатных opt-in пропусков.
- 9 отдельных тестов реального Dev PostgreSQL прошли: гонка Агата/HintFox,
  блокировки/деньги/model-round, одноразовый ticket, unknown после смены суток,
  дедуп истории, latency null/ownership и контекст. Только искусственные записи
  с уникальным тестовым владельцем, после проверки удалены. Схема не менялась.
- TypeScript прошёл. Список может уточниться после финальной проверки.
- Общий проект не объявляется зелёным: старый
  server/chat/agata/nativeContract.test.ts имеет четыре несоответствия уже
  существующему iOS inline-экрану007; из зелёного набора он явно исключён.
  Swift и старый тест этим заданием не переписывались.
- Один живой серверный smoke, известная квитанция расходов, сохранение истории,
  Stop и interrupt вне активного хвоста проверены; физический iPhone,
  speaker/Bluetooth, бесшовное перебивание, счёт провайдера и качество диалога
  **не проверены**. Сопоставимая слышимая задержка остаётся null.
