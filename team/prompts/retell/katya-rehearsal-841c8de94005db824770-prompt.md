# TalkHint Rehearsal DEV · 841c8de94005db824770 — prompt

Agent ID: `agent_92ebfd3b1abc4105b07e744f1e`; version `0`; is_published `false`.
Срез UTC: 2026-12-06T22:11:49.180Z.

`response_engine.type=custom-llm`. В GET agent нет general_prompt и llm_id.
GET retell llm к этому агенту неприменим: своего Retell LLM-объекта нет.
Это не агент без инструкций: наш сервер отдаёт готовый текст речи в Retell.

[Серверные блоки production и условия сборки](server-production-prompts.md).
Фактический полный prompt конкретной сессии зависит от плана/контекста/флагов;
он не хранится как статический prompt агента в Retell и здесь не реконструирован.

[Настройки этого агента](katya-rehearsal-841c8de94005db824770-settings.md).
