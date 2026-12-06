# Retell: зафиксированные настройки Кати и голосовой Агаты

Срез: 2026-12-06T22:11:49.180Z UTC. Только чтение.
Решение владельца: **Катя работает хорошо; сохранить как есть**.
Никаких create/update/delete/publish, звонков, TTS или смены параметров не было.

## Основные ссылки

- Катя C: [prompt](katya-c-production-prompt.md), [settings](katya-c-production-settings.md).
- Катя C-reserve: [prompt](katya-c-reserve-production-prompt.md), [settings](katya-c-reserve-production-settings.md). Тот же агент, не23-й агент.
- Катя legacy: [prompt](katya-legacy-production-prompt.md), [settings](katya-legacy-production-settings.md).
- Агата production: [prompt](agata-production-prompt.md), [settings](agata-production-settings.md).
- [Отчёт и проект раздела паспорта](report.md).
- [Дословные серверные шаблоны опубликованной версии](server-production-prompts.md).

## Как читать снимок

Найдено22 подходящих агента, включая Dev/стенды/репетиционные копии; это НЕ
заявление о22 работающих агентах. Production-группа определена по callback,
а не по факту последнего звонка. Выбор профиля в БД/историю звонков не читали.
Все ответы GET agent: version0, is_published=false. Последнее — поле Retell,
не признак выключенного агента и не статус Publish приложения. В нашем
телефонном коде версия передаётся явно при регистрации звонка.

У21 агента custom-llm: статического general_prompt/llm_id в Retell нет.
Речь/модель/серверные tools — на нашем backend. Один старый стенд использует
Retell LLM: его единственный general_prompt дословно `{{talkhint_instructions}}`.
Значение переменной конкретной сессии/персональный план из этих API не получить.
Нет данных — так и написано; отсутствующий reminder/voicemail не принят за0/off.

Production /api/build на talkhint.app и callback-домене Кати показал одинаковый
SHA `e477ea6c74585be71f63bc43b2a236bcd300918d`, dirty=false. Серверные блоки взяты именно оттуда,
не из нового Dev18d97c5e. Полный runtime-prompt конкретного разговора не
реконструирован: план/факты/время/флаги зависят от сессии.

## Полный каталог

| Агент в API | ID | Версия | Engine | Группа/ограничение | Файлы |
|---|---|---:|---|---|---|
| Агата · Voice A/B Dev · B · faaf629535 | `agent_b6f36236f107cde2d9a9c7b7c1` | 0 | custom-llm | Dev/стенд; активность не проверялась | [prompt](agata-ab-b-dev-prompt.md) / [settings](agata-ab-b-dev-settings.md) |
| Агата · Voice A/B Dev · A · faaf629535 | `agent_c5894ccd05aab4f125ad0172d7` | 0 | custom-llm | Dev/стенд; активность не проверялась | [prompt](agata-ab-a-dev-prompt.md) / [settings](agata-ab-a-dev-settings.md) |
| Агата · TalkHint · b9a3bbb7d2 | `agent_569c05c9fe36156264e8ff2e1f` | 0 | custom-llm | production callback | [prompt](agata-production-prompt.md) / [settings](agata-production-settings.md) |
| Агата · TalkHint · faaf629535 | `agent_6f8afb862db703809271f93cf3` | 0 | custom-llm | Dev/стенд; активность не проверялась | [prompt](agata-dev-prompt.md) / [settings](agata-dev-settings.md) |
| Katya stand manners v1 | `agent_70936e8ec08d751505f76b5755` | 0 | custom-llm | Dev/стенд; активность не проверялась | [prompt](katya-manners-v1-dev-prompt.md) / [settings](katya-manners-v1-dev-settings.md) |
| TalkHint Rehearsal DEV · e949236a364b9b15ffab | `agent_60472119b5aed386215cfa9eff` | 0 | custom-llm | репетиционная копия, активность не проверялась | [prompt](katya-rehearsal-e949236a364b9b15ffab-prompt.md) / [settings](katya-rehearsal-e949236a364b9b15ffab-settings.md) |
| TalkHint Rehearsal DEV · a757ab3135772d4fddbf | `agent_11f700d73f451967f899daacd9` | 0 | custom-llm | репетиционная копия, активность не проверялась | [prompt](katya-rehearsal-a757ab3135772d4fddbf-prompt.md) / [settings](katya-rehearsal-a757ab3135772d4fddbf-settings.md) |
| TalkHint Rehearsal DEV · fb7d4ec01831c17edfa1 | `agent_27b668b03f4967771cf62caf03` | 0 | custom-llm | репетиционная копия, активность не проверялась | [prompt](katya-rehearsal-fb7d4ec01831c17edfa1-prompt.md) / [settings](katya-rehearsal-fb7d4ec01831c17edfa1-settings.md) |
| TalkHint Rehearsal DEV · b8e5a66b1ec33634cfc2 | `agent_f815ff6bb8b90540b3ef950fc2` | 0 | custom-llm | репетиционная копия, активность не проверялась | [prompt](katya-rehearsal-b8e5a66b1ec33634cfc2-prompt.md) / [settings](katya-rehearsal-b8e5a66b1ec33634cfc2-settings.md) |
| TalkHint Rehearsal DEV · a2d840665677ccb8a079 | `agent_049307a065b89f6ec512cdc0be` | 0 | custom-llm | репетиционная копия, активность не проверялась | [prompt](katya-rehearsal-a2d840665677ccb8a079-prompt.md) / [settings](katya-rehearsal-a2d840665677ccb8a079-settings.md) |
| TalkHint Rehearsal DEV · 841c8de94005db824770 | `agent_92ebfd3b1abc4105b07e744f1e` | 0 | custom-llm | репетиционная копия, активность не проверялась | [prompt](katya-rehearsal-841c8de94005db824770-prompt.md) / [settings](katya-rehearsal-841c8de94005db824770-settings.md) |
| TalkHint Rehearsal DEV · 8e9d4eb0cd24c37c033e | `agent_7e93c4a0784b9f7c01bd72a105` | 0 | custom-llm | репетиционная копия, активность не проверялась | [prompt](katya-rehearsal-8e9d4eb0cd24c37c033e-prompt.md) / [settings](katya-rehearsal-8e9d4eb0cd24c37c033e-settings.md) |
| TalkHint Rehearsal DEV · bf15f3104d8b854b8bfc | `agent_7a8e1f91803b58f505eb325a28` | 0 | custom-llm | репетиционная копия, активность не проверялась | [prompt](katya-rehearsal-bf15f3104d8b854b8bfc-prompt.md) / [settings](katya-rehearsal-bf15f3104d8b854b8bfc-settings.md) |
| TalkHint Rehearsal DEV · 251c49bdbd8890f428e9 | `agent_550b14503dee53174e9eae5205` | 0 | custom-llm | репетиционная копия, активность не проверялась | [prompt](katya-rehearsal-251c49bdbd8890f428e9-prompt.md) / [settings](katya-rehearsal-251c49bdbd8890f428e9-settings.md) |
| TalkHint Secretary Lab — Retell + Engine Dev · speed C · waiting-dev | `agent_f747b5e6f367555d17e540afce` | 0 | custom-llm | Dev/стенд; активность не проверялась | [prompt](katya-waiting-dev-prompt.md) / [settings](katya-waiting-dev-settings.md) |
| TalkHint Secretary — Telephone + Engine · 101e221446 · C | `agent_610e002220ebc2393cc95791be` | 0 | custom-llm | production callback | [prompt](katya-c-production-prompt.md) / [settings](katya-c-production-settings.md) |
| TalkHint Secretary Lab — Retell + Engine Dev · speed C | `agent_60783c2dbbc828060eb33f4b6c` | 0 | custom-llm | Dev/стенд; активность не проверялась | [prompt](katya-c-lab-prompt.md) / [settings](katya-c-lab-settings.md) |
| TalkHint Secretary Lab — Retell + Engine Dev · speed B | `agent_651592fec51e84f7b729d91de6` | 0 | custom-llm | Dev/стенд; активность не проверялась | [prompt](katya-b-lab-prompt.md) / [settings](katya-b-lab-settings.md) |
| TalkHint Secretary — Telephone + Engine · 101e221446 | `agent_55b47dfa07ae2498066981bf00` | 0 | custom-llm | production callback | [prompt](katya-legacy-production-prompt.md) / [settings](katya-legacy-production-settings.md) |
| TalkHint Secretary — Telephone + Engine · faaf629535 | `agent_91e00535a4dba8432a3eb50d42` | 0 | custom-llm | Dev/стенд; активность не проверялась | [prompt](katya-legacy-dev-prompt.md) / [settings](katya-legacy-dev-settings.md) |
| TalkHint Secretary Lab — Retell + Engine Dev | `agent_e5f6e3eda5bb46f4a0f496afc9` | 0 | custom-llm | Dev/стенд; активность не проверялась | [prompt](katya-a-lab-prompt.md) / [settings](katya-a-lab-settings.md) |
| TalkHint Secretary Lab — Retell Dev | `agent_fff07b1d77132d18895cec8e07` | 0 | retell-llm | Dev/стенд; активность не проверялась | [prompt](katya-retell-llm-lab-prompt.md) / [settings](katya-retell-llm-lab-settings.md) |

## Проверки и маскировка

- GET agent22 + GET retell llm1 в финальном проходе, всеHTTP200. Первый
  контрольный проход также23 GET; всего46 GET и один read-only POST списка
  `/v2/list-agents`. Другие POST/PATCH/PUT/DELETE не вызывались.
- Версии и last_modification_timestamp совпали в обоих чтениях.
- ID агентов/LLM и версии сохранены; секреты, телефоны, email и личные
  значения маскируются до записи/вывода. Дефолтные личные dynamic values
  скрываются; runtime значения сессии вообще не запрашивались.
- URL-шаблоны с `{{ticket}}` сохранены без percent-перекодирования;
  секретные query/userinfo, если есть, маскируются.
- Фиксированные prompt-блоки не пересказаны; в масках указаны места замены.
  Исходники функций сборки отдельно помечены как исходники, не runtime-prompt.
- При создании API-снимка паспортv18 не менялся; проект14 строк был
  подготовлен в [отчёте](report.md#passport-draft). После отдельного
  «Да, добавить раздел» владельца текст внесён в
  [паспортv19](../../product/passport.md#катя-в-retell--как-работает-сейчас);
  [решение](../../decisions-log.md#d-2026-12-06-retell-passport-approved).
- Снимок не является командой автоматически применить конфигурацию обратно.
