Прочитал перед работой: паспорт v30, последние записи журнала решений 07.12.2026.

# Шаг7 — интернет-поиск за HintFox; Gmail только план

## Итог

**DONE сервера в Dev**, не Publish/production и не приёмка iPhone.
Это последний утверждённый серверный шаг ночной очереди.
Похожее уже есть: шаги3–6 проверили общий фон/outbox/context ACK; шаг5 Google
Places не доказывал цену/наличие, шаг3b Python не имел доступа к интернету.
Они остаются как есть. Агата/текст не перенесены.

## Что изменилось

| Файл | Суть |
|---|---|
| `server/assistants/web.ts` | Прежний gpt-6-sol: подготовка публичного запроса без web tools → отдельный Responses web_search только по этому запросу; максимум4 calls, maxRetries0. |
| `catalog.ts`, `runtime.ts` | Внутренний web helper; свежие owner-фрагменты своей голосовой сессии после классификации, общий фон/lease/готовность. Не public MCP/tool для чужих аккаунтов. |
| `store.ts`, `voiceMonthly.ts` | Hosted search fees отдельно от model rounds в прежнем JSONB; actual call count, unknown обозначается консервативной оценкой, без autoretry. $60 только учёт/письма, не финансовая блокировка голоса. |
| `server/chat/hintfox/session.ts` | Краткий результат в активный голос через прежний context update, без новой модели/голоса/WS/DTO. Полные источники в чате. |
| `web*.test.ts`, `runtime.test.ts`, `assistants.test.ts` | Цитаты, приватные идентификаторы, отказ без completed search, unknown, routing, actual fee ledger/replay/cross-owner. |
| `scripts/assistants-step7-smoke.ts` | Одна реальная native-сессия с TTS-запросом, actual Responses web_search, общий$3; Dev-БД/root ROLLBACK. |

Не передавались в веб полный профиль, история чата, файлы/GPS/Secrets.
Подготовитель видит owner-контекст; поисковый round получает только public
query. Проверка цитаты владельца/идентификаторов до отправки. Поиск не получает
инструментов приложения, аккаунтов, памяти, звонков или покупок.
Ссылки берутся из provider `url_citation`, не выдумываются из model JSON.
Требуются completed web_search_call и реальные аннотации; без них не READY.
Небезопасные URL-схемы/IP literals/local hosts не становятся кликабельными;
приложение не скачивает произвольные найденные URL самостоятельно.
Дата поиска не объявляется датой обновления страницы/ценовой гарантией.

## Проверки

**493 PASS,66 SKIP; TypeScript PASS.** Полный набор: assistants, tables,
callPlans, chat/hintfox, provider, voiceMonthly, places/context,
memory/personalHistory, documents и prepare; ASSISTANT_DB_TESTS=1,
один worker.66 штатных skip не выдаются за пройденные тесты. Legacy
CHAT_DB_TESTS с DELETE-очисткой не включались; новые PG-проверки работают
под root ROLLBACK с запретом ALTER/DROP/DELETE/CREATE.

Новый реальный PG-тест: attempt→reported(2) сохраняет fee$0.02, повтор
attempt и другой owner отвергнуты; новых таблиц/DDL нет.

### Реальная голосовая приёмка — 1/1

OpenAI tts-1-hd/onyx → непрерывный PCM24k/20мс (тишина между пакетами) →
настоящий HintFox GPT-Live-1.1/marin → native delegation → web helper →
реальный Responses web_search → outbox/context ACK → голос начал ответ.
Проверка не была текстовой подстановкой/моком поискового ответа.

Просьба: `Earthlite Harmony DX massage table in the US. Find its price and
reviews, with sources please.`

| Что | Фактический результат |
|---|---|
| Модель/цена | Earthlite Harmony DX package, official **от$381.65**, regular$449.00; проверено повторным чтением публичной страницы. |
| Отзывы | Walmart **4.3/5,15 ratings**; старые видимые отзывы не объявлены свежими тестами. |
| Другие источники | BuyMassageTables$404.10 подтверждён страницей; его URL есть в raw tool sources, но нет отдельной inline citation у этой цены в сводке. Gear Ranking3.4/5 отдельно отмечен как рейтинг по спецификациям, не hands-on/средняя владельцев. |
| Голос/фон | «Okay, checking current US pricing and reviews now.» → context ACK → «Here’s what I found: Earthlite lists the Harmony DX package…». Ответ начался, полностью не выслушивался: тест остановлен владельцем-симулятором через4с после ACK. |
| Время | **19.958с от начала синтетической фразы до server ready**, один замер. Это НЕ конец речи→первый звук/экран и НЕ p50/p95. |
| Соединение/данные | Unexpected close нет; один голос; test records откатились, no forbidden SQL. |
| Ограничение native | ASR написала Earthlight вместо Earthlite; найденный товар проверен по источнику. После ready есть ложный user-фрагмент «Here’s» при подаче нулевого PCM, а не аудиовыхода. Это не доказательство акустического эха телефона; модель/транспорт в этой задаче не менялись. |

Публичные страницы перепроверены независимо от ответа модели:
[Earthlite](https://www.earthlite.com/harmony-dx-portable-massage-table-package.html),
[Walmart](https://www.walmart.com/ip/EARTHLITE-Harmony-DX-Portable-Massage-Table-Package-Eco-Friendly-Design-Deluxe-Adjustable-Headrest/10543346),
[BuyMassageTables](https://www.buymassagetables.com/collections/portable-massage-tables/products/earthlite-harmony-dx-portable-massage-table-package),
[Gear Ranking](https://www.gearranking.com/massage-tables/earthlite-harmony-dx/).
Проверка на2026-12-07T11:16Z; страницы/цены могут измениться.

### Расход серии — $0.124363 из$3

| Компонент | Оценка по usage/секундам и замороженному тарифу |
|---|---:|
| TTS94символа×$0.000030 | $0.002820 |
| Native24с×$0.05/мин | $0.020000 |
| Три model rounds по actual token usage | $0.071543 |
| Hosted web_search3 вызова (search/open_page/find_in_page)×$0.01 | $0.030000 |
| Итого | **$0.124363** |

**held0,unknown0.** Это тарифная оценка, не инвойс OpenAI;
скидки/условия аккаунта не подтверждались. Input usage поискового round:
25246,output520; не путать search content tokens с отдельными tool fees.
Production-учёт использует существующий voiceMonthly без нового денежного
гейта. Тестовый конверт$3 — только в opt-in Dev-скрипте, не политика голоса.
Источник тарифа: [OpenAI pricing](https://developers.openai.com/api/docs/pricing);
[Responses web search/citations](https://developers.openai.com/api/docs/guides/tools-web-search).

## Gmail

[План OAuth владельца](../team/architecture/gmail-owner-oauth-plan.md):
read-only сначала, owner/purpose binding, state/PKCE, encrypted refresh/revoke,
restricted scope/verification, отправка только отдельным разрешением/кнопкой.
Не наследовать workspace Gmail/Calendar grant. Сейчас OAuth/доступ/отправка
не реализованы и не включены. Новая таблица в будущем → STOP/вопрос до DDL.

## Ограничения и выдача

Нет реального iPhone, аппаратного эха/микрофона, проверки signed-in UI;
нового iOS-контракта/задачи не нужно. Реальные покупка/наличие/доставка
не проверялись; нет обещания мгновенного поиска.
Агата/текст не перенесены, Катя/Twilio/DeepHint/RealHint не менялись.
Production/Secrets/Publish/схема БД не тронуты;721 не закрыта.
Новых карточек/предложений нет, следующего серверного шага очереди нет.

ZIP содержит исходники/diff, итоговый tests/types, raw native/search trace,
source-checks и результаты secret scan. Не включает реальные письма,
owner-данные, аудио или несокращённые workflow/production логи.

### Выдача

- Код: [`d4d2908982b0e367d3114f15503cb9d7b70fab37`](https://github.com/Sergalmazfas/Talk-Hint-VM/commit/d4d2908982b0e367d3114f15503cb9d7b70fab37).
- [Diff только шага7](https://github.com/Sergalmazfas/Talk-Hint-VM/compare/ba879bd4dac12984e712f602b88c7b4cab7ba98d...d4d2908982b0e367d3114f15503cb9d7b70fab37).
- ZIP `assistants-step7-d4d29089.zip` — карточка скачивания в Library.
- Dev workflow перезапущен один раз после кода, порт5000/schemaOK,
  landing screenshot PASS. Авторизацию не обходили; signed-in UI не проверен.
