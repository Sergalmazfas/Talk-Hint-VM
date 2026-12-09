# Quo — запись INFO-LG-QUO из Dev БД

Источник: `talkhint_project_models` (owner_key=47704265, hypothesis=new-country, element `INFO-LG-QUO`).

```json
{
  "id": "INFO-LG-QUO",
  "kind": "research",
  "scope": "talkhint",
  "title": "Quo: общая история, same-number SMS и AI→человек — проверить ограничения",
  "details": {
    "client": "Общая история контакта и фото/сообщения мастеру с понятного номера",
    "source": "https://support.quo.com/core-concepts/inboxes/overview\nhttps://support.quo.com/core-concepts/ai-automations/sona/actions\nhttps://www.quo.com/product/messaging/group-texting\nhttps://support.quo.com/core-concepts/administration/call-flows/phone-menu",
    "unknown": "Автономная передача фото Sona, чужое IVR, поддержка нашего сценария; Quo не добавляется в общий каталог автоматически",
    "evidence": "Sona: «Uses the same business number that received the call», «can only text the caller’s number». После transfer Sona leaves/cannot return. Inbox объединяет calls/messages/voicemail.",
    "nextStep": "RM.W.QUO: SMS против MMS/фото; текущий caller против третьего номера; своё меню против прохождения чужого; transfer против нового звонка",
    "recipient": "Менеджер продукта; специалист по каналам для оценки ограничений",
    "provenance": "Внешнее исследование; официальная справка Quo, вручную Replit",
    "sourceDate": "Даты публикации страниц не указаны",
    "accountable": "Аналитик конкурентного бенчмаркинга, MKT.2",
    "proofStatus": "Официальные тексты; приложение, доставка MMS и передача разговора не тестировались",
    "recheckedAt": "2026-10-25",
    "executorType": "Документальная проверка вручную Replit; не запуск crew",
    "benchmarkType": "гипотеза — предварительная конкурентная находка"
  },
  "section": "Рынок и конкуренты",
  "version": 1,
  "updatedAt": "2026-10-25T18:01:05.375Z",
  "description": "Предварительные ориентиры: история вокруг номера; Sona SMS с того же входящего номера текущему caller; transfer с выходом AI. Это не подтверждает автономную отправку фото на продиктованный мобильный или прохождение чужого IVR.",
  "needsReview": true,
  "contentStatus": "hypothesis",
  "implementationStatus": "in_progress"
}
```
