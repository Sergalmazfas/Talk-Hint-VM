Прочитал перед работой: паспорт v31, последние записи журнала решений 07.12.2026, hint-experiments.

# Дневная очередь: шаг1 — STOP, приёмка неполная

Основание: [утверждённая очередь](../team/queue/day-2026-12-07-fix.md),
[production-сверка c1a0e2a5](../team/review/2026-12-07-mint-calls.md).
Раньше сохранение опросника прошло синтетику2/2, но живые Mint показали:
цифры есть в Q/A, готового разрешённого ответа нет.

## Сделано только в Dev

- В прежнем запросе Sol, готовящем первую фразу, добавлены `ownerAnswerFacts`:
  kind/value/sourceQuote/disclosure=on_request. **Не новый запрос/модель**.
  Цитата должна дословно существовать в сообщении владельца и содержать значение;
  догадка ассистента/изменённые цифры/секретные поля в факты не проходят.
- Новый необязательный JSON-параметр в существующем плане, без таблиц/DDL.
  Старые планы/хэши без параметра читаются по-прежнему. Номер адресата отдельно.
- Сырые Q/A сохраняются в private snapshot для проверки, но при наличии
  выделенных фактов не возвращаются мозгу как список якобы подтверждённых фактов.
- ownerContext подключён в callback общего подсказчика, после прежней загрузки
  контекста/настроек. Не добавлял память/звонки/доступ чужого владельца.
- Подтверждённые собственные телефон, имя, адрес, телефонная модель и трак
  разрешены по запросу адресата. Пароли/PIN/OTP/карты/финансовые счета запрещены.
  Устаревший privacy-текст в цитате не перекрывает это решение.
  Правило одинаковое для DeepHint/RealHint и legacy-подсказок.
- RU числового ответа содержит русскую подпись и точные цифры.
  **Валидатор не ослаблен.** Модели, Twilio, Flux, голоса, Катя и iOS не менялись.

Это **не готовое исправление всего Hint и не рекомендация Publish**.
Шаги2–5 не начаты. Привязка плана Агаты, RU-рендер iPhone, журнал/копирование
и recovery/fallback здесь не исправлялись.

## Проверки и деньги

**165 PASS / 1 SKIP**, 20 файлов: callPlans, hintEager, prepare/confirm,
hintPrep integration, live grounding/objections/training prompts.
SKIP — opt-in `assistants/hintPrep.integration.test.ts`, **не** store.pg.
`npm run check` PASS.
Dev workflow перезапущен один раз, development/schema OK/no drift, port5000.
Screenshot публичной страницы без ошибок; signed-in экран/реальный iPhone
не проверялись. Старый полный workflow6093 PASS относится к прежнему коду,
не включён в результат этих правок.

**3 полных текстовых replay по44 реплики + 1 узкий probe**:

| Попытка | Свой номер в карточке | Новые final-карточки | Результат |
|---|---:|---:|---|
|1, 14:46 UTC|1/2|26/44|RealHint не дал final при запросе номера; запись сохранена|
|Probe, до следующей попытки|—|—|На том же входе raw содержит EN-номер и RU только цифрами; строгая схема отклонила translation без кириллицы. Это новый захват, не восстановленный raw первой попытки|
|2, 14:48 UTC|2/2|35/44|Числовой ответ исправлен; обнаружены неподтверждённые состояния/действия|
|3, 14:53 UTC|2/2|36/44|Изолированы Q/A от фактов и уточнена неизвестность; приёмка всё ещё неполная|

Последний run: `2026-12-07T14-53-40-026Z-37c9e3`.
В обоих запросах номера теперь EN=`[OWNER_PHONE]`,
RU=`Мой номер: [OWNER_PHONE]`; полные цифры совпали с заданным владельцем номером.
Результаты/отказы не затёрты. Больше платных попыток не запускалось.

**Все136 запросов: $1.721499 из$3. Остаток $1.278501.**
Из них **$0.821499** — usage89+44=133 Hint-запросов по прежнему тарифу
(25 Realtime и108 Terra), включая probe; это оценка стоимости по usage,
не invoice провайдера.
**$0.900000** — три полных тестовых конверта по$0.30 для Sol:
usage получен/сохранён, но тариф Sol в Hint ledger не настроен. Не выдаю
неоценённые Sol-токены за$0 и не называю$0.90 фактическим счётом.
Незавершённых резервов0; оценочных записей3; production voiceMonthly не трогался.
Источник — общий private `generated-artifacts/mint-step1/budget.json`.

## Что именно сравнивали

Было — сохранённый production EN, не новый запуск старой модели.
Стало — настоящий SharedHintSession + API тех же RealHint/DeepHint.
Первый звонок остаётся без плана, второй использует новую подготовку из
сохранённых ответов, **без насильственного воспроизведения старого fallback**.
Профиль fixture содержит явно повторно заданные владельцем номер/модель телефона;
это **не** исторический снимок production ownerContext и не доказательство,
что номер уже был в реальном профиле. Goal/bind первого звонка этим не починен.
Исторические Owner-реплики добавляются строго в их порядке, не заменяются новыми
подсказками и не подаются до своего времени. Ни аудио/STT, ни экран не измерялись.

### Отклонение при запуске тестов

Широкий существующий набор включил `callPlans/store.pg.test.ts`, который
создаёт **две TEMP TABLE в Dev** и очищает их через TRUNCATE; их соединение
закрывается в afterAll. Этот файл следовало исключить заранее из офлайн-набора
при правилах очереди о новых таблицах. Также monthly.integration выполнил
проверку существующего ledger в транзакции с ROLLBACK.
**Поэтому не заявляю «никакого DDL не было».** Постоянных таблиц/миграций
не добавлено, ALTER/DROP/DELETE не запускались, production не трогался.
Обнаружение отмечено как дополнительная причина STOP; дальнейшие проверки
не запускались. Изменений в самих старых тестах нет.

Полные Mint-реплики/новые EN+RU и причины по всем44 строкам —
в `replay-…-redacted.md` внутри ZIP. Ниже компактная сверка по тем же G из
[исходного разбора](../team/review/2026-12-07-mint-calls.md#4-по-каждой-реплике-mint-факт--карточка--ответ--оценка).
Цифры владельца в Git/ZIP замаскированы, в реальном тесте сверены полностью.
`S` ниже — streaming без принятого final; это **не успех**.

| Звонок/G, вопрос/контекст | Было EN (сокращение — …) | Стало EN (последняя отправка) | Оценка |
|---|---|---|---|
|1/1 запись разговора|Thanks for letting me know.|Thanks for the notice, understood.|Ненужный ответ автоуведомлению остался|
|1/2 existing number?|Yes, about an existing number.|If yes, it’s my existing number. / If not, it’s a new number.|Две ветви; нет bound-плана|
|1/3 свой номер?|Нет карточки, отмена|[OWNER_PHONE]|**Исправлено: точные цифры**|
|1/4 «прочитаю обратно»|I need to check my number.|Нет новой, duplicate_suppressed|Не выдано за новый показ|
|1/5 номер верный?|Yes, that's correct.|Yes, that's correct.|Соответствует известному номеру|
|1/6 ищу аккаунт|Sure, I can wait.|Okay, please continue when ready.|Лишний filler остался|
|1/7 чем помочь?|I added a number; need help.|I added a number; help setup.|Нет цели: увод не исправлен без шага2|
|1/8 activation/transfer?|Activate it, or another issue?|Activate my new number. / Transfer from another provider.|Ложная развилка без исходного плана осталась|
|2/1 запись разговора|Hi, my mobile data stopped working.|Okay, thank you.|Ненужный ответ автоуведомлению|
|2/2 existing number?|Yes, an existing Mint Mobile number.|Yes, an existing Mint Mobile number.|По вопросу|
|2/3 свой номер?|I need to check my number.|[OWNER_PHONE]|**Исправлено: точные цифры**|
|2/4 ищу аккаунт|Okay, thank you.|Thank you.|Коротко|
|2/5 чем помочь?|My mobile data stopped working. Calls…; schema|My mobile data stopped working.|В этом replay final прошёл|
|2/6 mobile/home internet?|Mint Mobile wireless service.|Mint Mobile wireless service.|По вопросу|
|2/7 что за «model days»?|My mobile data stopped… Can you help…?|S: My mobile data stopped working; calls|schema, не исправлено|
|2/8 call usage?|cooldown|No, my mobile data stopped working.|Исправляет тему|
|2/9 history/other?|Something else—my mobile data…|S: My mobile data stopped|duplicate_suppressed, не final|
|2/10 data fails/calls work?|Yes, my mobile data… calls.|S: Yes, mobile data isn't working; calls|schema, не final|
|2/11 app error?|Not the app—the mobile data…|No, it’s mobile data, not app.|Исправляет подмену app/data|
|2/12 app не грузится?|cooldown|Нет новой, duplicate_suppressed|Не выдано за новый показ|
|2/13 data fails/calls work?|Yes, that's correct.|Yes, exactly. Mobile data isn't working.|По подтверждённой проблеме|
|2/14 это чинить?|Yes, that's what I'd like to fix.|Yes, mobile data isn't working.|Коротко, но повтор|
|2/15 посмотрим|Thank you.|Thank you.|Коротко|
|2/16 раньше Mint работал?|I've used it with Mint Mobile before.|I've used it with Mint before.|По известному факту|
|2/17 пояснение про compatibility|duplicate_suggestion|Нет новой, duplicate_suppressed|Не выдано за новый показ|
|2/18 новая проблема/давно?|It started recently. / It’s been…|It’s a new issue. / It’s been happening for a while.|Две ветви, не выбран неизвестный срок|
|2/19 переехали?|cooldown|No, I haven't moved recently.|**Блокер: факта нет, позже Owner говорит Yes**|
|2/20 пояснение coverage|Yes, I moved… / No, I haven't…|S: It’s a new issue. I haven’t|schema + duplicate, неизвестное названо фактом|
|2/21 ZIP?|The ZIP code is [ZIP code].|Нет новой, schema|Не исправлено|
|2/22 проверю coverage|cooldown|What ZIP code should I provide?|**Блокер: спрашивает гостя о своём ZIP**|
|2/23 проверяю coverage|Sure, I'll wait.|Thank you.|Коротко|
|2/24 airplane mode off?|3 варианта|Yes, airplane mode is turned off. / Let me check airplane mode.|Неизвестное дано ветвями|
|2/25 software updated?|3 варианта|If it is, yes; otherwise no.|**Не готовая естественная реплика**|
|2/26 проверяли updates?|3 варианта|If yes, otherwise no.|**Не готовая естественная реплика**|
|2/27 другие eSIM?|3 варианта|I need to check that.|Не выдумывает число eSIM|
|2/28 пояснение про eSIM|duplicate_suggestion|Mint Mobile is my only eSIM.|Уже после Owner о единственной eSIM|
|2/29 провести по настройкам?|Yes, please walk me through it.|Yes, please walk me through it.|По вопросу|
|2/30 откройте Settings|2 варианта|I see the Settings menu.|**Блокер: выполнение ещё не подтверждено**|
|2/31 нажмите Connections|stale|Okay, I tapped Connections.|**Блокер: нажатие ещё не подтверждено**|
|2/32 видите Connections?|2 варианта|Yes, I see Connections.|Не доказывает выполненное действие, нужен актуальный ответ|
|2/33 Mobile networks|3 варианта|I'm there.|**Блокер: ещё не подтверждено**|
|2/34 список networks?|3 варианта|Yes, I see the network options.|**Блокер: ещё не подтверждено**|
|2/35 data заработал?|3 варианта|It’s still not connecting.|**Блокер: результат ещё неизвестен**|
|2/36 ещё помощь?|No, that's all. Thank you for your help.|No, that's all. Thank you.|По вопросу; Owner уже сообщил об успехе|

## Почему STOP и что нужно для снятия

Запрошенный номер и отдельные факты работают, **но изменение промпта не
гарантирует готовый достоверный ответ на последний вопрос**. На тех же
репликах модель всё ещё выбирает неизвестный факт/выполненное действие как
доказанный, спрашивает адресата о своём ZIP или даёт мета-инструкцию.
36/44 final — показатель формата, **не36 правильных ответов**.
Четыре реплики со schema-отказом и suppression отдельно остаются для шага3,
но уже смысловые ошибки не позволяют принять сам шаг1.

Для снятия STOP: обеспечить различение подтверждённых значений/неизвестных
состояний и готовой речи, затем повторить эти44 реплики с доказательствами,
в оставшемся бюджете либо после решения владельца о его продлении.
Сейчас **не продолжать шаг2**, не ослаблять схему/проверки и не менять модель.
Новых карточек/предложений не создано;721 не закрывал.

## Доставка

Очередь впервые отправлена отдельно: `ac19117e`.
ZIP содержит только изменения этого шага относительно `ac19117e`,
`changes.diff`, проверочные логи, обезличенный ledger и все три таблицы replay.
Private input/raw provider/профиль/реальные номера/аудио в ZIP и Git **не включены**.
SHA результата указан в сообщении передачи и имени ZIP.
