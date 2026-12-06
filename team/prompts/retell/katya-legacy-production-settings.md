# TalkHint Secretary — Telephone + Engine · 101e221446 — settings

Срез UTC: 2026-12-06T22:11:49.180Z. Источник: GET /get-agent/agent_55b47dfa07ae2498066981bf00.

| Параметр | Полученное значение |
|---|---|
| Agent ID / version | `agent_55b47dfa07ae2498066981bf00` / `0` |
| is_published в Retell | false; это не статус Publish приложения |
| Response engine | custom-llm |
| Модель Retell | Не хранится: custom-llm |
| Серверная модель | gpt-6.1-sol, наш OpenAI; по коду production e477ea6c74585be71f63bc43b2a236bcd300918d |
| Голос | "retell-Merritt" |
| Язык | ["en-US","ru-RU","es-ES"] |
| Перебивание | 0.9 |
| Responsiveness | 1 |
| Dynamic responsiveness | API не вернул поле; default не выводим |
| Backchannel | false |
| Backchannel слова / частота | API не вернул поле; default не выводим / API не вернул поле; default не выводим |
| Reminder timer | API не вернул поле; default не выводим |
| Reminder count | API не вернул поле; default не выводим |
| Reminder text | API не вернул поле; default не выводим |
| Voicemail | API не вернул поле; default не выводим |
| Voicemail detection | API не вернул enable_voicemail_detection; не выводим default |
| Voicemail message | API не вернул поле; default не выводим |
| Завершение по тишине, мс | 600000 |
| Максимум агента, мс | 600000 |
| Retell pre/post tools | API не вернул поле; default не выводим / API не вернул поле; default не выводим |
| Retell LLM general_tools | Неприменимо к custom-llm |

Отсутствие поля не объявляется нулём/выключенным состоянием.
У custom-llm серверные tools не перечисляются в настройках Retell. Для
телефонного production: prepare_call_end, press_digits, request_menu_help,
confirm_menu_reached — см. [точный код](server-production-prompts.md).
Для Агаты доступность tools зависит от серверного контекста/прав.

Это базовые настройки агента. Per-call override может менять длительность: у
Агаты сервер передаёт max_call_duration_ms=session.seconds*1000.
Выбор voicemail для телефонного custom-llm берётся из задания/серверного
обработчика; значение конкретного задания здесь не снималось.

## Полный ответ GET agent, кроме масок персональных данных/секретов

```json
{
  "agent_id": "agent_55b47dfa07ae2498066981bf00",
  "agent_name": "TalkHint Secretary — Telephone + Engine · 101e221446",
  "allow_user_dtmf": true,
  "assigned_tags": [],
  "channel": "voice",
  "contact_memory_config": {
    "enable_read": false,
    "enable_update": false
  },
  "data_storage_setting": "basic_attributes_only",
  "enable_backchannel": false,
  "enable_colloquial_model": false,
  "end_call_after_silence_ms": 600000,
  "fallback_voice_ids": [],
  "interruption_sensitivity": 0.9,
  "is_published": false,
  "language": [
    "en-US",
    "ru-RU",
    "es-ES"
  ],
  "last_modification_timestamp": 1793286402461,
  "max_call_duration_ms": 600000,
  "opt_in_signed_url": false,
  "pii_config": {
    "categories": [],
    "mode": "post_call"
  },
  "post_call_analysis_model": "gpt-5.6-terra",
  "response_engine": {
    "llm_websocket_url": "wss://talk-hint-vm.replit.app/retell-phone-engine/{{talkhint_phone_ticket}}",
    "type": "custom-llm"
  },
  "responsiveness": 1,
  "user_dtmf_options": {},
  "version": 0,
  "voice_id": "retell-Merritt",
  "webhook_events": []
}
```

[Prompt](katya-legacy-production-prompt.md).

## Серверная начальная проба тишины, отдельно от настроек Retell

На первом подтверждённом call_details телефонного звонка сервер ставит таймер3000мс.
Если распознанной речи ещё нет, PhoneOpeningGate.probe() один раз возвращает
`Hi, hello?`; сервер отправляет эту строку в Retell для озвучки. Это не
фиксированный reminder_message Retell и не проба после каждой паузы.
См. [точный разбор](report.md#silence-probe).
