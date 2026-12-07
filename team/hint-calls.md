# Журнал звонков Hint

Одна строка на реальный Hint-звонок. Дата — America/Chicago; Dev и production
разделены. Исторические звонки без проверенного источника сюда не дописывались.
Новая автоматизация начинает с отчётов формы5 после выпуска владельцем.

**Числа — сохранённые наблюдения, не доказательство полноты журнала.**
«Использовано» — совпадение с последующей речью владельца. Прочтение не измеряется.
Показ — отдельная телеметрия телефона, ACK не заменяет показ. p50 — полный путь
по одним монотонным часам iPhone; отсутствие замера не заменяется post-STT временем.
Отрицательная задержка означает: карточка появилась до конца реплики.
Стоимость — только учтённые Hint-запросы; оценки помечены, полный счёт звонка неизвестен.
Цель без проверенной командой цитаты — «неясно», не автоматическое «нет».

В таблицу и машинные строки попадают только обезличенные числовые факты,
дата, подсказчик, среда и SHA. Без телефона, имени, цели текстом, реплик и записей.
Машинные комментарии нужны для идемпотентного обновления и недельных квантилей.
Не редактировать управляемый блок вручную: при повреждении экспорт останавливается,
а частный отчёт и письмо продолжают работать.

Недельный итог обновляется после понедельника00:00 Chicago и при поздних
исправлениях исходных отчётов. Нет строк — нет данных, не «звонков не было».
При недоступности GitHub существующий отчёт остаётся очередью повторной сверки;
успешное письмо не означает успешную запись в GitHub.

<!-- HINT_CALLS:BEGIN -->
| Дата Chicago | Среда | Подсказчик | Всего / использовано / % | p50 до экрана | Цель | Стоимость Hint | Версия |
|---|---|---|---|---|---|---|---|
| 2026-12-07 | production | DeepHint → прежний DeepHint | 29 / неизвестно / неясно | не измерено | неясно | неизвестно | d017aa8582c290c3b51358730e1f052d31eb0068 |
<!-- hint-call:eyJpZCI6IjU0ZTA5MTNiZDlmMDc4Y2YxM2Y5NzJhMCIsImRhdGUiOiIyMDI2LTEyLTA3IiwiZW52aXJvbm1lbnQiOiJwcm9kdWN0aW9uIiwicHJvdmlkZXIiOiJEZWVwSGludCIsImZhbGxiYWNrIjp0cnVlLCJ0b3RhbCI6MjksInVzZWQiOm51bGwsInBlcmNlbnQiOm51bGwsInA1MCI6bnVsbCwicDk1IjpudWxsLCJsYXRlbmN5U2FtcGxlcyI6W10sImdvYWwiOiLQvdC10Y/RgdC90L4iLCJjb3N0VXNkIjpudWxsLCJjb3N0RXN0aW1hdGVkIjpmYWxzZSwiY29kZVZlcnNpb24iOiJkMDE3YWE4NTgyYzI5MGMzYjUxMzU4NzMwZTFmMDUyZDMxZWIwMDY4In0= -->
| 2026-12-07 | production | RealHint | 7 / 3 / 42.9% | не измерено | неясно | неизвестно | d017aa8582c290c3b51358730e1f052d31eb0068 |
<!-- hint-call:eyJpZCI6ImUxNTlmYzc4ZWViNGZiYTAyOWY1NDRkYSIsImRhdGUiOiIyMDI2LTEyLTA3IiwiZW52aXJvbm1lbnQiOiJwcm9kdWN0aW9uIiwicHJvdmlkZXIiOiJSZWFsSGludCIsImZhbGxiYWNrIjpmYWxzZSwidG90YWwiOjcsInVzZWQiOjMsInBlcmNlbnQiOjQyLjksInA1MCI6bnVsbCwicDk1IjpudWxsLCJsYXRlbmN5U2FtcGxlcyI6W10sImdvYWwiOiLQvdC10Y/RgdC90L4iLCJjb3N0VXNkIjpudWxsLCJjb3N0RXN0aW1hdGVkIjpmYWxzZSwiY29kZVZlcnNpb24iOiJkMDE3YWE4NTgyYzI5MGMzYjUxMzU4NzMwZTFmMDUyZDMxZWIwMDY4In0= -->

### Неделя 2026-11-30 — 2026-12-07 (America/Chicago, правая граница не включена)

| Среда | Подсказчик | Звонков в журнале | Использовано / всего | p50 / p95 до экрана | Цель да / нет / неясно | Учтено Hint |
|---|---|---:|---|---|---|---|

Нет сопоставимых строк DeepHint/RealHint без fallback за эту неделю. Это не доказательство отсутствия звонков.

Квантили рассчитаны из сохранённых телефонных замеров, не усреднением p50 звонков. Стоимость — только учтённый Hint.
<!-- HINT_CALLS:END -->

Правила: [решение владельца](decisions-log.md#d-2026-12-06-hint-short-reports) ·
[эксперименты](hint-experiments.md) · [технические ограничения](../docs/hint-short-reports.md).
