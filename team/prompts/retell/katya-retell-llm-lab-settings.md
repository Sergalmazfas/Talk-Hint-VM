# TalkHint Secretary Lab — Retell Dev — settings

Срез UTC: 2026-12-06T22:11:49.180Z. Источник: GET /get-agent/agent_fff07b1d77132d18895cec8e07 и GET /get-retell-llm/llm_19e83ab50d4aea2898c37377aced.

| Параметр | Полученное значение |
|---|---|
| Agent ID / version | `agent_fff07b1d77132d18895cec8e07` / `0` |
| is_published в Retell | false; это не статус Publish приложения |
| Response engine | retell-llm |
| Модель Retell | "gpt-6.1-sol" |
| Серверная модель | LLM выполняет Retell; model_config ниже |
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
| Завершение по тишине, мс | 300000 |
| Максимум агента, мс | 300000 |
| Retell pre/post tools | API не вернул поле; default не выводим / API не вернул поле; default не выводим |
| Retell LLM general_tools | [] |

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
  "agent_id": "agent_fff07b1d77132d18895cec8e07",
  "agent_name": "TalkHint Secretary Lab — Retell Dev",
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
  "end_call_after_silence_ms": 300000,
  "fallback_voice_ids": [],
  "interruption_sensitivity": 0.9,
  "is_published": false,
  "language": [
    "en-US",
    "ru-RU",
    "es-ES"
  ],
  "last_modification_timestamp": 1792856440610,
  "max_call_duration_ms": 300000,
  "opt_in_signed_url": false,
  "pii_config": {
    "categories": [],
    "mode": "post_call"
  },
  "post_call_analysis_model": "gpt-5.6-terra",
  "response_engine": {
    "llm_id": "llm_19e83ab50d4aea2898c37377aced",
    "type": "retell-llm",
    "version": 0
  },
  "responsiveness": 1,
  "user_dtmf_options": {},
  "version": 0,
  "voice_id": "retell-Merritt",
  "webhook_events": []
}
```

## Полный ответ GET retell llm, кроме масок

```json
{
  "general_prompt": "{{talkhint_instructions}}",
  "general_tools": [],
  "is_published": false,
  "kb_config": {
    "filter_score": 0.6,
    "top_k": 3
  },
  "last_modification_timestamp": 1792856440376,
  "llm_id": "llm_19e83ab50d4aea2898c37377aced",
  "model": "gpt-6.1-sol",
  "model_config": {
    "primary": {
      "model": "gpt-6.1-sol",
      "tier": "standard"
    },
    "type": "cascading"
  },
  "model_high_priority": false,
  "model_ultrafast": false,
  "start_speaker": "agent",
  "states": [],
  "version": 0
}
```

[Prompt](katya-retell-llm-lab-prompt.md).
