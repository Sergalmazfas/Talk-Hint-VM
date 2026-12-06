# Катя C-reserve — settings

**C-reserve — версия серверной обработки, НЕ отдельный Retell-агент.**
Ниже тот же GET agent C production; отдельный агент не создавался.
Выбор streaming-v1/C-reserve на сервере этим чтением не менялся и
фактическое значение переключателя из БД не считывалось.


Срез UTC: 2026-12-06T22:11:49.180Z. Источник: GET /get-agent/agent_610e002220ebc2393cc95791be.

| Параметр | Полученное значение |
|---|---|
| Agent ID / version | `agent_610e002220ebc2393cc95791be` / `0` |
| is_published в Retell | false; это не статус Publish приложения |
| Response engine | custom-llm |
| Модель Retell | Не хранится: custom-llm |
| Серверная модель | gpt-6-sol, наш OpenAI; по коду production e477ea6c74585be71f63bc43b2a236bcd300918d |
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
  "agent_id": "agent_610e002220ebc2393cc95791be",
  "agent_name": "TalkHint Secretary — Telephone + Engine · 101e221446 · C",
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
  "last_modification_timestamp": 1793776548351,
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
  "stt_mode": "fast",
  "user_dtmf_options": {},
  "version": 0,
  "voice_id": "retell-Merritt",
  "webhook_events": []
}
```

[Prompt](katya-c-reserve-production-prompt.md).

## Серверная начальная проба тишины, отдельно от настроек Retell

На первом подтверждённом call_details телефонного звонка сервер ставит таймер3000мс.
Если распознанной речи ещё нет, PhoneOpeningGate.probe() один раз возвращает
`Hi, hello?`; сервер отправляет эту строку в Retell для озвучки. Это не
фиксированный reminder_message Retell и не проба после каждой паузы.
См. [точный разбор](report.md#silence-probe).
