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
