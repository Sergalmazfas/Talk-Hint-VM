import type { KnowledgeLesson } from "./lessons";
const escape = (s: unknown) => String(s ?? "не установлено").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
export function knowledgePage(lessons: KnowledgeLesson[]) {
  const sections = { katya: "Катя · звонки / IVR / манеры", hint: "Hint", chat_intake: "Опрос чата / голос", team: "Команда", build: "Сборка" };
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TalkHint · Знания</title><style>body{font:17px/1.55 system-ui;max-width:980px;margin:24px auto;padding:0 20px;color:#152d29;background:#f6f9f7}article{background:white;border:1px solid #d5e2dd;border-radius:16px;padding:20px;margin:16px 0}h1,h2{line-height:1.2}dt{font-weight:600}dd{margin:0 0 10px;white-space:pre-wrap;overflow-wrap:anywhere}small{color:#425b55}a{color:#007b6a}</style>
<h1>Знания TalkHint</h1><p>Факты и предлагаемые уроки. Запись не меняет промпты, модели или полномочия.
После разбора звонка владельца — запись здесь; перед исправлением HEAD.07 уточняет причину, commit и проверку.
Принятие уроков — отдельно владельцем.</p><a href="/api/admin/knowledge">Скачать/посмотреть JSON</a>
${Object.entries(sections).map(([key, title]) => `<h2>${title}</h2>${lessons.filter(l => l.section === key).map(l =>
    `<article><h3>${escape(l.case ?? l.id)}</h3><small>${escape(l.date)} · ${escape(l.status)}</small><dl>${
      [["Что случилось", l.happened], ["Причина", l.cause], ["Что исправили", l.corrected], ["Commit", l.commit],
        ["Как проверить", l.check], ["Источники", l.sources.join("\n")], ["Ограничения", l.note]]
        .map(([k, v]) => `<dt>${k}</dt><dd>${escape(v)}</dd>`).join("")}</dl></article>`).join("") || "<p>Записей пока нет.</p>"}`).join("")}
<p>Показаны последние 200 автоматических записей плюс инженерные уроки. Полная история остаётся в отчётах звонков.</p></html>`;
}
