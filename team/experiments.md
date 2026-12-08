# Журнал экспериментов (TalkHint)

Формат: дата · что поменяли · что ожидали · что получили.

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
