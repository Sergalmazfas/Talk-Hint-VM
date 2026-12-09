План запуска: [План: официальные звонки и SMS TalkHint](PLAN.md) · Рабочие юридические документы: [legal/docs/](docs/)

# TalkHint — собранные документы: App Store, Twilio/SMS, конкуренты и черновики

Собрано 09.12.2026 (только чтение Dev БД, локальных файлов репозитория/Replit и Object Storage). Тексты из базы и файлов выгружены как есть, без дописывания и исправлений, кроме замены чувствительных данных на `[скрыто]`.

## Таблица найденных файлов

| Файл | Откуда взят (путь или ID в базе) | Дата | Что внутри | Черновик или готово |
|---|---|---|---|---|
| [app-store/apple-organization-enrollment-note.md](app-store/apple-organization-enrollment-note.md) | `attached_assets/Pasted--Organization-enrollment-Enrollment-Pending--1778870518_1778870518645.txt` | 2026-05-15 | Заметка о статусе Apple Developer Organization enrollment (Enrollment Pending) и план упаковки под App Store / TestFlight | Черновик |
| [app-store/secretary-mobile-external-snapshot.md](app-store/secretary-mobile-external-snapshot.md) | Dev БД `talkhint_project_models` (`owner_key=47704265`, `new-country`, `DOC-TALKHINT-SECRETARY-MOBILE-EXTERNAL-SNAPSHOT`) | 2026-10-26 | Полный снимок внешнего Secretary Mobile: App Store Connect app ID (`6826266326`), bundle ID (`app.replit.talkhintsecretary`), сборка 0.1.0 (2), TestFlight-границы | Черновик (на согласовании) |
| [app-store/iphone-release-readiness.md](app-store/iphone-release-readiness.md) | `docs/chat-1a/IPHONE_RELEASE_READINESS.md` | 2026-11-09 | Подготовка сервера и iPhone-сборки TalkHint Chat к выпуску (проверки, оставшиеся пункты) | Черновик |
| [twilio-sms/talkhint-client-readiness.md](twilio-sms/talkhint-client-readiness.md) | `docs/roadmap/talkhint-client-readiness.md` | 2026-10-22 | Единый roadmap клиентской готовности: №1 карантин SMS/записи, №2 AI disclosure и отказ (FL §934.03 / CA §632 / WA §9.73.030 / 18 U.S.C. §2511), №7 Twilio SMS readiness (ISV, A2P 10DLC, STOP/HELP), №8 набор юр. документов, benchmark HighLevel / Smith.ai / Goodcall / Retell / ElevenLabs / Twilio | Черновик |
| [twilio-sms/provider-data-matrix-2026-10-22.md](twilio-sms/provider-data-matrix-2026-10-22.md) | `docs/roadmap/provider-data-matrix-2026-10-22.md` | 2026-10-22 | Матрица провайдеров (Twilio, OpenAI, Deepgram, ElevenLabs, Cartesia, Google, ChatGPT): обучение, хранение, регионы, DPA, пробелы и допустимые формулировки | Черновик (требуется внешняя сверка) |
| [twilio-sms/requirements.md](twilio-sms/requirements.md) | Официальные источники Twilio (`twilio.com/docs`, `help.twilio.com`, `twilio.com/en-us/legal`, `changelog`) | 2026-12-09 | Требования Twilio: A2P 10DLC (бренды, кампании, разговорный сценарий), ISV и Sole Proprietor без EIN (лимиты, OTP, цены, сроки), политика/CTA/`message_flow`/образцы/коды `309xx`, номера США/CNAM/STIR-SHAKEN, AUP и Messaging Policy для ИИ-звонков и SMS | Готово (справка с датой проверки) |
| [twilio-sms/current-state.md](twilio-sms/current-state.md) | Код (`server/`, `shared/`, `talkhint/public-site/`), Dev БД, Twilio API (read-only), `https://talkhint.app` | 2026-12-09 | Фактическое состояние: 7 номеров Twilio, пул `available_numbers` и `phone_numbers`, карантин `sendSmsSafely`, 0 Messaging Services / 0 A2P / 0 Trust Hub, заглушки `/privacy`, `/terms`, `/support` на `talkhint.app` (со строками кода) | Готово (снимок состояния) |
| [twilio-sms/checklist.md](twilio-sms/checklist.md) | Сводка по `requirements.md` и `current-state.md` | 2026-12-09 | Таблица «требование \| ссылка \| есть у нас \| чего нет» по всем пунктам Twilio | Готово |
| [competitors/vocalingo.md](competitors/vocalingo.md) | Dev БД `talkhint_project_models` (`COMP-654c135e-f96b-462f-af4d-bcaf316284cd`, v4) | 2026-10-25 | Карточка VocaLingo: App Store (`id6758815817`), Google Play, статья обработки данных (`how-vocalingo-processes-your-data`), функции, номера, цены, поддержка | Черновик (снимок из базы) |
| [competitors/lingvanex.md](competitors/lingvanex.md) | Dev БД `talkhint_project_models` (`COMP-7d2581eb-4250-4a20-9aa3-f11ae0828077`, v5) | 2026-10-25 | Карточка Lingvanex — Phone Call Translator: App Store (`id1367461351`), Google Play, SMS US/Canada, второй номер, цены, поддержка | Черновик (снимок из базы) |
| [competitors/taraai-aicall.md](competitors/taraai-aicall.md) | Dev БД `talkhint_project_models` (`COMP-59448812-f63f-40c7-ab5b-a59e7a144fe7`, v3) | 2026-10-25 | Карточка AI Call — TaraAI: App Store (`id6744344005`), Google Play, ссылка и выдержки из `1aicall.com/privacy`, AI Phone Agent, транскрипты | Черновик (снимок из базы) |
| [competitors/aiphone.md](competitors/aiphone.md) | Dev БД `talkhint_project_models` (`COMP-53735118-2a35-4497-808d-c454bbeecb2f`, v3) | 2026-10-25 | Карточка AI Phone (Second Phone Number Inc): App Store (`id6465173251`), Google Play, ссылка и выдержки из `aiphone.ai/pp`, SMS/auto-reply, второй номер | Черновик (снимок из базы) |
| [competitors/aiphone-owner-benchmark-2026-11-04.md](competitors/aiphone-owner-benchmark-2026-11-04.md) | `attached_assets/Pasted--5-AI-Phone-propo-1793828983853_1793828983853.txt` | 2026-11-04 | Бенчмарк AI Phone по скриншотам владельца: цены, баллы, автоуведомление о переводчике в начале звонка, опыт владельца | Черновик (proposed) |
| [competitors/guardianly.md](competitors/guardianly.md) | Dev БД `talkhint_project_models` (`COMP-d48bf3c7-da39-4137-9551-5e43a93a0ff7`, v2) | 2026-10-25 | Карточка Guardianly: App Store (`id6747626007`), `guardianly.ai/privacy`, `guardianly.ai/tos` (28.09.2025), SMS consent/opt-out tracking, локальное хранение транскриптов и voicemail через Twilio | Черновик (снимок из базы) |
| [competitors/pbench-manual-pass-2026-10-26.md](competitors/pbench-manual-pass-2026-10-26.md) | Dev БД `talkhint_project_models` (`DOC-PBENCH-MANUAL-PASS-2026-10-26`) | 2026-10-26 | Сводный ручной проход пяти конкурентов (VocaLingo, Lingvanex, TaraAI, AI Phone, Guardianly) по 16 публичным страницам | Черновик (на рассмотрении) |
| [competitors/quo-info-lg-quo.md](competitors/quo-info-lg-quo.md) | Dev БД `talkhint_project_models` (`owner_key=47704265`, `new-country`, элемент `INFO-LG-QUO`) | 2026-10-25 | Предварительная находка по Quo (inboxes, Sona AI transfer, group texting/SMS, phone menu) | Черновик (гипотеза) |
| [competitors/muse-research-summary.md](competitors/muse-research-summary.md) | `docs/agata-muse-research.html` | 2026-11-28 | Исследование Muse from Meta (интерфейс, голос, облачный компьютер, ссылки на официальные публикации) | Черновик |
| [our-drafts/public-site-privacy-terms-support-drafts.md](our-drafts/public-site-privacy-terms-support-drafts.md) | `talkhint/public-site/app.js` (строки 321–335) | 2026-10-22 | Текущие тексты страниц `/privacy`, `/terms`, `/support` на публичном сайте TalkHint (заглушки «Publication pending») | Черновик (заглушки) |
| [our-drafts/chatgpt-plugin-public-review.md](our-drafts/chatgpt-plugin-public-review.md) | `docs/talkhint-plugin-public-review.md` | 2026-10-20 | Подготовка плагина TalkHint для каталога ChatGPT, включая раздел 4: требования к публичным Privacy, Terms, Support и OAuth | Черновик |

## Что не найдено (и где искали)

Поиск выполнен по всем следующим источникам:
- **Репозиторий и рабочая папка Replit:** корень, `docs/` (включая `docs/roadmap/`, `docs/chat-1a/`, `docs/reviews/`), `reports/`, `attached_assets/` (текстовые, `.md`, `.json`, списки файлов внутри `.zip`), `.agents/`, `talkhint/` (включая `talkhint/public-site/`), `team/`, `apps/`, `client/`, `server/projectModel/research/`.
- **База Dev (только чтение):** `talkhint_project_models` (все 6 строк, ветки `original` и `new-country`, `documents`, `elements`, `competitorDirectory`), `company_document_versions` (84 документа), `company_v3_document_versions` (89 уникальных `DOC-…`), `company_v3_text_snapshots` (2 630 снимков), `company_v3_entities`.
- **Object Storage (`@replit/object-storage`):** проверен список всех 36 объектов (в бакете лежат только аудио репетиций `rehearsal/`, вложения чата `talkhint-chat/`, портреты `team/` и 1 архив `company-transfer/new-country/.../transfer.ndjson.gz`; отдельных юридических/App Store/Twilio файлов нет).

По результатам поиска **не найдено**:
1. **App Store (`legal/app-store/`):**
   - Готовое описание приложения для App Store (App Store listing copy, subtitle, keywords, promotional text) — **не найдено**.
   - Анкета App Review / Review Notes (тестовый аккаунт, инструкции ревьюеру) — **не найдено**.
   - Заполненная анкета Age Rating — **не найдено**.
   - Заполненная декларация App Privacy (Data Collection / App Privacy Nutrition Labels) — **не найдено**.
2. **Twilio SMS / A2P 10DLC (`legal/twilio-sms/`):**
   - Заполненные формы регистрации Brand и Campaign (A2P 10DLC / Trust Hub / Toll-Free Verification) — **не найдено**.
   - Сведения об EIN и юрлице для регистрации Brand — **не найдено**.
   - Утверждённый текст SMS opt-in / opt-out / HELP программы для сайта и формы — **не найдено**.
3. **Наши готовые юридические документы (`legal/our-drafts/`):**
   - Готовые тексты Privacy Policy, Terms of Service / Terms of Use, SMS Consent Policy, Recording / AI Disclosure уведомлений — **не найдено** (на сайте в `talkhint/public-site/app.js` стоят честные заглушки «Publication pending»).
4. **Конкуренты (`legal/competitors/`):**
   - **Quo:** отдельных выгрузок Privacy Policy, Terms, SMS-согласия и описания в App Store — **не найдено** (есть только продуктовая заметка `INFO-LG-QUO`).
   - **Muse (Meta):** отдельных выгрузок Privacy Policy, Terms, SMS-согласия и описания в App Store — **не найдено** (есть только продуктово-интерфейсное исследование `agata-muse-research.html`).
   - **VocaLingo, Lingvanex, TaraAI, AI Phone, Guardianly:** полные тексты их Privacy Policy / Terms не сохранялись — в базе хранятся только структурированные карточки со ссылками и выдержками (выгружены выше как есть).

## Редактирование чувствительных данных (`[скрыто]`)

- `legal/competitors/aiphone-owner-benchmark-2026-11-04.md`: заменён упоминавшийся тестовый номер телефона на `[скрыто]`.
- Ключи, пароли, EIN, SSN, номера банковских карт/счетов, личный адрес и личный телефон владельца в остальных выгруженных файлах отсутствовали (проверено автоматическим сканированием перед коммитом).
