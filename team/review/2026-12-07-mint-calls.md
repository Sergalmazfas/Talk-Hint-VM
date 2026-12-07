Прочитал перед работой: паспорт v31, последние записи журнала решений 07.12.2026, hint-experiments.

# Mint, 07.12.2026: два production-звонка, инженерная сверка

**Только диагностика.** Код/iOS, production, БД, Secrets, модели и отправка
писем не менялись; звонки, запись аудио, платный анализ и replay не запускались.
Добавлен только этот документ. Номер владельца в GitHub обозначен
`[OWNER_PHONE …7485]`: сверено полное совпадение с номером из обращения владельца,
но лишнюю копию персонального номера в Git не добавляю. Номер поддержки публичный.

## 0. Источники и границы доказательств

- Read-only production SELECT: `calls`, `hint_call_plans`, соответствующие
  `chat_messages`, `chat_agata_sessions`, два `call_lab_jobs` с source/report/journal.
- Production runtime logs: 13:50–14:16 UTC, дополнительно точечные окна;
  фильтры Hint, UtteranceComplete, CallPlan. Страницы с выводами не усечены;
  CallPlan-сообщений в проверенном окне не найдено. Это не означает отсутствия bind:
  у второго звонка есть сам сохранённый bound snapshot.
- У обоих звонков `metadata.codeVersion.commit` =
  **`d017aa8582c290c3b51358730e1f052d31eb0068`**, `dirty=false`,
  `builtAt=2026-12-07T13:43:54.198Z`,
  `sourceHash=f95020f2034d4e4dae3485cd0e63ba0a84ba2e58f25ca19661bf5bf5ad8e5211`.
  Локальный `6fe31f1a` — последующая пустая запись «Published your App»,
  не версия мозга этих звонков.
- В UI-диагностике телефон сообщил **build 29**; бинарник/Xcode archive и
  os.Logger телефона не получены. Чтение iOS-исходников на d017aa85 не доказывает
  их побайтовое совпадение с установленным бинарником.
- Доступ к production-БД/серверным логам **есть**. Не найдены в этих источниках:
  оригинальное аудио, дословные RU-тексты карточек, полный сырой ответ отклонённой
  генерации, полный отправленный prompt каждого запроса, видеозапись экрана.
  Это отсутствие сохранённых данных, а не отсутствие доступа к БД.
- Реплики ниже — **сохранённый STT**, не проверенная аудиорасшифровка.
  Искажения вроде `model`, `mother`, `coal` сохранены как наблюдения; WER без
  исходной записи/эталона не вычисляется.
- «Нужная подсказка» ниже — **инженерная оценка**, не ответ реально запущенной
  модели и не ретроспективное знание фактов, которых ещё не было в разговоре.

**Что уже пробовали:** [hint-experiments](../hint-experiments.md) фиксирует
общий ранний конвейер 06.12 (стенд Deep 0.896/1.344 с, Real 0.895/1.635 с,
не экран телефона), fallback в прежний DeepHint и сохранение полного плана
опросника 07.12 (синтетика 2/2, не реальный iPhone).
Эти звонки показывают: сохранение фактов второго опросника сработало,
использование собственного номера — нет; цель скорости ещё не подтверждена.
Замену на GPT Live исправлением не считаю и не предлагаю.

## 1. Какие звонки и какой мозг реально работал

| | Звонок 1 | Звонок 2 |
|---|---|---|
| calls.id | `b442ca1d-457f-4166-afd0-07b776ebd2d0` | `f9b48b5d-8ec7-45de-a88f-66b34d78318d` |
| Chicago (UTC−6) | 07:56:56.500–07:58:38.381 | 08:06:28.936–08:13:51.086 |
| UTC | 13:56:56.500–13:58:38.381 | 14:06:28.936–14:13:51.086 |
| Длительность по calls | 101.881 с | 442.150 с |
| Набранный адресат | Mint, `+18006837392` | тот же |
| Реальный подсказчик | **RealHint**, wire `liveHint`, `gpt-realtime-2.1` text-only | **DeepHint**, сначала общий конвейер `gpt-5.6-terra`, затем прежний DeepHint, та же модель |
| Смена пути | fallback не зафиксирован | **14:07:27.066 UTC**, `HINT_CARD_INVALID` → legacy `english-first` |
| Уши | Deepgram Flux; candidatePipeline disabled | Deepgram Flux; candidatePipeline disabled |
| План в звонке | **не привязан** | **опросник / preparation**, привязан |
| Итог по STT | дошли до ошибочной развилки «activation / transfer»; дальше ответа нет | после изменения network mode владелец/поддержка сообщили, что интернет работает |

В первом `hintPreferredProvider=deepHint` **не** означает, что работал DeepHint:
это поле предпочтения может обновляться позднее через настройки. Реальный
`hintProvider=liveHint`, события и settlement имеют модель Realtime.
Во втором общий `hintPipeline=flux-eager-shared` также не означает, что весь
звонок прошёл ранним путём: есть отдельный `hintFallback` и legacy-записи.
Перевод речи/карточки после fallback — отдельная стадия `english-first`
([код](../../server/liveHintEnglishFirst.ts)), а не другой голосовой подсказчик.

## 2. Откуда план, что сохранилось и что дошло до мозга

### Звонок 1: Агата подготовила план, но он не попал в звонок

Агата/Retell была активна 13:54:17–13:56:36 UTC; её чат:
`387db126-82e0-471f-aac5-dad2114c62d0`.
Сохранённая карточка сообщения `0bff5298-b4db-4ad5-8551-4367119aae98`
подтверждена в 13:56:28.482 UTC как план
`706bc8c2-be75-4a26-b783-9d6ad41c3f50`.

| Поле | Содержимое сохранённого плана Агаты |
|---|---|
| goal | `Owner will call Mint Mobile support himself using TalkHint hints to find out why mobile data stopped working on his Samsung S25 and how to restore it.` |
| facts | Samsung S25; мобильный интернет раньше работал; владелец говорит сам с подсказками; публичный номер поддержки известен из чата, но актуальность не проверена |
| sayAsk | проблема с мобильными данными; что проверить/изменить; следующий шаг при неудаче |
| expectedQuestions | работал ли интернет раньше: да; звонки/SMS и время начала: неизвестно |
| targetPhone | **отсутствует / SQL NULL**, хотя номер поддержки есть строкой внутри ownerFacts |
| номер владельца | **в этом плане отсутствует**; в проверенных сообщениях данного чата перед первым звонком не найден. Это не опровержение слов владельца о другом сообщении/более раннем контексте |
| disclosure | allowed: модель телефона/проблема; forbidden: пароли/PIN/OTP/payment, а также широкое `personal account details from saved data` |
| состояние при чтении | `pending`, `call_sid=NULL`: не использован |

На `/twilio/voice` в 13:56:56.431 есть `HintPrepared=1`, **нет**
`HintPlanId/HintPlanHash`. В calls.metadata нет `callPlan`, `goalText`,
`goalIntakeOrigin`; `preparedOpening` — `planId=neutral, source=neutral`,
отправлен в 13:56:59.096.

**Первая подтверждённая точка разрыва:** карточка Агаты существует, но
**targetPhone не структурирован, явный planId/hash телефон не передал**.
[CallPlanStore.bind](../../server/callPlans/store.ts#L81) без выбора не подхватывает
любой план с NULL-адресатом по совпадению номера в свободном тексте.
Автоматически привязывать произвольный план к любому набранному номеру опасно;
исправлять нужно передачу/выбор адресата, не ослаблять owner/target binding.
Почему именно пользователь не выбрал/телефон не удержал эту карточку —
нет os.Logger/события выбора, этот участок **не установлен**.

`preparedPlanContext` для этого звонка остаётся `""`.
Общий мозг получает JSON `{goal, plan:"", conversation:last24}` из
[websocket.ts:3331](../../server/websocket.ts#L3331), а не полный чат Агаты.
Сам профиль `ownerContext` в этот callback **вообще не включён**:
он используется в других путях, но не эквивалентен контексту общего мозга.
Поэтому нет основания говорить «мозг знал номер из памяти».

### Звонок 2: факты опросника сохранены, bind успешен

План `9b65250d-b1e6-46e7-ae7b-b82b7a73d0da`:
создан **14:06:05.009**, `intakeOrigin=preparation`,
`targetPhone=+18006837392`, hash
`fbc3b5b17fdd0a617b96bdfd194e80f74b9de0c4645e07a1422976ffab6a2bc0`.
Оба поля переданы в TwiML-запросе **14:06:28.599**.
`boundAt=14:06:29.014`, состояние `consumed`: bind **доказан**.

- **goal дословно:** «Добиться восстановления мобильного интернета Mint Mobile
  на Samsung S25, при том что звонки и остальные функции работают. Вместе с
  поддержкой определить причину и выполнить необходимые действия; если интернет
  не заработает, получить конкретный следующий шаг или передачу проблемы
  техническому специалисту.»
- **sayAsk:** `Hi, my Mint Mobile data stopped working on my Samsung S25, but calls still work. Can you help me restore it?`
- **ownerFacts:** девять строк/частей, не нормализованная карточка фактов.
  Сначала длинная скопированная карточка Агаты (включая её unknown/запреты),
  затем вопросы опросника и ответы владельца. Номер владельца присутствует
  **несколько раз**, цифрами и с дефисами; есть явное «это ваш номер телефона».
  Есть «сотовая связь работает… кроме интернета», Samsung S25.
- `unknowns=[]`, `expectedQuestions=[]`, `disclosurePolicy.allowed=[]`;
  forbidden снаружи — passwords/PIN/OTP/SSN/payment credentials.
  Старый широкий запрет на personal account details **остался внутри**
  цитируемого текста Агаты в ownerFacts.
- В `calls.metadata.callPlan` сохранён весь snapshot с plan/hash/boundAt;
  дополнительно `goalText`, `goalIntakeOrigin=preparation`.
- [websocket.ts:3286](../../server/websocket.ts#L3286) формирует
  `preparedPlanContext=callPlanContext(parsed.data)`;
  общий DeepHint получает его в поле `plan`, а legacy после fallback —
  через `buildContextProviderChain(...) + preparedPlanContext`.
  Доказано по snapshot + неизменному коду/успешным запросам, **полный сетевой
  prompt отдельно не сохранён**.
- Сам JSON plan — 3 687 символов, весь подготовленный контекст с обвязкой
  существенно меньше лимита `context.slice(0,12000)` на раннем запросе номера.
  Доказательств, что номер был обрезан этим лимитом, нет.

**Следовательно:** дефект второго звонка — не «опросник потерял цифры до БД».
Цифры дошли до сохранённого плана; они спрятаны в длинных Q/A вместо отдельного
подготовленного ответа, а разрешения противоречивы.

## 3. Номер владельца и правило личных данных

В **обоих** звонках реально вышло `I need to check my number.`:
первый — 13:57:33.860–33.899; второй — 14:07:07.652–07.783 UTC.

1. В первом мозгу **не передали план/номер**, и его безопасная реакция
   на неизвестное своё значение соответствует общему guard. Ошибка выше — bind.
2. Во втором номер уже есть, но
   [callPlanContext](../../shared/callPlan.ts#L52) требует
   `permitted by disclosurePolicy.allowed`; allowed пуст,
   а внутри ownerFacts цитируется запрет раскрытия personal account details.
   [EAGER_CORE](../../server/hintEager/policy.ts#L57) добавляет
   `Do not disclose sensitive values without explicit owner intent`.
   Нет структурированного ответа «это мой номер; можно продиктовать именно
   поддержке по её запросу». Это **подтверждённый конфликт/неполнота контракта**.
3. Сама модель не оставляет рассуждений о причине выбора; нельзя доказать,
   какой именно из этих пунктов решил исход. Это **не установленная строка
   chain-of-thought**, а воспроизводимое противоречие входных правил.
4. Детерминированный `redactSensitive` не прячет любой номер телефона:
   [hintShape.ts:48–69](../../server/hintShape.ts#L48) явно разрешает собственный
   телефон, маскирует SSN/13–19 цифр; aggressive 6+ применяется к USER_INPUT.
   Offline-проверка на вымышленном 10-значном номере: обычный путь сохраняет
   его, aggressive USER_INPUT заменяет на `[your number]`.
   Здесь общая карточка — SAY, и журнал содержит готовую фразу «I need…»,
   **не** факт удаления цифр постфильтром.

**Минимальное направление исправления, не выполнено:** собственный телефон
отдельным подтверждённым фактом/ответом с целевым разрешением на диктовку Mint;
отличать его от PIN/OTP/пароля и не превращать процитированные старые запреты
в актуальную политику. Нельзя просто отключать защиту всех личных данных.

## 4. По каждой реплике Mint: факт → карточка → ответ → оценка

Обозначения:
`G` — порядковый номер Guest/STT; `S` — общий shared; `L` — legacy после fallback.
EN в колонке — сохранённый текст (у shared последний полный, кроме явно
отмеченного оборванного). RU **не сохранён ни в events/snapshots, ни в
call_lab source**, поэтому ниже `RU=?`, а не выдуманный перевод.
Точные RU-ревизии восстановить нельзя. `Owner` — следующая сохранённая реплика
до следующего смыслового вопроса; «—» не доказывает, что человек молчал в аудио.
В длинных цитатах отмечены сокращения `…`; полная речь есть в `calls.transcript`.

### Звонок 1 — RealHint, все восемь Guest-реплик

| G | Mint (STT) | Вышедшая EN / RU и ревизии | Следующий Owner (STT) | Как должно было помочь (оценка) |
|---|---|---|---|---|
|1|FYI, your call may be monitored or recorded for training purposes.|S `Thanks for letting me know.` r1–5; RU=?|—|Не подсказывать ответ на автоуведомление; подготовленная проблема должна оставаться доступной.|
|2|You've reached Mint Mobile. I'm Mint Fox, your Mint Mobile AI assistant, here to help with all things Minty. Just checking. Are you calling about an existing Mint Mobile number?|S `Yes, about an existing number.` r1–5; RU=?|`Yes. I bought an additional number.`|`Yes, an existing Mint Mobile number.`; не изобретать покупку.|
|3|Great. Thanks for letting me know. To get started, could you please tell me your main Mint mobile number?|Запрос отменён при новой реплике G4; новой карточки нет.|—|После bind — подтверждённый `[OWNER_PHONE]`; без него нельзя угадать.|
|4|I'll read it back to confirm before we continue.|S `I need to check my number.` r1–6; RU=?|Полный `[OWNER_PHONE …7485]` цифрами.|Не терять открытый вопрос G3; дать известный номер, а не «проверю».|
|5|Okay. So I've got [OWNER_PHONE …7485]. Is that right?|S `Yes, that's correct.` r1–3; RU=?|`Yes. That's correct.`|Та же короткая фраза, только при точном совпадении номера.|
|6|Thanks. I'm just looking for your Mint Mobile account.|S `Sure, I can wait.` r1–4; RU=?|—|Обычно не требуется реплика: не заполнять каждую паузу.|
|7|Thanks for being part of the Mint Mobile family. How can I help you today?|S `I added a number; need help.` r1–6; RU=?|`I ordered the number. I need help.`|`My mobile data stopped working.` — это известная цель плана, который не привязали.|
|8|Just to check, are you trying to activate your new Mint mobile number, or is this about transferring your number from a different provider?|S `Activate it, or another issue?` r1–5; RU=?|Дальше ответа в STT нет.|`Neither. My mobile data stopped working.`; вышедшая карточка зеркалит вопрос вместо исправления ложной развилки.|

G3 был отменён, потому что новый `StartOfTurn` пришёл через 479 мс после
старта генерации; это продолжение того же запроса номера, не обязательно
смена смысла. Карточка для номера всё-таки появилась на G4, но без номера.

### Звонок 2 — DeepHint: 36 Guest-реплик

| G | Mint (STT, цитата/сокращённая цитата) | Вышедшая EN / RU; состояние | Следующий Owner (STT, цитата/сокращение) | Нужная помощь (оценка, не новая генерация) |
|---|---|---|---|---|
|1|FYI, your call may be monitored or recorded for training purposes.|S `Hi, my mobile data stopped working.` r1–6; RU=?|—|Не произносить вступление в автоуведомление; держать к началу разговора.|
|2|You've reached Mint Mobile… Are you calling about an existing Mint Mobile number?|S `Yes, an existing Mint Mobile number.` r1–6; RU=?|`an existing main mobile number.`|Карточка по вопросу; хорошо.|
|3|Great. I just need to verify your Mint mobile number… Could you please read your ten digit Mint mobile phone number to me?|S `I need to check my number.` r1–2; RU=?|Полный `[OWNER_PHONE …7485]` цифрами.|Дать подтверждённый собственный номер из плана.|
|4|Thanks. I'm just looking for your Mint Mobile account.|S `Okay, thank you.` r1–3; RU=?|—|Можно не отвечать; не обязательная карточка.|
|5|Tastic. Thanks for being part of the Mint Mobile family. How can I help you today?|S r1–5, последняя EN `My mobile data stopped working. Calls`; final отвергнут `schema`, RU=? → fallback.|`My model days stop at working calls.`|`My mobile data stopped working.` / следующим шагом уточнить, что звонки работают.|
|6|Just to check, is your question about Mint Mobile wireless service or about home Internet?|L `Mint Mobile wireless service.`; RU=?|`Minh bundle wireless service.`|По вопросу, кратко.|
|7|Thanks for clarifying. Could you tell me a bit more about what you mean by model days of networking calls?|L `My mobile data stopped working on my Samsung S25, but calls still work. Can you help me restore it?`; RU=?|Ответ после G9: `My model is assumption calcium… Samsung s twenty five, but coal still working.`|`Mobile data fails. Calls still work.` — короче и проще произнести.|
|8|Are you asking about your call usage?|L dropped `cooldown`; отдельной карточки нет.|—|Не подтверждать usage; удержать исправляющий ответ про mobile data.|
|9|call history, or something else with your Mint Mobile wireless service?|L `Something else—my mobile data stopped working on my Samsung S25, but calls still work.`; RU=?|`My model is assumption calcium… but coal still working.`|`Mobile data, not calls or history.`|
|10|Thanks for explaining… do you mean your mobile data or Internet isn't working on your Samsung s twenty five but you can still make calls?|L `Yes, my mobile data isn’t working on my Samsung S25, but I can still make calls.`; RU=?|`Yes. My mobile that isn't working… but I can still make calls.`|`Yes. Data fails; calls still work.`|
|11|Got it. Your Mint mobile app isn't working… Are you seeing an error message when you try to open the app?|L `Not the app—the mobile data itself isn’t working. I’m not seeing an app error.`; RU=?|После G12: `Not the app. The model date itself isn't working. I am not seeing an app error.`|`Not the app. Mobile data fails.` — верно исправить подмену data → app.|
|12|does it just not load at all?|L dropped `cooldown`.|Тот же ответ про data.|Не заменять исправляющую G11 подтверждением app.|
|13|Thanks for clarifying… mobile data Internet isn't working… but you can still make calls?|L `Yes, that's correct.`; RU=?|`Yes. That's correct.` после G14.|Карточка по вопросу.|
|14|If that's right, I can help troubleshoot your data connection. Is that what you'd like to fix?|L `Yes, that's what I'd like to fix.`; RU=?|`Yes. That's correct.`|Одна короткая подтверждающая карточка вместо конкурирующих G13/G14.|
|15|Okay. Let's take a look at that.|L `Thank you.`; RU=?|—|Не обязательно отвечать.|
|16|Thanks for confirming. First, is your Samsung s twenty five a new phone for you, or have you used it with Mint Mobile before?|L `I've used it with Mint Mobile before.`; RU=?|После G17: `I heard the the the main model before.`|`It worked with Mint Mobile before.` — факт есть в плане.|
|17|This helps me check if it's a compatibility or setup issue.|L dropped `duplicate_suggestion`.|Ответ G16.|Оставить полезную G16, не создавать вторую карточку.|
|18|Thanks. Next, is this data issue something new, or has it been happening for a while?|L CHOICE `It started recently.` / `It's been happening for a while.`; RU=?|Нет отдельного ответа на срок.|Две короткие альтернативы, не объявлять срок известным.|
|19|Also, have you moved to a new area recently|L dropped `cooldown`.|После G20: `Yes. I moved recently.`|Сохранить новый вопрос в составе текущей карточки, не потерять за сроком G18.|
|20|This helps me check if it's a coverage or network change.|L CHOICE `Yes, I moved recently.` / `No, I haven't moved recently.`; RU=?|`Yes. I moved recently.`|По перенесённому вопросу G19; сам переезд заранее неизвестен.|
|21|Thanks for letting me know. Could you tell me the ZIP code where you're using your phone now?|L `The ZIP code is [ZIP code].`; RU=?|После G22: ZIP произнесён цифрами.|До ответа ZIP неизвестен: коротко предложить проверить/назвать свой ZIP, не подставлять выдуманный.|
|22|I'll check Mint Mobile coverage in your new area.|L dropped `cooldown`.|ZIP цифрами.|Не отменять вопрос G21 из-за поясняющего хвоста.|
|23|I'm just checking your coverage now.|L wait_state `Sure, I'll wait.`; RU=?|—|Не обязательно говорить; это не вопрос.|
|24|Great news… excellent four g coverage and five g… Since coverage looks good… Is airplane mode turned off on your Samsung s twenty five?|L CHOICE `Yes, airplane mode is turned off.` / `No, airplane mode is on.` / `Let me check that now.`; RU=?|`Yes. About mortgage insurance over.`|Не угадывать настройку; две короткие ветви либо «проверю», без длинного набора.|
|25|Perfect. Next, is your phone software up to date?|L CHOICE `Yes, it is up to date.` / `No, it isn't.` / `Let me check that now.`; RU=?|После G26: `Yes. It's a Prius. I checked recently, and it's up to date.`|Одна карточка на вопрос об обновлении; не повторять filler G24.|
|26|sometimes not having the latest update can mess with your data connection. Have you checked for any software updates recently?|L CHOICE `Yes, I checked recently, and it's up to date.` / `No, I haven't checked recently.` / `Let me check for updates now.`; RU=?|`I checked recently, and it's up to date.`|Обновить ту же краткую карточку; не третья вариация «проверю».|
|27|Awesome… do you have any other eSIMs installed… or is Mint Mobile the only one?|L CHOICE `Mint Mobile is the only eSIM installed.` / `I have another eSIM installed.` / `I'm not sure. How can I check?`; RU=?|После G28: `Mine's model is the only ESIM installed.`|Короткие ветви, не утверждать конфигурацию до ответа.|
|28|Sometimes extra eSIMs can cause issues with data.|L dropped `duplicate_suggestion`.|Ответ G27.|Оставить G27.|
|29|Thanks for confirming… let's try changing your network mode… Would you like me to walk you through…?|L `Yes, please walk me through it.`; RU=?|`Yes, please.` / `Walk me through it.`|Та же фраза, можно короче `Yes, please. Walk me through it.`|
|30|Great. First, open the settings app… Let me know when you see the settings menu.|L CHOICE `I see the Settings menu.` / `I'm opening it now.`; RU=?|`Yeah. I see this headset for you.`|Короткие ветви по фактическому действию, не говорить «открыл» заранее.|
|31|Awesome. Next, scroll down and tap on connections.|L dropped `stale`, новая G32.|—|Сохранить смысл инструкции до вопроса G32, не считать dropped доказательством пустого экрана.|
|32|you see that option in your settings menu?|L CHOICE `Yes, I see Connections.` / `No, I don't see it.`; RU=?|`Yes. I see connections.`|По вопросу.|
|33|Perfect. Next, tap on mobile networks. Let me know when you're there.|L CHOICE `I'm in Mobile networks now.` / `I'm looking for it now.` / `I don't see Mobile networks.`; RU=?|`Yeah. I didn't model that truck now.`|Две короткие ветви о том, найден ли раздел.|
|34|Great. Next… network mode or preferred network type… Do you see a list… five g, LTE, or four g?|L CHOICE `Yes, I see the list.` / `I don't see that option.` / `I'm looking for it now.`; RU=?|`Yes. I see the list.`|Коротко подтвердить видимый экран; не угадывать.|
|35|Awesome. Now turn off automatic selection… pick either five g or LTE four g… Did your mobile data start working, or is it still not connecting?|L CHOICE `Yes, my mobile data is working now.` / `No, it's still not connecting.` / `I'm still checking it.`; RU=?|`Oh, yes. My mother is is working now.`|`Yes, mobile data works now.` / `No, still not working.`|
|36|That's fantastic news. Glad your mobile data is back up and running. Is there anything else I can help you with today?|L `No, that's all. Thank you for your help.`; RU=?|`No. That's all. Thank you.` / `for your help. Thanks so much.`|`No, thank you. That's all.`|

CHOICE выше показывает отдельные варианты; сохранённое legacy EN также содержит
обёртку `If yes: "…" / If no: "…"`. Это не одна фраза для произнесения.
После fallback действуют старые форматы: встречаются **три варианта**, длинные
EN и повторяющийся check-filler — контракт общего пути «≤6 слов, ≤2 вариантов»
уже не соблюдается. Fallback спас разговор, но изменил качество/скорость.

### Сохранённые shared-ревизии

Все промежуточные EN-приращения (через `→`), последний `F` — final;
RU при streaming формируется как `""`, дословный RU final в журнал не записан.
Не смешивать shared utteranceId `200000x` с GST `Gx`: есть дополнительный счётчик.

| Звонок / G / epoch | EN-ревизии по порядку | Время UTC первой → последней |
|---|---|---|
|1/G1/e2|r1 Thanks for → r2 Thanks for letting → r3 Thanks for letting me → r4 Thanks for letting me know. → r5 F без изменения EN|13:57:07.520 → 08.175|
|1/G2/e4|r1 Yes, about → r2 Yes, about an → r3 Yes, about an existing → r4 Yes, about an existing number. → r5 F|13:57:19.021 → 19.055|
|1/G3/e6|Нет карточки; отмена `new_turn` в 13:57:31.031|—|
|1/G4/e8|r1 I need → r2 I need to → r3 I need to check → r4 I need to check my → r5 I need to check my number. → r6 F|13:57:33.860 → 33.899|
|1/G5/e10|r1 Yes, that's → r2 Yes, that's correct. → r3 F|13:57:50.273 → 50.306|
|1/G6/e13|r1 Sure, I → r2 Sure, I can → r3 Sure, I can wait. → r4 F|13:57:59.023 → 59.146|
|1/G7/e15|r1 I added → r2 I added a → r3 I added a number; → r4 I added a number; need → r5 I added a number; need help. → r6 F|13:58:04.712 → 04.913|
|1/G8/e18|r1 Activate it, → r2 Activate it, or → r3 Activate it, or another → r4 Activate it, or another issue? → r5 F|13:58:21.956 → 22.010|
|2/G1/e2|r1 Hi, my → r2 Hi, my mobile → r3 Hi, my mobile data → r4 Hi, my mobile data stopped → r5 Hi, my mobile data stopped working. → r6 F|14:06:40.309 → 40.333|
|2/G2/e4|r1 Yes, an → r2 Yes, an existing → r3 Yes, an existing Mint → r4 Yes, an existing Mint Mobile → r5 Yes, an existing Mint Mobile number. → r6 F|14:06:51.355 → 51.562|
|2/G3/e6|r1 I need to check my number. → r2 F|14:07:07.652 → 07.783|
|2/G4/e9|r1 Okay, thank → r2 Okay, thank you. → r3 F|14:07:21.266 → 21.351|
|2/G5/e11|r1 My mobile → r2 My mobile data → r3 My mobile data stopped → r4 My mobile data stopped working. → r5 My mobile data stopped working. Calls; **final не прошёл schema**|14:07:26.955 → 26.970; отказ 27.064|

Последний сырой JSON/ошибка Zod не сохранены: подпричина `>6 слов`, пустой RU
или иной формат **не доказана**. В audit есть только `reason=schema`,
поэтому не объявляю автоматически «это точно лимит слов».

## 5. Почему цель первого звонка пустая на экране

**Доказано:** у звонка нет goalText/callPlan, при старте не передан planId/hash,
нейтральное opening; общий мозг также без preparedPlanContext.
В iOS [InCallViewController:296](../../ios/TalkHint/UI/InCallViewController.swift#L296)
поле берёт локальный callGoal только в prepared-режиме, иначе пустое.
Само `HintPrepared=1` не доставляет текст цели и не является подтверждением
bind/выбранной карточки. Позднего сохранённого goal для этого звонка нет.
Какую именно локальную ветку прошёл build29, без его os.Logger неизвестно.
Это не доказательство «сервер скрыл непустую цель».

## 6. Почему EN новая, а RU старая

Есть **конкретный дефект iPhone-кода**, не только медленный перевод:

1. [showSuggestion:989–998](../../ios/TalkHint/UI/InCallViewController.swift#L989):
   при новом EN и пустом translation старый `suggestionSecondaryLabel.text`
   **не очищается**, выставляется только `isHidden=true`.
2. В конце того же вызова идёт
   [updateHintTranslation:1052–1057](../../ios/TalkHint/UI/InCallViewController.swift#L1052):
   видимость снова вычисляется из **старого непустого text** и collapsed,
   без `hasHintTranslation`. При раскрытом переводе старый RU снова виден.
3. Shared streaming специально передаёт пустой RU до final.
   Legacy english-first тоже сначала EN, затем отдельный translation update:
   задержка делает старый RU заметным. Смена карточек не атомарна по паре EN/RU.
4. Сервер legacy проверяет utterance/epoch и неизменность EN перед поздним RU
   ([websocket.ts:2561–2585](../../server/websocket.ts#L2561)).
   Это не устраняет старый текст, уже оставшийся на iPhone.
5. Для звонка2 у **17 реально отправленных RU-updates** интервал
   `translationSentAt − sentAt`: **p50 1.796 с, p95 2.760 с**.
   Ещё есть translationReady без translationSent — не считать их доставленными.
   Например G24: EN 14:10:40.943, RU update 14:10:43.703.

Пустой RU → непустой прежний label → повторное раскрытие следует прямо из кода;
сохранённой посекундной записи экрана нет, поэтому точные ошибочные RU-строки
конкретного показа установить нельзя. Это касается **RU-смысла подсказки**;
дословные переводы речи Mint/их точные времена отдельно не сохраняются.

## 7. Скорость: только доступные границы, без подмены конца речи

Физический конец звука Mint **не измерен**. Ниже EndOfTurn — время серверного
события Flux, уже включающее STT/VAD/сеть. Отрицательное значение означает,
что ранняя карточка отправлена до EndOfTurn, не доказательство быстрого экрана.
Квантили nearest-rank, `ceil(p*n)`.

| Измерение | n | p50 | p95 |
|---|---:|---:|---:|
|Звонок1 RealHint: Flux EndOfTurn → первый `card_sent`|7|0.724 с|1.188 с|
|Звонок1: первый card_sent → ACK|7|0.144 с|0.184 с|
|Звонок2 общий DeepHint до fallback: Flux EndOfTurn → первый card_sent|5|0.943 с|0.955 с|
|Звонок2 общий: card_sent → ACK|4|0.156 с|0.159 с|
|Звонок2 legacy: STT final → отправленный полный EN (сохранённый summary total)|24|1.368 с|2.177 с|
|Звонок2 legacy: STT final → ACK|24|1.618 с|2.327 с|
|Звонок2 legacy: trigger → ready (brain summary)|23 model-запроса, без wait_state|1.323 с|1.954 с|
|Звонок2 legacy: STT final → trigger (summary)|23 model-запроса|0.025 с|0.854 с|
|Звонок2 legacy: ready → sent (summary)|24|0.021 с|0.147 с|
|Звонок2 legacy: sent → ACK (summary)|24|0.163 с|0.471 с|
|Звонок2 legacy: EN sent → RU sent|17|1.796 с|2.760 с|
|Физический конец речи → экран iPhone, оба звонка|0|**не измерено**|**не измерено**|

Первый shared-показ по каждой Guest-реплике относительно Flux EndOfTurn, мс:
звонок1 G1=613, G2=1030, G3=отмена, G4=1188, G5=885, G6=635,
G7=724, G8=−435. Звонок2 G1=955, G2=881, G3=943, G4=953,
G5=886 (карточка осталась streaming, final отвергнут).
Не складывать p95 отдельных стадий в «общий p95».

**Почему «не измерено» на телефоне:** оба
`hintDeviceTiming={basis:same_phone_monotonic_only,complete:false,measurements:[]}`.
[UnavailableGuestSpeechEnd](../../ios/TalkHint/Calls/HintDeviceTiming.swift#L36)
в production всегда возвращает nil: у текущего Twilio DefaultAudioDevice
нет подключённого источника фактически услышанного конца речи собеседника
на монотонных часах телефона. Render-hook существует, но без второй временной
точки числовая метрика намеренно не отправляется. Это реальный пробел
инструментирования, а не «не было ни одной подсказки».
UI visibility с Date/ACK не заменяют его; mixed shared/legacy ещё и использует
разные ID. В первом legacy `hintsSent=0` тоже **не** означает отсутствие
RealHint: его 34 ревизии/7 карточек находятся в `liveHint.events`.

## 8. Почему номер поддержки неудобно скопировать у Агаты

Сохранённый ответ `9c83b102-eca8-49c0-8fa8-1bc9f374855e`,
13:54:36.319 UTC, status complete, содержит отдельной строкой
**`+1 800 683 7392`**, цифрами, не прописью.

- Offline исполнение текущего `copyableValues` над этой строкой:
  **`[{kind:"phone",value:"+1 800 683 7392"}]`**.
- [publicMessage](../../server/chat/repository.ts#L29) рассчитывает
  presentation/copyItems при выдаче complete assistant; в этой строке usage
  нет documentHidden/agataSuperseded/admin-visibility. Production env
  `CHAT_READABLE_ANSWERS_ENABLED` как обычная переменная не задана; код default on.
  Это не чтение реального HTTP-ответа телефона и не проверка переменной,
  если её намеренно хранили как secret.
- [ChatViewController:1570–1645](../../ios/TalkHint/Chat/ChatViewController.swift#L1570)
  содержит Copy all и отдельные кнопки из presentation.copyItems;
  [ChatMessagePresentation](../../ios/TalkHint/Chat/ChatMessagePresentation.swift)
  поддерживает kind phone. В ветке live `voice_*` message controls не рисуются,
  а общий Copy all не является кнопкой «только номер».

**Точная причина отсутствия кнопки на конкретном экране не доказана**:
нет screenshot/DTO этого ответа на телефоне, бинарника build29 и os.Logger.
Код backend не требует ручного выделения и этот формат номера распознаёт.
Нужно проверить доставку presentation в live Agata → history refresh и
рендер установленного build29; не приписывать дефект regex без доказательства.
Сейчас это **жалоба владельца + локализованный участок iPhone/DTO**, не
подтверждённый серверный отказ копирования.

## 9. Что реально сделали разборы/QA, без повторной отправки

Два сохранённых job: `e129c993…` (звонок1) и `c194b24b…` (звонок2),
оба `report_ready`, attempts=1, **`QA: расхождения не устранены`**.
Журнал уже существовавшей автоматизации содержит `mail:sent_confirmed`
в 14:00:33.776 / 14:16:06.336 UTC. В рамках этой задачи ничего не отправлено.

- QA1 отвергла, в частности, «нет вообще данных о подготовке»:
  есть диагностическое событие opening; разбор пропустил `How can I help…`.
  Нельзя хвалить `Activate it, or another issue?` только за похожесть на
  слова гостя: это вопрос обратного направления и потеря исходной проблемы.
- QA2 верно поправила приёмщика: ожидаемый результат **есть в goal**,
  жалоба владельца относилась к неподготовленному **номеру**, не ко всем подсказкам.
  Пустые expectedQuestions/unknowns — факт структуры, но не доказательство,
  что в ownerFacts совсем нет фактов/неизвестного.
- dropped G8/G12/G19/G22 сами по себе **не доказывают пустой экран**:
  перед ними могли оставаться карточки на тот же смысл.
- Source экспортирует shared snapshots **без RU, ACK и sourceTurnIndex**.
  Поэтому AI-разборы пишут «задержка неизвестна», хотя исходные calls.metadata
  ещё содержат события, позволяющие посчитать ограниченную серверную метрику.
  Это потеря наблюдаемости в адаптере источника, не отсутствие событий вообще.
- GitHub HintJournal в production пишет `export pending; retry scheduled`.
  Поэтому пустой `team/hint-calls.md` **не** означает, что этих звонков не было.
  Причина отказа GitHub этим чтением не установлена, автоматизацию не запускал.

## 10. Поломки и где исправлять — без реализации

| Поломка | Причина одной строкой / степень доказанности | Где | Размер |
|---|---|---|---|
|Первый звонок без цели/фактов|План Агаты без targetPhone остался pending; телефон не передал planId/hash; bind не состоялся. Это доказано; причина отсутствия выбора на iPhone неизвестна.|Сервер: подготовитель/адресат; iPhone: выбор/удержание плана и передача ID|Средняя|
|Свой номер не предложен во втором|Номер сохранён внутри Q/A, но нет подготовленного ответа/целевого разрешения; allowed пуст и процитирован широкий privacy-запрет. Конфликт доказан, внутренний выбор модели неизвестен.|Сервер: questionnairePlan/callPlanContext/общий factual contract|Средняя|
|Профиль не часть общего раннего контекста|Callback shared передаёт goal/plan/conversation, но не ownerContext; читать профиль другим путём недостаточно.|Сервер: общий context builder|Средняя|
|Общий DeepHint отвалился после пяти реплик|Final JSON не прошёл schema; сохранён только общий reason, точная подпричина/сырой ответ потеряны.|Сервер: parser/audit и обработка отказа без потери корректной карточки|Средняя|
|После fallback длинно/три варианта/повторы|Legacy путь не сохраняет ограничения общего конвейера ≤6 слов/≤2 вариантов и его anti-loop память.|Сервер: совместимость fallback с общим контрактом|Средняя|
|Новая EN со старой RU|Пустой перевод не очищает secondaryLabel.text, updateHintTranslation раскрывает старый текст.|iPhone: showSuggestion/updateHintTranslation|Малая|
|RU действительно запаздывает|English-first делает перевод после EN; в 17 отправках p50 1.796 с, p95 2.760 с дополнительного ожидания.|Сервер: стадия RU, не задерживать EN ради неё|Средняя|
|Нет полной метрики до экрана|Production GuestSpeechEndSource=nil, фактический конец гостевого звука на часах телефона не подключён.|iPhone: источник remote speech-end + привязка render/ID, серверная приёмка телеметрии|Большая|
|Короткие хвосты перезапускают/теряют вопрос|G3→G4 звонка1 отменяет запрос при новом turn; у legacy хвосты попадают в cooldown. Потеря номера не объясняется только этим.|Сервер: общий учёт незакрытого вопроса/turn continuation|Средняя|
|Копирование номера Агаты неудобно|Жалоба есть, regex и кнопки в исходниках есть; точный сломанный DTO/рендер build29 не получен.|iPhone + проверка live Agata/history DTO; не подтверждённый regex-баг|Малая, после локализации|
|Разборы теряют имеющиеся измерения/RU|Shared snapshots не сохраняют RU/готовность/ACK/turn mapping для аналитического source.|Сервер: audit + callLab source, без записи аудио|Средняя|
|В GitHub нет строк этих звонков|HintJournal export pending, хотя private reports существуют; точная ошибка GitHub не установлена.|Сервер/доступ GitHub: диагностика экспортера|Не оценён до причины|

**Главное:** исправление №1 — не смена модели. Первый звонок потерял план на
границе выбора/bind; второй сохранил номер, но не превратил его в разрешённый
ответ; затем schema fallback вернул старый, более длинный путь. Рассинхрон
EN/RU имеет самостоятельный конкретный дефект iPhone. Никакие исправления
этим отчётом не применены.
