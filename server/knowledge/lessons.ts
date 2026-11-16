export type KnowledgeLesson = {
  id: string; section: "katya" | "hint" | "chat_intake" | "team" | "build";
  date: string; case: string | null; status: "proposed";
  happened: string; cause: string | null; corrected: string | null; commit: string | null;
  check: string; sources: string[]; note: string;
};
/** Engineering records, not automatic changes to live prompts or employee skills. No personal transcripts. */
export const recordedLessons: KnowledgeLesson[] = [
  { id: "chat-plan-validation-evidence", section: "chat_intake", date: "2026-11-16", case: "1818 Park — карточка в чате",
    status: "proposed", happened: "Опрос завершался, но пять предложений плана отклонены INVALID_CALL_PLAN до карточки.",
    cause: "Серверная проверка предложения; конкретные поля исторических отказов не сохранены.",
    corrected: "Dev: безопасные пути/коды ошибок, одна корректировка только завершённого предложения, понятный отказ при неудаче; номер/исполнитель/язык/запреты защищены.",
    commit: "44f5c64082909681a222d011e9f2e6de8863c533",
    check: "Офлайн невалидные предложения → безопасные причины → ограниченная корректировка формата или понятный отказ; без запуска.",
    sources: ["server/chat/plans.ts", "server/chat/provider.ts", "server/chat/service.ts"],
    note: "Совместимость JSON с прежним iOS не доказывает создание карточки. Ремонт в Dev; Publish — отдельно владельцем." },
  { id: "ivr-menu-message", section: "katya", date: "2026-11-16", case: "1818 Park",
    status: "proposed", happened: "Фраза leave a message в продолжении меню вызвала voicemail_skip.",
    cause: "Пункт IVR был принят за вход в автоответчик.", corrected: "Меню и явный mailbox различаются; сомнение означает слушать.",
    commit: "00d4e903d43d2eaffbce9f42780941bcb00cfbc1",
    check: "Офлайн 1818 Park: меню с leave a message не завершает звонок; явный mailbox без меню сохраняет правило skip.",
    sources: ["server/secretary/park1818Replay.test.ts", "replit.md"],
    note: "Офлайн-проверка не доказывает приём цифр реальным телефонным меню." },
  { id: "dtmf-evidence-states", section: "katya", date: "2026-11-16", case: "1818 Park",
    status: "proposed", happened: "Цифра 1 осталась dispatch_pending; был c_response_failed без текста причины.",
    cause: null, corrected: "Раздельные selected/sent/accepted; безопасная причина ошибки; один повтор только при доказанном not_sent.",
    commit: "00d4e903d43d2eaffbce9f42780941bcb00cfbc1",
    check: "Офлайн: 2→1; unknown не повторять; при повторе сохранить первую ошибку.",
    sources: ["server/secretary/park1818Replay.test.ts"], note: "Точный исторический текст исключения не сохранился; предполагаемый механизм не объявляется доказанной причиной." },
  { id: "strict-intake-origin", section: "team", date: "2026-11-11", case: "Постановка Секретарю из чата",
    status: "proposed", happened: "После добавления intakeOrigin строгая проверка отвергала план до создания звонка.",
    cause: "Производитель и потребитель плана расходились по разрешённым полям.",
    corrected: "При добавлении метаданных проверять все входы и строгого потребителя, не только генератор.",
    commit: null, check: "Задача→проверка→создание без реального набора для каждого входа.",
    sources: ["shared/callPlan.ts", "shared/taskIntake.ts"], note: "Дата — день сообщения владельца; точный commit исправления здесь не установлен." },
  { id: "manners-hold-silence", section: "katya", date: "2026-11-11", case: "Репетиция 23974ed3",
    status: "proposed", happened: "На стенде манеры v1 были паузы 10–20 с при ответе модели примерно за секунду.",
    cause: "Правило hold on→молчать проглатывало ответ собеседника.",
    corrected: "Архивировать неудачный вариант; проверять задержку модели отдельно от запрета озвучивания.",
    commit: null, check: "Сопоставить окончание речи, ответ модели и выход из ожидания в сохранённом trace.",
    sources: ["replit.md"], note: "По принятому владельцем разбору и журналу версий. Стенд и рабочая Катя этой записью не меняются." },
  { id: "speaker-self-interruption", section: "chat_intake", date: "2026-11-13", case: "Голосовой чат на громком динамике",
    status: "proposed", happened: "Собственная озвучка распознавалась как новая речь и отменяла ответ.",
    cause: "Запись во время playback принимала эхо за перебивание, несмотря на включённое эхоподавление.",
    corrected: "Устойчивый повышенный порог во время playback, отсев коротких записей, явный стоп по шару.",
    commit: "8a04ed4e11fdcb15c9a4cad4e970ca46ea6edd8a",
    check: "На iPhone: динамик и Bluetooth; эхо не отменяет ответ, настоящая речь/тап прерывают.",
    sources: ["docs/claude-mac-talkhint-production-voice.md"],
    note: "Энергетический порог не доказывает различение эха и человека на всех маршрутах." },
  { id: "intake-unknown", section: "chat_intake", date: "2026-11-16", case: "Chase / 1818 Park",
    status: "proposed", happened: "Карточка могла появиться с неизвестными существенными ответами. Срок аренды спросили, но не уточнили неоднозначный ответ.",
    cause: "Стандарт послезвонковой команды не передавался чату; структурная проверка не проверяла полноту опроса.",
    corrected: "Dev: общий каталог подключён до плана; отдельные вопросы, переспрос неоднозначности и мягкие предупреждения.",
    commit: "1b0ac391130ebf1ac3ec3684b2d1f1ec04c4b156",
    check: "Пять реальных текстовых диалогов; срок отдельно от въезда, язык один раз; отдельная проверка неоднозначного ответа.",
    sources: ["server/chat/provider.ts", "shared/teamReview.ts", "docs/chat-intake-dev-review.md"], note: "397 целевых тестов пройдены. До Publish не считать исправленным в production; iOS проверяется Клавдием отдельно." },
  { id: "native-fast-path", section: "build", date: "2026-11-13", case: "Передача Клавдию на Mac",
    status: "proposed", happened: "Повторные полные gate и отдельные Dev-сборки растягивали небольшие исправления.",
    cause: "Проверки не были соразмерны изменённому поведению.",
    corrected: "Одна постоянная ветка, целевые тесты, одна обычная сборка, установка с сохранением данных.",
    commit: null, check: "Задание содержит базу/цель, связанные тесты и 2–3 проверки на телефоне.",
    sources: ["replit.md"], note: "Правило владельца не разрешает пропускать упавшие проверки." },
  { id: "hint-intake-standard", section: "hint", date: "2026-11-16", case: "Общий опрос для Hint",
    status: "proposed", happened: "Паша проверял стандарт после звонка; чат до звонка его не получал.",
    cause: "Разные источники требований на входе и в разборе.",
    corrected: "Dev: чат читает тот же стандарт, что послезвонковая команда.",
    commit: "1b0ac391130ebf1ac3ec3684b2d1f1ec04c4b156",
    check: "Hint получает ожидаемые вопросы и готовые ответы владельца, а не сценарий представления Кати.",
    sources: ["server/callLab/teamReview.ts", "shared/teamReview.ts"], note: "Проверены Chase, USCIS и врач. До Publish каталог в Dev; поведение подсказок в звонке не меняется." },
];

/** Runs only inside the existing owner-scoped review pipeline. No new models, mail or code changes. */
export function lessonFromReview(section: "katya" | "hint", source: any, report: any): KnowledgeLesson | null {
  if (!report?.secretaryReview && !report?.team_review) return null;
  const ref = source?.call_sid ?? source?.call_id ?? source?.id ?? null;
  const lines = Array.isArray(report.email_header) ? report.email_header.filter((s: unknown) => typeof s === "string") : [];
  return { id: `review:${section}:${ref ?? "unknown"}`, section, status: "proposed", date: new Date().toISOString().slice(0, 10),
    case: ref, happened: lines.join("\n").slice(0, 1600) || "Разбор сохранён; выводы находятся в отчёте ролей.",
    cause: null, corrected: null, commit: null,
    check: "HEAD.07: сверить факты и QA, установить причину, затем записать исправление/commit и проверку до изменения кода.",
    sources: ["saved_owner_call_review"],
    note: "Автоматическая запись фактов из разбора, не подтверждённый урок. QA может не подтвердить выводы; причина и исправление не выдумываются. Новых моделей/писем/агентов нет." };
}
