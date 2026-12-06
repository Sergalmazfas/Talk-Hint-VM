# Структура и роли TalkHint — главная версия

Этот файл — каноническое описание структуры/ответственности в GitHub по
[решению владельца](decisions-log.md#d-2026-12-06-team-primary).
Ниже сохранены исходные роли и ограничения их доказательств; этим изменением
новые роли не утверждаются, сотрудники не запускаются и ресурсы не выдаются.
Команды должны получать описания отсюда через [планируемую проекцию](sync-plan.md),
а не менять канонические обязанности отдельной записью в БД.

## Историческое основание реестра

**из Dev, production не читался**. Реестр r912 от28 октября / operating model v41:43 роли. Это происхождение описаний, не проверка фактически запущенной production-команды. Данные получены из сохранённых nodes, а не из запомненных имён.

## Значение состояний

- **Работает** — нужны актуальные факты исполнения для нужной среды/версии; одного ID, договора или enabled недостаточно. Таких подтверждений автономной production-команды в доступных данных нет.
- **Пилот** — отдельные ограниченные факты; не вся должность в работе. Документ DOC-PLAB-RUNTIME-PILOT v4 описывает подготовку, но workerStarted=false, automaticProcessingEnabled=false, continuousAgentsRunning=false. Это не подтверждение запущенного пилота сейчас.
- **Только описан** — есть запись роли/пакета без подтверждённого исполнения. Даже agreed не означает запуск.
- **Неизвестно** — актуальный runtime или production-источник не прочитан. Не равно отключён.

В реестре два executorId указывают на replit-current-dev-session. Они отражают ручной способ реализации, а не доказательство двух непрерывно работающих AI-сотрудников. Три доступных Dev-контроля выключены; production-флаги неизвестны.

## Отделы и контекст из того же реестра

| ID | Код | Название | Тип узла |
|---|---|---|---|
| `company-strategy` | STR | Стратегия TalkHint: владелец, миссия, цели и границы | context |
| `dir-acquisition` | T02 | Привлечение клиентов B2C и B2B | department |
| `dir-control` | T10 | Контроль и совершенствование компании | department |
| `dir-engineering` | T07 | Разработка, инфраструктура и качество | department |
| `dir-finance` | T08 | Финансы и экономика | department |
| `dir-market` | T01 | Рынок и развитие предложения | department |
| `dir-product` | T06 | Продукт и дизайн | department |
| `dir-sales` | T03 | Продажи и начало использования | department |
| `dir-service` | T04 | Оказание услуги TalkHint | department |
| `dir-support` | T05 | Поддержка и удержание | department |
| `dir-team` | T09 | AI-команда и организация работы | department |
| `research-dept` | D-01 | Исследования аудитории и возможностей | department |

## Все роли прочитанного реестра

Столбец status — исходный статус описания, последний столбец — ограничение доказательств работы. Для всех строк актуальный production-runtime **неизвестен**.

| ID роли | Код | Название в Dev | Отдел / контекст | Руководитель ID | Статус описания | Подтверждение работы |
|---|---|---|---|---|---|---|
| `research-role` | P-01 | Аналитик критериев аудитории | `research-dept` | `head-market` | proposal | Только описан; исполнение не подтверждено |
| `discovery-role` | P-02 | Исследователь каналов | `research-dept` | `head-market` | proposal | Только описан; исполнение не подтверждено |
| `qualification-role` | P-03 | Аналитик свидетельств | `research-dept` | `head-market` | proposal | Только описан; исполнение не подтверждено |
| `review-role` | P-04 | Ответственный за приёмку исследования | `research-dept` | `head-market` | proposal | Только описан; исполнение не подтверждено |
| `benchmark-role-reference` | P-BENCH | AI-аналитик конкурентов — существующий паспорт | `research-dept` | `head-market` | proposal | Только описан; исполнение не подтверждено |
| `ai-ceo` | CEO | AI CEO — проектируемая роль | `company-strategy` | `owner` | proposal | Только описан; исполнение не подтверждено |
| `head-market` | HEAD.01 | Руководитель исследований и развития предложения | `dir-market` | `ai-ceo` | proposal | Только описан; исполнение не подтверждено |
| `head-acquisition` | HEAD.02 | Руководитель привлечения клиентов | `dir-acquisition` | `ai-ceo` | proposal | Только описан; исполнение не подтверждено |
| `head-sales` | HEAD.03 | Руководитель продаж и начала использования | `dir-sales` | `ai-ceo` | proposal | Только описан; исполнение не подтверждено |
| `head-service` | HEAD.04 | Руководитель оказания услуги | `dir-service` | `ai-ceo` | proposal | Только описан; исполнение не подтверждено |
| `head-support` | HEAD.05 | Руководитель поддержки и удержания | `dir-support` | `ai-ceo` | proposal | Только описан; исполнение не подтверждено |
| `head-product` | HEAD.06 | Руководитель продукта и дизайна | `dir-product` | `ai-ceo` | proposal | Только описан; исполнение не подтверждено |
| `head-engineering` | HEAD.07 | Главный инженер · разработка, инфраструктура и качество | `dir-engineering` | `ai-ceo` | proposal | Ручная сессия Replit указана; автономная работа не доказана |
| `head-finance` | HEAD.08 | Руководитель финансов и экономики | `dir-finance` | `ai-ceo` | proposal | Только описан; исполнение не подтверждено |
| `head-team` | HEAD.09 | Руководитель AI-команды и организации работы | `dir-team` | `ai-ceo` | proposal | Только описан; исполнение не подтверждено |
| `head-control` | HEAD.10 | Руководитель контроля и совершенствования | `dir-control` | `ai-ceo` | proposal | Только описан; исполнение не подтверждено |
| `lg-technical-role` | P.LG.TECH | Технический специалист по соответствию реальному приложению | `dir-engineering` | `head-engineering` | proposal | Ручная сессия Replit указана; автономная работа не доказана |
| `lg-qa-role` | P.LG.QA | QA исходного сценария и смены цели | `dir-engineering` | `head-engineering` | proposal | Только описан; исполнение не подтверждено |
| `crew-channel-specialist` | P.CHANNELS | Специалист по Twilio и каналам | `dir-engineering` | `head-engineering` | proposal | Только описан; исполнение не подтверждено |
| `crew-product-developer` | P.DEV | Разработчик согласованных изменений продукта | `dir-engineering` | `head-engineering` | proposal | Только описан; исполнение не подтверждено |
| `product-work-coordinator` | P.COORD | Координатор продуктовой работы | `dir-team` | `head-team` | proposal | Только описан; исполнение не подтверждено |
| `product-support-specialist` | P.SUPPORT | Специалист приёма информации и поддержки | `dir-support` | `head-support` | proposal | Только описан; исполнение не подтверждено |
| `product-manager-specialist` | P.PRODUCT | Менеджер продукта | `dir-product` | `head-product` | agreed | Только описан; исполнение не подтверждено |
| `legal-documents-specialist` | P.LEGAL | Специалист по правовым вопросам и документам | `dir-control` | `head-control` | proposal | Только описан; исполнение не подтверждено |
| `management-role-marketing-analyst` | P.ACQ | Аналитик каналов и привлечения | `dir-acquisition` | `head-acquisition` | proposal | Только описан; исполнение не подтверждено |
| `management-role-regional-sales` | P.SALES | Специалист региональных продаж B2C/B2B | `dir-sales` | `head-sales` | proposal | Только описан; исполнение не подтверждено |
| `management-role-service-specialist` | P.SERVICE | Специалист клиентского подключения и результата | `dir-service` | `head-service` | proposal | Только описан; исполнение не подтверждено |
| `management-role-ux-designer` | P.UX | Дизайнер пользовательских сценариев и интерфейсов | `dir-product` | `head-product` | proposal | Только описан; исполнение не подтверждено |
| `management-role-requirements-analyst` | P.REQ | Аналитик требований приложения | `dir-engineering` | `head-engineering` | proposal | Только описан; исполнение не подтверждено |
| `management-role-app-architect` | P.ARCH | Архитектор приложения | `dir-engineering` | `head-engineering` | proposal | Только описан; исполнение не подтверждено |
| `management-role-backend-specialist` | P.BACKEND | Разработчик backend | `dir-engineering` | `head-engineering` | proposal | Только описан; исполнение не подтверждено |
| `management-role-frontend-specialist` | P.FRONTEND | Разработчик веб-интерфейса | `dir-engineering` | `head-engineering` | proposal | Только описан; исполнение не подтверждено |
| `management-role-mobile-specialist` | P.MOBILE | Разработчик мобильного приложения | `dir-engineering` | `head-engineering` | proposal | Только описан; исполнение не подтверждено |
| `management-role-operations-specialist` | P.OPS | Специалист выпуска и эксплуатации | `dir-engineering` | `head-engineering` | proposal | Только описан; исполнение не подтверждено |
| `management-role-finance-analyst` | P.FIN | Аналитик учёта и экономики | `dir-finance` | `head-finance` | proposal | Только описан; исполнение не подтверждено |
| `acquisition-role-ca-director` | P.ACQ.CA | Региональный директор B2C — Калифорния | `dir-acquisition` | `head-acquisition` | proposal | Только описан; исполнение не подтверждено |
| `acquisition-role-copywriter` | P.COPY | Копирайтер рекламных материалов | `dir-acquisition` | `head-acquisition` | proposal | Только описан; исполнение не подтверждено |
| `acquisition-role-ad-designer` | P.AD.DESIGN | Дизайнер рекламных материалов | `dir-acquisition` | `head-acquisition` | proposal | Только описан; исполнение не подтверждено |
| `acquisition-role-placement` | P.MEDIA | Специалист размещения рекламы | `dir-acquisition` | `head-acquisition` | proposal | Только описан; исполнение не подтверждено |
| `proposal-4fe46862-f07e-562b-b6d7-4ab34716a545` | P.ORG | Методолог операционной модели | `dir-team` | `head-team` | agreed | Только описан; исполнение не подтверждено |
| `laboratory-engineer-role` | P.LAB | Инженер лабораторий и анализа качества | `dir-engineering` | `head-engineering` | proposal | Только описан; исполнение не подтверждено |
| `lab-video-analyst-role` | P.LAB.VIDEO | Аналитик видео экрана | `dir-engineering` | `laboratory-engineer-role` | proposal | Только описан; исполнение не подтверждено |
| `lab-audio-analyst-role` | P.LAB.AUDIO | Аналитик звука звонка | `dir-engineering` | `laboratory-engineer-role` | proposal | Только описан; исполнение не подтверждено |

## Имена, подготовленные в коде позднее

Это не дополнение прочитанного Dev-реестра и не список включённых сотрудников. [approvedOrgR1324.ts](https://github.com/Sergalmazfas/Talk-Hint-VM/blob/0174531fd350e32478a24c6cb8bfe3aa3fb6915f/server/productCrew/approvedOrgR1324.ts) содержит следующий словарь имён ИИ-ролей. Применение этих профилей в актуальной БД и исполнение **не проверены**.

| ID | Имя ИИ-роли из кода | Наблюдаемый статус |
|---|---|---|
| `chatterbox-project-head` | Рома Болтунов | Кодовый каталог; актуальная запись и работа неизвестны |
| `chatterbox-review-engineer` | Стёпа Болтунов | Кодовый каталог; актуальная запись и работа неизвестны |
| `chatterbox-qa` | Вера Болтунова | Кодовый каталог; актуальная запись и работа неизвестны |
| `chatterbox-intake` | Миша Болтунов | Кодовый каталог; актуальная запись и работа неизвестны |
| `chatterbox-memory-keeper` | Лиза Болтунова | Кодовый каталог; актуальная запись и работа неизвестны |
| `chatterbox-document-specialist` | Галина (Галя) Болтунова | Кодовый каталог; актуальная запись и работа неизвестны |
| `chatterbox-table-specialist` | Костя Болтунов | Кодовый каталог; актуальная запись и работа неизвестны |
| `chatterbox-planner` | Поля Болтунова | Кодовый каталог; актуальная запись и работа неизвестны |
| `chatterbox-postman` | Петя Болтунов | Кодовый каталог; актуальная запись и работа неизвестны |
| `secretary-intake` | Глеб | Кодовый каталог; актуальная запись и работа неизвестны |

Агата/Hinty — образы/голос чата, не отдельные работающие должности, выведенные из этих строк. Этот файл не назначает исполнителей и не вводит новых ролей.

## Происхождение

- Адресные SELECT последних operating nodes из talkhint_project_models, ветвь new-country, r912 / v41, разрешённая проектом привязка владельца. Только id/code/name/parentId/managerId/status/executorId; без сырых промптов и личных полей.
- Исходная выборка реестра и полные файлы кода имеют отдельно подписанные hash в [sources.json](sources.json); hash этой обезличенной таблицы там же в sanitizedCopies.
- DOC-PLAB-RUNTIME-PILOT v4: `1947e04298f6a0c5fbd45652cf2705fe26dbc3bc6dd7b449fda86b61b402c356`; последнее состояние документа не является текущим runtime.
- Дата чтения — 2026-11-29T19:43:59.945Z; production-БД не читалась.
