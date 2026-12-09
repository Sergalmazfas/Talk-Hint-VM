# Требования Twilio: A2P 10DLC, ISV, номера, голос и AUP

Дата проверки официальных источников: **09.12.2026**.  
Источники: только официальные страницы `twilio.com/docs`, `help.twilio.com` (`support.twilio.com`), `twilio.com/en-us/legal` и `twilio.com/en-us/changelog`.

---

## 1. A2P 10DLC: бренды, кампании и переписка с брокером / клиентом

Любые SMS/MMS, отправляемые через платформу Twilio на 10-значные номера США (10DLC), операторы США относят к **A2P (Application-to-Person)** и требуют регистрации **Brand** (кто отправляет) и **Campaign** (зачем и как получает согласие).  
Источники: [Programmable Messaging and A2P 10DLC](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc), [A2P 10DLC Brand Registration](https://www.twilio.com/docs/trust-hub/registrations/a2p-10dlc-brand).

### Типы брендов (Brand)

| Тип бренда | Кому подходит | Налоговый ID (EIN / BN) | Кампаний на бренд | Суточный лимит T-Mobile (ориентир по США) | Регистрация бренда (TCR, с 01.08.2025) |
|---|---|---|---|---|---|
| **Sole Proprietor** | Физлица / ИП в США и Канаде **без** EIN / Canadian Business Number | Не требуется (если есть EIN — обязателен Standard или Low-Volume Standard; иначе отказ `30903`/`30915`) | 1 кампания | 1 000 сегментов/день T-Mobile (~3 000 по всем операторам США) | $4.50 разово (без Secondary Vetting) |
| **Low-Volume Standard** | Юрлица с EIN / Tax ID и небольшим объёмом сообщений | Обязателен (до 5 брендов на один Tax ID) | До 5 кампаний (больше — только с обоснованием) | До 2 000 сегментов/день T-Mobile (~6 000 по США; исключение — Russell 3000) | $4.50 разово (без Secondary Vetting) |
| **Standard** | Юрлица с EIN / Tax ID и высоким объёмом / скоростью | Обязателен (до 5 брендов на один Tax ID) | До 5 кампаний (больше — только с обоснованием) | От 2 000 до безлимита в T-Mobile в зависимости от Trust Score | $46.00 разово ($4.50 Brand + $41.50 Secondary Vetting) |

Источники: [A2P 10DLC Overview](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc), [Pricing and Fees for A2P 10DLC Service](https://help.twilio.com/articles/1260803965530-Pricing-and-Fees-for-A2P-10DLC-Service), [Comparison: Sole Proprietor / Low-Volume / Standard](https://help.twilio.com/hc/en-us/articles/4407882914971-Comparison-between-Starter-Low-Volume-Standard-and-Standard-registration-for-A2P-10DLC).

### Типы кампаний (Use Cases) и что подходит для переписки с брокером или клиентом

Основные стандартные типы ([List of campaign use case types](https://help.twilio.com/articles/1260801844470-List-of-campaign-use-case-types-for-A2P-10DLC-registration)):
- `2FA` — коды подтверждения / OTP;
- `ACCOUNT_NOTIFICATION` — статусы аккаунта;
- `CUSTOMER_CARE` — поддержка, обслуживание, двустороннее общение с клиентом/контрагентом;
- `DELIVERY_NOTIFICATION` — статусы доставки/груза;
- `FRAUD_ALERT`, `SECURITY_ALERT`, `HIGHER_EDUCATION`, `K12_EDUCATION`, `POLLING_VOTING`, `PSA`, `AGENTS_FRANCHISES`, `PROXY`;
- `MARKETING` — промо и рассылки;
- `MIXED` — несколько сценариев в одной кампании (ниже скорость, дороже);
- `LOW_VOLUME` (**Low-Volume Mixed**) — до 5 сценариев для Low-Volume / Standard брендов с минимальной ежемесячной платой ($1.50/мес) и минимальным MPS;
- `SOLE_PROPRIETOR` — единственный допустимый use case для Sole Proprietor Brand ($2/мес).

**Что подходит для разговорной переписки пользователя с брокером или клиентом (не маркетинг):**
- Для **юрлица (водитель/диспетчер/малый бизнес с EIN)**: `CUSTOMER_CARE` (или `DELIVERY_NOTIFICATION` для статусов груза), либо `LOW_VOLUME` (Low-Volume Mixed), если совмещаются переписка + уведомления о статусе/записи.
- Для **пользователя без EIN (Sole Proprietor)**: единственный доступный use case — `SOLE_PROPRIETOR` с описанием разговорного/сервисного сценария.
- **Важное ограничение Twilio:** передача чистого **P2P** (обычная личная переписка «человек ↔ человек» без роли приложения/бизнеса) через Twilio Messaging Services прямо **запрещена** ([Twilio Messaging Policy](https://www.twilio.com/en-us/legal/messaging-policy), код отказа [`30912`](https://help.twilio.com/articles/15778026827291-A2P-10DLC-Campaign-Registration-Rejected)). В описании кампании необходимо явно указать, какое приложение/рабочий процесс инициирует/ведёт сообщения (например, координация груза, подтверждение записи, сервисные ответы по запросу клиента/брокера), и **не** допускать холодного аутрича (`cold outreach`).

---

## 2. ISV и Sole Proprietor для пользователей без EIN

### Когда платформа считается ISV
Если вы отправляете сообщения **от имени других людей или бизнесов** (ваших клиентов/пользователей), а не только от имени собственной компании, Twilio классифицирует вас как **ISV (Independent Software Vendor)**. Делить одну кампанию между разными компаниями/клиентами запрещено (код отказа `30926`).  
Источник: [ISV A2P 10DLC Onboarding Overview](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv).

### Архитектура регистрации ISV
Twilio выделяет 6 типов ISV-архитектур ([Architecture types](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv#architecture-types)):
- **Совместимые:** Тип #1 (отдельный subaccount на клиента — **рекомендован Twilio**), Тип #2 (общий аккаунт, отдельный Messaging Service на клиента), Тип #4 (свои правила сегментации).
- **Несовместимые с A2P 10DLC:** Типы #3, #5 и #6 (когда разные клиенты делят один Messaging Service / одну кампанию без разделения по брендам).

Для каждого клиента с EIN ISV регистрирует по API ([Standard / Low-Volume ISV API Guide](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv-api)):
1. **Primary Customer Profile** (сама платформа TalkHint — один раз).
2. **Secondary Customer Profile** (на каждого клиента) в Trust Hub.
3. **TrustProduct** (`a2p_profile_bundle`) и **BrandRegistration** (Standard или Low-Volume Standard).
4. **Messaging Service** + **US A2P Campaign** (с привязкой номеров клиента).

### Sole Proprietor для людей без EIN (через ISV API)
Источник: [New Sole Proprietor A2P 10DLC Registration for ISVs: API Walkthrough](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv-api-sole-prop-new), [Direct Sole Proprietor Registration Overview](https://help.twilio.com/articles/52779180539803).

- **Кто имеет право:** только жители/ИП США и Канады **без EIN / Canadian Business Number**. Если у клиента есть LLC/Corp/EIN — регистрировать как Sole Proprietor запрещено (`30903`, `30915`).
- **Что нужно собрать у клиента:** реальное имя и фамилия (или DBA — нельзя Account ID/email), валидный адрес в США или Канаде (допускается PO Box), email, контактный телефон и **личный мобильный номер США/Канады для OTP**.
- **Проверка по OTP:** на личный мобильный номер клиента отправляется SMS-подтверждение (OTP), на которое клиент обязан ответить.
  - **Запрещено** использовать номер CPaaS (включая номер Twilio).
  - **Лимит TCR (пожизненный по всем провайдерам):** один мобильный номер можно использовать для OTP-подтверждения Sole Proprietor Brand **не более 3 раз**; один email и один адрес — **не более 10 раз**.
- **Лимиты Sole Proprietor:**
  - **1 кампания** на бренд;
  - **1 номер телефона** (10DLC) на кампанию;
  - пропускная способность — минимальный уровень (**1 MPS** на AT&T/T-Mobile/Verizon);
  - суточный лимит — **1 000 сегментов/день** на T-Mobile (~3 000/день по всем операторам США).
- **Цены (TCR pass-through, актуальны после повышения 01.08.2025, [Pricing and Fees](https://help.twilio.com/articles/1260803965530-Pricing-and-Fees-for-A2P-10DLC-Service)):**
  - Brand Registration (Sole Proprietor или Low-Volume Standard): **$4.50** разово;
  - Brand Registration (Standard с Secondary Vetting): **$46.00** разово ($4.50 + $41.50); Vetting Appeal: **$11.00**;
  - Campaign Vetting Fee: **$15.00** разово за каждую кампанию;
  - Ежемесячная плата за кампанию: **$2.00/мес** (Sole Proprietor), **$1.50/мес** (Low-Volume Mixed), **$10.00/мес** (Standard use cases), **$3.00/мес** (Charity), **$5.00/мес** (Emergency);
  - Плюс стандартная цена Twilio за SMS/MMS и carrier pass-through fees за каждый сегмент.
- **Сроки:** Brand обычно проверяется от нескольких минут до нескольких рабочих дней (OTP для Sole Proprietor зависит от ответа пользователя); ручная проверка кампании (Campaign Vetting) занимает от нескольких дней до 2–3 недель; Primary Compliance Profile в Trust Hub — до **7 рабочих дней** ([Requirements for Calling US and Canada](https://help.twilio.com/articles/42720101060379)).

---

## 3. Политика, условия, форма согласия, Message Flow, образцы и коды отказов `309xx`

Источники: [A2P 10DLC Campaign Onboarding Guide](https://help.twilio.com/articles/11847054539547-A2P-10DLC-Campaign-Approval-Requirements), [Gather Business Info](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/collect-business-info), [Campaign Registration Rejected](https://help.twilio.com/articles/15778026827291-A2P-10DLC-Campaign-Registration-Rejected), [Changelog: New A2P 10DLC Rejection Codes](https://www.twilio.com/en-us/changelog/new-a2p-10dlc-campaign-rejection-error-codes).

### Обязательные требования к документам и форме согласия (CTA / Opt-In)
1. **Публичный живой сайт** без авторизации (`30907`, `30919`, `30920`, `30921`, `30922`): название бизнеса, контакты, описание сервиса и SMS-сценария должны совпадать с Brand и Campaign.
2. **Privacy Policy (обязательный URL `PrivacyPolicyUrl`, `30908`, `30933`):** публичная HTTPS-страница с **прямым запретом** передавать/продавать мобильные данные и SMS-согласие третьим лицам/аффилиатам в маркетинговых целях (`30932`).
3. **Terms and Conditions (обязательный URL `TermsAndConditionsUrl`, `30934`):** публичная HTTPS-страница с описанием SMS-программы, частоты сообщений, «Message and data rates may apply», контактов поддержки и инструкций STOP/HELP.
4. **Форма согласия (Call to Action / Opt-In):**
   - Согласие на SMS **нельзя** делать обязательным условием регистрации/покупки (`30923`, `30931`).
   - Чекбокс согласия должен быть **снят по умолчанию** (активный opt-in) и отделён от принятия общих Terms/Privacy (`30925`).
   - Маркетинговое согласие — **отдельно** от сервисного/информационного (`30913`).
   - В тексте CTA прямо рядом с формой должны быть указаны: (1) тип сообщений, (2) частота, (3) «Message and data rates may apply», (4) «Reply STOP to unsubscribe» / HELP (`30924`).
   - Если форма скрыта за логином (например, в мобильном приложении) — в `message_flow` нужно приложить публичную ссылку на скриншоты потока (`30921`).
5. **`message_flow` (40–2048 символов, на английском языке, `30909`, `30910`, `30917`):** пошаговое описание каждого способа получения согласия (веб-форма, устное, бумажное, QR, ключевое слово) с точными текстами и ссылками.
6. **Образцы сообщений (`message_samples`, 2–5 шт.):** реальные тексты с переменными в скобках (`[Name]`, `[Date]`), названием бренда и хотя бы в одном образце — «Reply STOP to opt out»; флаги `has_embedded_links` / `has_embedded_phone` должны соответствовать образцам; обязательны автоответы на `STOP` и `HELP` (и подтверждение opt-in для повторяющихся кампаний).

### Основные коды отказов `309xx` (включая обновление от 15.09.2026)

| Код | Причина отказа |
|---|---|
| `30900` / `30901` / `30902` | Недопустимый use case / таймаут регистрации / отказ DCA2 |
| `30903` / `30914` / `30915` | Некорректная регистрация Sole Proprietor (есть EIN/юрлицо, неверные данные, несовпадение названия) |
| `30907` / `30919` / `30920` / `30921` / `30922` | Проблемы с сайтом (не работает, только форма, за логином, нет описания бизнеса/SMS, не совпадает с брендом) |
| `30908` / `30932` / `30933` | Нет публичной Privacy Policy, нет `PrivacyPolicyUrl` или отсутствует запрет передачи/продажи SMS opt-in данных третьим лицам |
| `30934` | Отсутствует `TermsAndConditionsUrl` |
| `30909` / `30917` | Неполный или неподтверждённый `message_flow` / Call to Action |
| `30910` / `30911` | Заполнено не на английском языке / шаблонный дублированный текст в полях |
| `30912` | Сценарий выглядит как P2P вместо A2P (не описан слой приложения) |
| `30913` | Маркетинговое и информационное согласие не разделены |
| `30923` / `30924` / `30925` / `30931` | Согласие на SMS обязательно для сервиса, нет обязательных формулировок CTA, чекбокс отмечен по умолчанию или нельзя отказаться |
| `30926` / `30927` | Несколько компаний делят одну кампанию / доказательства opt-in от другой компании |
| `30963` / `30964` / `30969` / `30977` / `30984`–`30986` | Расширенные коды от 15.09.2026: несоответствующие URL, незаполненный шаблон, маркетинг в немаркетинговой кампании, несовпадение типа кампании и описания |

---

## 4. Номера США, пул, передача пользователю, CNAM и STIR/SHAKEN

Источники: [Phone Number Senders](https://www.twilio.com/docs/numbers-and-senders/phone-number-senders), [Phone Number Regulatory Guidelines](https://www.twilio.com/en-us/guidelines/regulatory), [Requirements for Calling US and Canada (+1)](https://help.twilio.com/articles/42720101060379), [Trusted Calling with SHAKEN/STIR](https://www.twilio.com/docs/voice/trusted-calling-with-shakenstir), [Brand your calls using CNAM](https://www.twilio.com/docs/voice/brand-your-calls-using-cnam).

- **Регуляторные требования к местным номерам США (US Local):** для самой **покупки** US Local номера регуляторный bundle (Regulatory Bundle) не требуется (в отличие от многих не-американских стран).
- **Покупка пулом и передача пользователю:** технически допустимо покупать US-номера на основной аккаунт или subaccount и назначать пользователю, **но**:
  - для **SMS (A2P 10DLC)** номер пользователя должен быть привязан к **его** зарегистрированной кампании/бренду (нельзя отправлять SMS разных компаний из одной общей кампании — `30926`), а в случае Sole Proprietor — максимум **1 номер на кампанию**;
  - при переназначении номера другому клиенту номер необходимо отвязать от прежнего Messaging Service / кампании и очистить старые согласия/suppression.
- **Исходящие звонки в США/Канаду (`+1`):** **с 3 августа 2026** всем аккаунтам Twilio требуется одобренный **Primary Compliance Profile** (Business или Individual для резидентов США/Канады; только Business для нерезидентов) в Trust Hub. Проверка занимает до **7 рабочих дней**, поддержка вручную ограничение не снимает.
- **STIR/SHAKEN:** криптографическая подпись исходящих звонков (уровни аттестации `A` — клиент известен и подтверждено право на Caller ID; `B` — клиент известен, право на номер не подтверждено; `C` — шлюз/международный). Для получения аттестации **A** на исходящих звонках с номеров Twilio требуется одобренный Trust Hub Customer Profile и продукт SHAKEN/STIR Trust Product с привязкой номеров.
- **CNAM (Caller ID Name):** в статусе Public Beta; доступен **только для номеров США**; требует Business Profile с **EIN или DUNS** (физлицам без EIN недоступен); отображается только у операторов/абонентов с поддержкой CNAM.

---

## 5. Голосовые звонки с ИИ и SMS: Twilio AUP и Messaging Policy

Источники: [Twilio Acceptable Use Policy (AUP)](https://www.twilio.com/en-us/legal/aup), [Twilio Messaging Policy (обновлена 13.04.2026)](https://www.twilio.com/en-us/legal/messaging-policy).

- **Соблюдение законов и согласий (AUP — Violations of Laws or Standards):** запрещено нарушать применимые законы (включая TCPA, FCC-правила для AI-генерированного голоса/robocalls и законы штатов о согласии на запись звонков), в том числе требования:
  - **(a)** получать согласие **до** передачи, записи, сбора или мониторинга данных и коммуникаций;
  - **(b)** соблюдать запросы на отказ (**opt-out**).
- **Запрет фальсификации личности/происхождения (AUP — Falsification of Identity or Origin):** нельзя вводить получателя в заблуждение относительно личности отправителя/звонящего или происхождения звонка/сообщения.
- **Ответственность за конечных пользователей (End Users):** клиент Twilio (TalkHint) отвечает за соблюдение AUP всеми своими End Users и обязан довести требования AUP до них; при нарушении Twilio вправе заблокировать аккаунт.
- **Дополнительные правила Messaging Policy:**
  - запрещён **P2P**-трафик через Twilio Messaging Services;
  - обязательно предварительное информированное согласие (prior express consent) от каждого получателя конкретному отправителю на конкретную тему;
  - **доказательства согласия (Proof of Consent)** должны храниться минимум до отзыва согласия и предоставляться Twilio по письменному запросу (дата и способ получения);
  - если сервис используется конечными пользователями (ISV-сценарий), платформа обязана требовать от них получения предварительного письменного согласия (prior express written consent) у их получателей.
