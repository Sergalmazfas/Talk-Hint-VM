# HintFox: production без NODE_ENV

## Минимальная правка

Только HintFox определяет production так:

```diff
- if (env.NODE_ENV === "production") return "production";
+ if (env.NODE_ENV === "production" || env.REPLIT_DEPLOYMENT === "1") return "production";
```

`release.ts` уже использует `hintFoxEnvironment()`, поэтому получает ту же
исправленную семантику; добавлен поясняющий комментарий, отдельного определения
среды или обхода release gate нет.

Причина: esbuild подставляет прямое `process.env.NODE_ENV`, но не свойство
переданного `env`. В боевом процессе оно может отсутствовать, несмотря на
production-сборку. Признак Replit deployment теперь распознаётся в рантайме.

Не менялись `.replit`, команда запуска, другие читатели `NODE_ENV`, модель,
транспорт, owner allowlist, лимит, БД, Secrets или iOS.
Оба production-флага по-прежнему необходимы. Dev CLI остаётся Dev-only.

## Проверки, без платных вызовов

- `REPLIT_DEPLOYMENT="1"`, `NODE_ENV=undefined`, оба флага `true`:
  production/v2/revision9/ownerPilot=true, capability доступна владельцу
  при пригодном бюджете; release использует bundled evidence без Dev-файлов.
- То же при `NODE_ENV="development"` или `"production"`:
  признак деплоя имеет production-семантику.
- Нет одного или обоих флагов: `HINTFOX_DISABLED`, не `DEV_ONLY`;
  capability недоступна, ownerPilot=false.
- Настоящий Dev сохраняет v1/revision8/ownerPilot=false.
  Неопознанный недеплойный runtime не превращается в Dev.
- Существующие проверки владельца, билетов, сессий и отключения сохранены.
  Тесты отсутствующих флагов теперь явно убирают их из фикстуры, не наследуют
  сохранённые настройки workspace.
- 130 тестов HintFox и production-защиты Meeting прошли; 10 штатных skip.
  Это целевые тесты, не утверждение о полном проектном прогоне.
- TypeScript: без ошибок.
- Отдельно собран минимальный production-бандл настоящим esbuild define;
  он выполнен без runtime NODE_ENV: production/v2/pilot и bundled release
  прошли, после удаления флагов получен HINTFOX_DISABLED. Бандл в файлы
  приложения не записывался.
- Отдельный offline runtime с `NODE_ENV` удалённым,
  `REPLIT_DEPLOYMENT=1`, `MEETING_HINT_ENABLED=true`:
  Meeting Hint=false, обычный платный Start=false.

Живую production-сессию не открывали. Платных запросов, Publish и изменений
production-настроек не было. Исправление на телефоне нужно проверять после
Publish владельцем по `GET /api/chat-v1/capabilities`, не включая микрофон.

## Что ещё входит в снимок относительно ce86e9e

Publish берёт весь снимок, не только эту строку:

1. **Этап В «Встречи»** из `960c3e4`: серверный Hint endpoint, карточка снизу,
   EN/RU варианты, receipts и тесты, тариф Terra, отчёт и снимок.
   Три CLI-скрипта синтетической проверки/сверки не запускаются автоматически.
2. **`.replit`: только прежняя добавка** `MEETING_HINT_ENABLED="true"`
   внутри `[userenv.development]`. `[deployment].run` относительно ce86e9e
   не менялся. В этой правке `.replit` вообще не редактировался.
3. **Mac009/010**: production-контракт HintFox, одна кнопка выбранной голосовой
   персоны, соответствующие XCTest/result-файлы и Xcode Cloud trigger.
   Серверный Publish не собирает и не распространяет новую TestFlight-сборку.
   Эти изменения получены от Mac, не написаны Replit в рамках данного fix.
4. Обновления документации, team-зеркала, памяти и метаданных снимка.

Относительно ce86e9e нет изменений `shared/schema.ts`, пакетов/lock-файла,
сборочного скрипта или production-команды запуска. Новых миграций этим
исправлением нет.

### «Встреча» остаётся закрыта в production

- Флаг Hint требует одновременно `NODE_ENV=development`,
  `REPLIT_DEPLOYMENT!="1"` и явное `MEETING_HINT_ENABLED=true`.
- И статическая страница `/admin/meeting`, и весь `/api/admin/meeting`
  отвечают404 при `REPLIT_DEPLOYMENT="1"` до авторизации/вызова провайдера.
- `PAID_LAUNCH_APPROVED=false`.
- При production-сборке esbuild прямая проверка `process.env.NODE_ENV` здесь
  также становится `"production"` и не открывает Dev.
- Ни одного места Meeting в рамках исправления HintFox не меняли.

Полный накопленный diff:
[ce86e9e → рабочая ветка](https://github.com/Sergalmazfas/Talk-Hint-VM/compare/ce86e9e316d5dd3f776ea47ba98d444e0ec70dcf...xcode-chat-actions-2026-11-09).
