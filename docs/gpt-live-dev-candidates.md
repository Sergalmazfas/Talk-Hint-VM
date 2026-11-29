# GPT-Live-1.1: передача Dev-кандидатов

## Открыть стенды

- [Секретарь — GPT](https://e62acc35-f5e5-43be-91ea-c3ad7b36be85-00-31y88qqi0ybz8.riker.replit.dev/admin/secretary-lab?stand=gpt): выбрать модель одной сессии. Открытие страницы не запускает разговор.
- [Translator Spike](https://e62acc35-f5e5-43be-91ea-c3ad7b36be85-00-31y88qqi0ybz8.riker.replit.dev/translator-spike): выбрать `GPT-Live-1.1`. Открытие страницы не запускает перевод.

Оба адреса требуют действующей административной авторизации. Это Dev, не опубликованное приложение.

## Что изменено

| Выбор | API и аудио | Ограничения |
|---|---|---|
| Секретарь: прежний `gpt-live-1` | Live API, прежний simulated Twilio media peer | Прежние Marin, backend и маршрут сохранены |
| Секретарь: `gpt-live-1.1` | Live WebSocket, существующий изолированный Live + compact C стенд | Marin, без backend/tools и телефонного набора |
| Секретарь: явный `gpt-realtime-2.1` | Realtime `/v1/realtime/calls`, browser WebRTC | Сохранён отдельный Realtime-клиент; readiness проверяет именно эту модель |
| Переводчик: прежний `gpt-realtime` | Прежний Realtime-адаптер | Defaults и остальные адаптеры сохранены |
| Переводчик: `gpt-live-1.1` | Отдельный Live-адаптер, PCM16 24 kHz | Только перевод, без инструментов; RU/EN/ES; Marin/Cedar |

Выбор Live-1.1 в GPT-разделе направляется в существующий Dev API Live + C,
`/api/admin/secretary-lab/live-engine`, с явным `model`.
Старый `/api/admin/secretary-lab` не переключается на другой движок молча.
При возврате к прежнему выбору сохраняется старый маршрут. Поэтому прежний GPT
с backend и новый компактный кандидат — **не сравнение одной только модели при
одинаковом промпте и backend**. Для сравнения двух Live-моделей с одинаковой
компактной конфигурацией их можно вручную выбирать на существующем Live + C стенде.
Это не разрешение запуска платного сравнения.

## Безопасность и расход

- Никаких платных сессий, проб, звонков или прослушиваний при реализации и проверках не запускалось.
- Новый клиент не открывает соединение при импорте, чтении readiness или показе страницы.
- Только Dev; проверка модели и формата — по `session.started`. Наличие ключа означает «настроен», а не доказанный доступ.
- Ошибка доступа, другой model/voice/format, запрос делегирования в переводчике или ошибка транспорта останавливают кандидат. Fallback и автоматического повторного соединения нет.
- У Live + C и нового переводчика **общая существующая серия $20**, резерв $0.50 на попытку; лимит не увеличен. Максимум сессии — 5 минут.
- Тариф фиксируется в отчёте: $0.05 за минуту активного Live WebSocket, расчёт по финальному `session.closed.usage.seconds`, не по длительности услышанной речи.
- Неизвестная финализация — неизвестный расход, не $0. Неопределённая/незавершённая запись бюджета блокирует новые запуски этой серии.
- Настройки не перезапускают платную Live-сессию автоматически. Сначала Stop; затем явный Start и согласие.
- `store:false`; приложение не записывает аудио. Текстовые отчёты остаются в прежних границах стендов.
- Production, телефонная Катя, Hint, Агата, Copilot, iOS и настройки публикации не изменялись.

## Что есть в отчётах

Запрошенная и подтверждённая модель отдельно; до ACK фактическая модель неизвестна.
Протокол Live/Realtime, транспорт browser media/WebSocket/WebRTC, голос,
настройки, замороженная ставка, usage и неизвестная стоимость.

Live не выдаёт Realtime VAD, идентификаторы реплик и события окончания
аудиоответа. Поэтому:

- метрики «конец речи → первый звук» для Live не выдумываются;
- фрагменты транскрипта и их `start_ms/end_ms` сохраняются отдельно;
- группы субтитров после локальной паузы не объявляются репликами провайдера;
- корреляция потерянных переводов по item ID недоступна, значение — `null`;
- получение аудиодельты сервером не доказывает слышимое воспроизведение;
- full-duplex и реакция на перебивание требуют отдельного прослушивания владельцем.

## Бесплатная проверка

```sh
npx vitest run \
  server/secretaryLab/devLiveClient.test.ts \
  server/secretaryLab/liveCandidate.test.ts \
  server/secretaryLab/liveEngine.test.ts \
  server/secretaryLab/liveBudget.test.ts \
  server/secretaryLab/service.test.ts \
  server/secretaryLab/openAIRealtime.test.ts \
  server/secretaryLab/routes.test.ts \
  server/translation/liveSpikeSelection.test.ts \
  server/translation/liveSpikeUiLifecycle.test.ts \
  server/__tests__/translateAdapter.test.ts \
  server/__tests__/translatorSpike.test.ts \
  server/__tests__/translatorForensics.test.ts \
  client/src/lib/secretary-lab-modes.test.ts \
  client/src/lib/secretary-lab-rtc.test.ts --maxWorkers=1
npm run check
npx vite build --outDir ../generated-artifacts/live-candidate-client
```

Бесплатная проверка включает сетевые моки и выполнение настоящего встроенного
скрипта страницы в изолированном JS-окружении с заглушками DOM и API: смену модели во время
ожидания микрофона/AudioContext/билета/WebSocket, отказ от подтверждения,
Stop до подключения, неожиданный разрыв, потерю terminal ACK и поздние сообщения.
Снимок настроек фиксируется **до первого await**, подтверждение привязано к нему;
закрытый сокет не удерживает кнопки навсегда. Реальных API-запросов здесь нет.

TypeScript и Vite-сборка клиента проверены (есть предупреждение о размере
существующего bundle). Это не визуальная проверка на физическом iPhone.

Проверены сетевые моки, запрет production, exact-model ACK, выбор и defaults,
остановка, неизвестный расход, бюджет, экспорт без выдуманных VAD/ID,
отдельный Realtime/WebRTC и синтаксис страницы Translator. Снимок рабочего
приложения показал экран входа: **отрисовка закрытой административной страницы
в авторизованном браузере не проверена**, защита не обходилась.
Задержка в секундах и качество новой модели не измерялись.

## Официальный контракт

- [Модель GPT-Live-1.1](https://developers.openai.com/api/docs/models/gpt-live-1.1)
- [Live через WebSocket](https://developers.openai.com/api/docs/guides/voice-websockets?api=live)
- [События и финальный usage](https://developers.openai.com/api/reference/resources/live)
- [Подсказки, в том числе translation-only](https://developers.openai.com/api/docs/guides/live-prompting)
- [Стоимость](https://developers.openai.com/api/docs/pricing#live-session-duration)
