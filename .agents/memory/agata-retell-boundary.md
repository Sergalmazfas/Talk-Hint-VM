---
name: Agata Retell transport and admission pitfalls
description: Owner's staged Retell voice-chat decision and provider behaviors verified during Dev admission
---

Для A/B-стенда владелец выбрал «Без записи, приблизительный замер».
Измерять входной/выходной аудиосигнал; не выдавать событие talking или
появление пакетов за фактическое первое слышимое слово в динамике.

**Why:** SDK не даёт доказательства физического воспроизведения; владелец
выбрал приблизительную оценку без разрешения записи.

**How to apply:** Явно отмечать метод и ограничения; локальный тестовый тон
не считать ответом Агаты. Выбор метода не разрешает платные пробы.

Agata replaces the Orb voice transport, not the chat brain. Keep a separate Retell
Merritt agent per environment, same chat history/tools, and no changes to Katya.
Server Dev/report comes first. An explicitly approved native delta can be pushed
in parallel; the owner Publishes the server BEFORE the dependent Mac build/run.
iOS 15 remains required. The owner approved $5/user/day INCLUDING Retell and
the chat model within Agata voice sessions; ordinary text chat must keep working
when this limit closes voice. The historical $1 live-test allowance is not
standing permission for later experiments. Voice-lab limits follow the
owner-selected Dev-day rule below; never silently expand an allowance or Start.

**Why:** explicit owner direction and combined-cost choice on 2026-11-16. Old installed clients still need
the legacy endpoints until the separately approved native migration.

**How to apply:** do not remove the old transport merely because server routes
exist; do not declare native audio verified from server or protocol tests.

Retell `basic_attributes_only` omitted metadata and dynamic variables in Get Call
during Dev verification. Authenticate custom-LLM callbacks with the server-held
ticket hash, persisted call ID, owning conversation/user, and separately checked
agent/type. Do not depend on provider metadata surviving storage policy.

**Why:** Get Call intentionally removed metadata, so mandatory metadata equality
cannot authenticate legitimately scoped callbacks under this storage policy.

**How to apply:** reject conflicting metadata if present, but use server bindings
as the source of ownership.

A 45-second web-call override was rejected; 60 seconds was admitted. Stopping a
registered, unjoined web call returned HTTP 400. Such failures are not proof that
a call was never created. Retell reported zero duration/cost only after that
preflight ended. Get Call cost is cents and can contain per-call fees, not just
the advertised voice-minute rate.

**Why:** paid-admission verification exposed all three behaviors; one cancelled
chat response lacked usage and could not honestly be priced at zero.

**How to apply:** bound paid tests before admission, retain uncertain reservations,
and distinguish provider-reported cost, conservative holds, and actual invoices.
Do not repeat paid tests blindly when a request is interrupted or unaccounted for.

Retell can restore its default post-call analysis model when creating a clone,
even if the create request explicitly sent a null analysis model. A successful
create response therefore does not prove that analysis is disabled.

**Why:** provisioning isolated voice-lab clones returned the default analysis
model; a separate narrowly scoped null PATCH followed by Get Agent cleared it.

**How to apply:** verify the resulting clone. If needed, clear only that clone's
analysis fields after verifying its dedicated name, engine and remaining
settings. Never apply this repair to a shared or production agent implicitly.

Retell's complete Get Agent JSON hash is provenance, not a semantic readiness
guard: object key order, metadata and omitted disabled-analysis fields can vary
without changing the saved working settings.

**Why:** the owner's repeat lab launch was blocked despite matching saved
voice, language, transport and timing settings.

**How to apply:** compare the saved working configuration canonically, retaining
identity and real-drift checks. Normalize only known optional disabled fields;
keep raw hashes as diagnostics, never silently accept actual setting changes.

A reported round does not prove an interrupted multi-round generation is fully
priced: a later request may already be in flight without usage.

**Why:** streaming continuations cancelled generations both before usage and after
one reported round; coarse per-generation receipts did not establish the total.

**How to apply:** retain per-request admission bounds and completion receipts.
Never lower the preflight reserve merely to fit another test in the allowance.
If the remaining bound cannot be proved, stop paid work and report unknown cost.

Synthetic voice verifies transport, not named-entity recognition accuracy.

**Why:** a synthetic city name was misrecognized while a technically valid card
was still produced; successful card creation is not semantic acceptance.

**How to apply:** compare card facts against intended input and require real-voice
checks before claiming speech quality or complete intake success.

The owner scoped the first native Agata check to the existing conversation
transport: existing Hint/Secretary tools MUST still create their ordinary chat
cards. Confirmation stays on the card button, then Start for Secretary. A spoken
"yes" is a neutral acknowledgement: it must not invalidate or recreate the plan
and must not authorize or start anything. Actual changed conditions still stale
the old card. New Orb card UI and spoken authorization are deferred.
Misrecognized synthetic place names
and unreconciled old test usage are not release blockers for that check, but do
not erase uncertain charges or relax the combined daily ceiling.

**Why:** explicit owner direction on 2026-11-16 and clarification after accepting
the minimal Orb handoff: preserve button confirmation and prevent the reported
"plan has changed" on spoken yes.

**How to apply:** reuse existing card creation/review rather than introducing a
second flow; do not expand the native handoff into voice authorization or repeat
paid tests. Keep billing holds honest and distinguish server readiness from iPhone proof.

The separately assigned card-confirmation stage permits offline implementation,
not new paid sessions or Publish. Place names must remain the owner's stored
facts; spelling a contact identifier cannot repair a misrecognized city.
This stage's spoken consent is a separately negotiated client capability, not
a change to the minimal installed Orb's neutral-yes/button-only contract.

**Why:** the card stage was separated from minimal conversation acceptance, and
the owner kept paid checks and release under separate permission.

**How to apply:** require an explicit new allowance before real-voice checks;
report native compilation and pronunciation as unverified without Mac/iPhone evidence.

Prebuilt Swift package deployment declarations are not binary compatibility proof.
Inspect the XCFramework device Info.plist minimum OS before raising an iOS blocker.

**Why:** the inspected WebRTC archive's device minimum differed from its manifest,
while both still supported this product's required iOS 15.

**How to apply:** check the actual pinned binary; leave device/audio claims to Mac/iPhone tests.

Retell's `error_llm_websocket_open` alone does not prove the initial upgrade
failed. Retell also documents this reason for a server close without a status
code (`1005`). An app's automatic error cleanup may appear as `user_closed`.

**Why:** local real-socket reproduction confirmed that a bare close produces
1005; the provider documents this misleading classification. A registered,
authenticated bridge and no native `joined` are different evidence from a failed upgrade.

**How to apply:** use explicit close codes, correlate local stop/close intent
with provider events, and persist the primary server close intent before cleanup.
manual_stopped is a provider result, not proof of the owner's stop action. Do not
claim the native root cause from provider reason alone. Historical Dev smoke
marked joined before WebRTC, unlike iOS; that test order is not native startup proof.

Preserve provider terminal/error evidence even when usage is unavailable.
Diagnostic state and cost receipts are independent: missing usage must retain
the conservative cost hold, not erase why the response failed.

**Why:** a joined native session produced an empty failed reply, but the exact
upstream cause could not be recovered because terminal evidence depended on usage.

**How to apply:** retain bounded safe error categories/codes without raw provider
messages or speech. Never call a service failure notice a successful model answer,
and do not infer iPhone playback from a complete stored chat reply.

Retell may request a response before a user's transcript stops growing, then
revise that same turn repeatedly. Serializing incoming frames does not serialize
detached chat admission.

**Why:** production captured repeated revisions and cancellations; an offline
reproduction showed a late message admission outliving cancellation and causing
the next acceptance to hit CHAT_BUSY and close the session.

**How to apply:** cancellation must account for in-flight admission, not just the
last known reply. Drain/cancel late admission before accepting the revision, but
do not wait for a complete model answer or disable interruption. Preserve unknown
usage holds; cancelled work is not proof of zero cost.

Treat a corrected transcript and a replayed transcript differently: a revision
must reach the brain in full, but a provider reconnect must not repeat a paid
generation, a tool proposal, or an already spoken answer.

**Why:** Retell can reuse a phrase under a new response id. Frame serialization
alone does not prevent cancellation/replay, and completing a duplicate while the
real answer is still streaming can produce output after content_complete.

**How to apply:** deduplicate before cancellation; retain bounded per-session
identity evidence across reconnects and preserve the active output cursor.

An AVAudioSession speaker preference set before WebRTC's factory is not enough:
the pinned M156 audio device reapplies its own global RTC configuration on start.
That default permits Bluetooth but does not default to speaker.

**Why:** upstream M156 source inspection explained why the application's initial
speaker preference could disappear; actual iPhone routing still needs device evidence.

**How to apply:** scope any RTC configuration-template override to Agata, preserve
the previous template without mutating it, and restore only if still its owner.
Do not change CallKit activation or force external outputs to speaker. Correlate
received-audio route/volume diagnostics with the owner's audibility check, not
the before-device snapshot or inbound RMS alone.

Do not treat the chat/UI language as the spoken-language truth when proposing
an Agata ASR language restriction. Use an explicitly agreed speech-language
choice, not an automatic copy of the existing locale.

**Why:** a real Russian conversation carried an English session locale. A blind
single-language override would therefore pin the wrong recognition language.
Retell multilingual accuracy guidance is a risk explanation, not proof of the
acoustic cause of a particular foreign-language transcript.

**How to apply:** distinguish provider input text from model output, and require
audio before classifying a suspect input as echo, background, or actual
code-switching. Basic-only storage may leave a live transcript snapshot but no
recoverable audio; do not relax recording consent to fill that evidence gap.

### Лимит и повторные пробы Dev-стенда

Владелец сам выбирает дневной предел Retell + модели и может многократно
запускать A/B и скачивать JSON прежних проб. Фиксированные $2 и потолок $5
не должны ограничивать стенд. Обычная production-Агата сохраняет свой
отдельный ранее согласованный предел $5.
Владелец затем явно установил для Dev-стенда $10 в день и до 10 минут
на одну пробу: не обрывать продолжающийся разговор по прежним коротким
ограничениям. Это не отменяет денежную защиту и не меняет production.
«Могу заплатить $100» не означает автоматически подтвердить или потратить
$100: сумму выбирает и подтверждает владелец в интерфейсе; разговор
запускается отдельной кнопкой.

**Why:** владелец потребовал пользоваться стендом сколько нужно в рамках
выбранного лимита. Первичная проверка — свободное общение, скорость,
языки и перебивание, а не обязательная постановка задач.

**How to apply:** разрешать последовательные новые пробы и безопасные
повторы бесплатного подтверждения. Не обнулять уже учтённые расходы при
новом лимите. Истинно неизвестный платный запрос не считать бесплатным
и не повторять автоматически. Не расширять бюджет production.

При выборе между длительностью одной лабораторной пробы и запасом на
продолжающийся диалог допустимо сократить явно показанный предел пробы,
но нельзя ослаблять общий денежный предел или освобождать неизвестный расход.
Разрешённая провайдеру длительность должна оставаться полностью обеспеченной
резервом; остановка звонка в будущем сама по себе не является гарантией оплаты.

**Why:** первые живые A/B-пробы закончились защитой бюджета, хотя заметная
часть суммы была лишь зарезервирована под будущий голос. Владелец разрешил
исправить распределение, не увеличивая его подтверждённый лимит.

**How to apply:** оценивать одновременно запас на модель и будущий голос,
показывать предел пробы и различать фактические расходы, резервы и причину
завершения. Не обещать неограниченный разговор за небольшой фиксированный бюджет.
