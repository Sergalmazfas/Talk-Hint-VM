# TalkHint Secretary Lab — Retell + Engine Dev · speed C · waiting-dev — settings

Срез UTC: 2026-12-06T22:11:49.180Z. Источник: GET /get-agent/agent_f747b5e6f367555d17e540afce.

| Параметр | Полученное значение |
|---|---|
| Agent ID / version | `agent_f747b5e6f367555d17e540afce` / `0` |
| is_published в Retell | false; это не статус Publish приложения |
| Response engine | custom-llm |
| Модель Retell | Не хранится: custom-llm |
| Серверная модель | Из Retell API не определяется; серверный профиль этой Dev-сессии не читался |
| Голос | "retell-Merritt" |
| Язык | ["en-US","ru-RU","es-ES"] |
| Перебивание | 0.85 |
| Responsiveness | 1 |
| Dynamic responsiveness | true |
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
  "agent_id": "agent_f747b5e6f367555d17e540afce",
  "agent_name": "TalkHint Secretary Lab — Retell + Engine Dev · speed C · waiting-dev",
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
  "enable_dynamic_responsiveness": true,
  "end_call_after_silence_ms": 600000,
  "fallback_voice_ids": [],
  "interruption_sensitivity": 0.85,
  "is_published": false,
  "language": [
    "en-US",
    "ru-RU",
    "es-ES"
  ],
  "last_modification_timestamp": 1793847364134,
  "max_call_duration_ms": 600000,
  "opt_in_signed_url": false,
  "pii_config": {
    "categories": [],
    "mode": "post_call"
  },
  "post_call_analysis_model": "gpt-5.6-terra",
  "response_engine": {
    "llm_websocket_url": "wss://e62acc35-f5e5-43be-91ea-c3ad7b36be85-00-3l7jbsd7n4zci.janeway.replit.dev/retell-engine-stream/{{talkhint_engine_ticket}}",
    "type": "custom-llm"
  },
  "responsiveness": 1,
  "stt_mode": "fast",
  "user_dtmf_options": {},
  "version": 0,
  "voice_id": "retell-Merritt",
  "webhook_events": []
}
```

[Prompt](katya-waiting-dev-prompt.md).
