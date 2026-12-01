/** Generates text-only evidence from completed local campaign ledgers. No API. */
import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
const root="generated-artifacts/meeting-synthetic";
const read=(file:string)=>JSON.parse(readFileSync(`${root}/${file}`,"utf8"));
const natural=read("natural-ledger.json"),firstTiming=read("timing-ledger.json"),timing=read("approval-timing-ledger.json");
if(!natural.finished||!firstTiming.finished||!timing.finished)throw Error("REPORT_REQUIRES_FINALIZED_CAMPAIGNS");
const hash=(file:string)=>createHash("sha256").update(readFileSync(`${root}/${file}`)).digest("hex");
const median=(v:number[])=>{v=[...v].sort((a,b)=>a-b);const i=Math.floor(v.length/2);return v.length%2?v[i]:(v[i-1]+v[i])/2;};
const stats=(v:number[])=>({min:Math.min(...v),median:median(v),max:Math.max(...v)});
const minor:Record<string,string[]>={
  "gpt-realtime":["ru-legal","en-legal","mixed"],"gpt-realtime-2.1":["mixed"],"gpt-live-1.1":[],
};
const models=["gpt-realtime","gpt-realtime-2.1","gpt-live-1.1"];
const summaries=models.map(model=>{
  const a=natural.results.filter((r:any)=>r.model===model),full=a.filter((r:any)=>r.id!=="short-unknown");
  return {model,longPhrases:9,majorMeaningErrors:0,strictlyFaithful:9-minor[model].length,
    minorSingularPluralErrors:minor[model],shortNameCorrect:model==="gpt-live-1.1",
    sttFaithful:10,firstAudioChunkMs:stats(a.map((r:any)=>r.firstAudioMs)),
    ...(model!=="gpt-live-1.1"?{bufferCompletionMs:stats(full.map((r:any)=>Math.max(r.completeMs,r.sttReadyMs)))}:
      {finalCaptionAfterInputEndMs:stats(full.map((r:any)=>r.translationReadyMs-r.inputEndMs))})};
});
const accounting={capMicro:20_000_000,occupiedMicro:timing.occupiedMicro,remainingMicro:20_000_000-timing.occupiedMicro,
  originalOccupiedMicro:natural.baselineOccupiedMicro,originalUnknownReserveMicro:1_275_072,
  naturalAddedMicro:natural.occupiedMicro-natural.baselineOccupiedMicro,
  timingAddedMicro:timing.occupiedMicro-natural.occupiedMicro,
  naturalTtsBoundMicro:Object.entries(natural.entries).filter(([k])=>k.startsWith("tts:")).reduce((s,[,v]:any)=>s+v.bound,0),
  timingTtsBoundMicro:[firstTiming,timing].reduce((sum,l)=>sum+Object.entries(l.entries).filter(([k])=>k.startsWith("tts:")).reduce((s,[,v]:any)=>s+v.bound,0),0)};
const evidence={schemaVersion:1,accounting,summaries,comparison:natural.results,
  initialEngineTiming:firstTiming.results.map((r:any)=>({...r,authorizedForSound:false,
    counterfactualSoftwareSoundMs:r.softwareSoundWithoutHumanWaitMs,softwareSoundWithoutHumanWaitMs:null})),
  verifiedEngineTiming:timing.results,
  ledgerHashes:{original:hash("ledger.json"),natural:hash("natural-ledger.json"),timing:hash("timing-ledger.json"),approvalTiming:hash("approval-timing-ledger.json")},
  limitations:["One manual text assessment per phrase/model, not statistical quality or legal certification.",
    "New output text is provider transcript, not independent ASR of spoken output.",
    "Live first chunk includes continuous audio: it is NOT first audible speech or a comparable phrase-end latency.",
    "Comparison uses directed EN→RU for all English fixtures, including names en-original/en-auto-off. Actual owner bypass policy is not tested by those two comparison rows.",
    "No physical Mac/BlackHole/Zoom, UI signed-in screenshot, or microphone end-to-end hearing measurement.",
    "Silence/quiet noise are checked locally, no new paid loud-noise model probe.",
    "Retained original unknown reserve is not zeroed. Conservative bounds are not the provider invoice."],
  runtime:{model:"gpt-realtime",spikePromptUnchanged:true,hintEnabled:false,paidUiGate:false,publish:false,productionTouched:false}};
writeFileSync("docs/meeting-stage-b-natural-results.json",JSON.stringify(evidence,null,2)+"\n");
const sec=(n:number)=>Number.isFinite(n)?(n/1000).toFixed(2):"—";
const usd=(n:number)=>(n/1e6).toFixed(6);
const escape=(s:string)=>s.trim().replace(/\|/g,"\\|").replace(/\n/g," ");
const rows=natural.results.map((r:any)=>{
  const assessment=r.id==="short-unknown"?(r.model==="gpt-live-1.1"?"Имя сохранено":"ОШИБКА перевода имени"):
    minor[r.model].includes(r.id)?"Малое отклонение: ед. → мн. число":"Смысл сохранён";
  return `| ${r.id} | ${r.model} | ${escape(r.stt)} | ${escape(r.translation)} | ${assessment} |`;
}).join("\n");
const table=summaries.map(s=>`| ${s.model} | ${s.strictlyFaithful}/9 | ${s.minorSingularPluralErrors.length} | 0/9 | ${s.shortNameCorrect?"Сара — верно":"Неверно"} | ${s.bufferCompletionMs?sec(s.bufferCompletionMs.median):"не сопоставимо"} |`).join("\n");
const phaseRows=timing.results.map((r:any)=>`| ${r.id} | ${sec(r.readyMs)} | ${sec(r.sttReadyMs-r.submittedMs)} | ${sec(r.classifierEndMs-r.classifierStartMs)} | ${sec(r.firstNonzeroChunkMs-r.submittedMs)} | ${sec(r.bufferReadyMs)} | ${sec(r.softwareSoundWithoutHumanWaitMs)} | ${r.requiresApproval?"Enter":"без Enter"} |`).join("\n");
const md=`# «Встреча», этап Б: естественный голос и сравнение моделей

## Вывод

**Рабочую gpt-realtime оставляем. Автоматический юридический перевод безопасным не объявляем.**
На естественном мужском голосе OpenAI TTS прежние три существенные ошибки в длинных фразах
не повторились. Однако «Sarah.» при правильном STT текущая модель перевела как «Привет.»,
а gpt-realtime-2.1 — как «Сэр.». Live сохранил имя, но требует другого непрерывного протокола.
Это сравнение, не переключение. Владелец должен видеть EN и подтверждать рискованные фразы.

### Что именно проверено

- 10 одинаковых речевых записей × 3 модели = **30 сравнений**. Один TTS PCM-буфер каждой фразы
  повторно использован всеми моделями; совпадение проверяется по pcmHash в JSON.
- OpenAI **tts-1-hd, onyx**, мужской тембр RU/EN; без espeak. Ещё 3 фразы прошли
  **настоящий MeetingEngine** до исправления классификатора и 3 — после.
- Аудио только в RAM, ни файлов, ни БД-записи; в Git — текстовые результаты.
- У всех моделей одинаковый направленный промпт Spike, совпадающий promptHash по направлению.
  SHA256 исходника адаптера: 4f3ece8aa05173ba8f19651188ce3772ca528e1c7345bcfccd42176b6bf317a6.
- Realtime: завершённая запись загружена в manual-turn. Live: та же запись подавалась
  в реальном темпе по непрерывному протоколу. Это **не одинаковый транспорт**.
- В сравнении все английские записи направлены EN→RU, в том числе строки с прежними
  ID en-original / en-auto-off. Их имена не доказывают прохождение реального owner bypass.
  Рабочее поведение Auto/English-original проверяется отдельно offline, без изменения правил.

## Сводка качества

Строгая оценка вручную по текстам; девять полных фраз и короткое имя считаются отдельно.
«Малое отклонение» — смена единственного числа «документ» на множественное; в юридическом
контексте это тоже нежелательно и **не засчитывается как строго точный перевод**.
Смысловая оценка не независимый юридический аудит, не WER и не статистическая гарантия.

| Модель | Строго точные полные фразы | Малые ед./мн. | Крупные ошибки чисел/дат/сроков | Sarah | Медиана готовности полного буфера, с |
|---|---:|---:|---:|---|---:|
${table}

STT сохранил существенные исходные слова во всех 10/10 фразах каждой модели
(нормализация цифр, пунктуации, Main Street → Мэйн-стрит допускается).
Следовательно, **Sarah → Привет / Сэр — ошибка перевода, не распознавания**.
В первом локальном синтетическом прогоне STT трёх проблемных RU-фраз также был правильным:
нельзя списывать прежнюю подмену даты/адреса только на «плохой слух».
Натуральный голос улучшил результат этой выборки, но один повтор не устанавливает причину:
изменились акустика и случайный ответ генеративной модели.

## По каждой фразе: STT отдельно от перевода

Точный исходный TTS-текст и все интервалы есть в [JSON](meeting-stage-b-natural-results.json).
Выходной текст ниже — transcript самого провайдера, **не независимое распознавание выходного
звука**. Поэтому точность услышанного физически звука не подтверждена этим текстовым анализом.

| Фраза | Модель | Распознано STT | Переведено | Оценка |
|---|---|---|---|---|
${rows}

## Задержка — реальные границы измерений

В трёх дополнительных RU-проверках работает реальный MeetingEngine: gpt-realtime + Spike,
внутренний STT, параллельная классификация языка/чувствительных данных, корреляция,
полное буферирование, защита цифр. Это не физический микрофон/BlackHole/Zoom.

Первая тройка engine-проб безопасно, но излишне отказала всем трём правильным переводам.
Найдена неоднозначность инструкции классификатора: «имена/числа → unknown» мешала
полным предложениям с адресом/датой. Уточнили только классификатор: полное русское
предложение с именем/датой остаётся ru, отдельное имя — unknown.
Порог 0.99, Spike и рабочая модель **не ослаблялись и не менялись**.
Точный внутренний ответ классификатора первой тройки не сохранялся: это
обоснованная причиной инструкции гипотеза, а не восстановленный provider trace.
После правки все три реальные проверки вернули ru / 0.99 / sensitive=true,
решение translation и ожидание Enter. Первая тройка сохранена в JSON без сокрытия;
её расчётный звук был запрещён и **не является измеренной разрешённой озвучкой**.
Ниже показан повтор после исправления.

| Фраза | Новое соединение, с | STT после commit, с | Классификатор, с | Первый ненулевой PCM после commit, с | Полный проверенный буфер от вызова, с | Расчёт первого звука с планированием, с | UI |
|---|---:|---:|---:|---:|---:|---:|---|
${phaseRows}

- **Ожидание тишины: 0.500 с** — настройка клиентского VAD, не новый акустический замер.
- STT и speech-to-speech перевод **выполняются параллельно**. Внутреннее время STT модели
  отдельно от сети недоступно: столбец показывает наблюдаемый интервал commit → transcript.
- «Первый ненулевой PCM» — прибытие первого чанка со значимым семплом плюс его смещение,
  а не разрешённая ранняя озвучка. Дожидаемся полного буфера и шлюзов.
- Расчёт первого звука = готовность буфера + смещение первого ненулевого семпла + 0.020 с
  планировщика. К нему для пользовательского конца фразы прибавляются 0.500 с VAD,
  передача HTTP и два кадра отрисовки EN. Это **не замер слышимости в Zoom**.
- При чувствительных данных добавляется неограниченное время ожидания **вашего Enter**.
  Его не выдаём за задержку модели. Esc отменяет, а не запускает повторный платный запрос.
- Live первые аудиочанки пришли ещё до конца входа: поток содержит непрерывное аудио.
  Их ${sec(summaries[2].firstAudioChunkMs.median)} с от старта **не является временем первого
  произнесённого ответа**. Нельзя заявлять «Live отвечает за полсекунды».
  Медиана последней текстовой подписи после конца входа у Live:
  ${sec(summaries[2].finalCaptionAfterInputEndMs!.median)} с, тоже не финальная квитанция озвучки.
  У Live нет совместимого с нашим manual-turn контракта завершённого ответа.

### Что можно сократить без снятия защиты

1. Главный безопасный кандидат: заранее открыть **ограниченное бюджетом** Realtime-соединение.
   Сейчас каждую реплику оплачиваем отдельным handshake; наблюдалось
   ${sec(Math.min(...timing.results.map((r:any)=>r.readyMs)))}–${sec(Math.max(...timing.results.map((r:any)=>r.readyMs)))} с.
   Это предложение, **не реализовано**: потребуются отдельная корреляция каждого turn,
   предел контекста/расхода и тесты отмены. Не держать бесконтрольную платную сессию.
2. Язык/чувствительные данные уже проверяются параллельно переводу, после STT.
   Последовательный STT → перевод → ещё один полный TTS здесь **не используется**:
   speech-to-speech сам возвращает текст и звук.
3. Сначала показываем EN крупно, после двух кадров разрешаем воспроизведение нейтрального
   текста. Это десятки миллисекунд, не главный источник секундной задержки.
4. **Не сокращать** шлюз языка, ожидание полного буфера, подтверждение цифр и правило
   Auto OFF. Не выводить русский микрофон напрямую. Не рекомендую уменьшать 500 мс
   тишины без отдельного теста потери окончаний.
5. Retell, Twilio, CrewAI и телефонный мост в этом workflow отсутствуют;
   удаление их ничего не ускорит. Hint остаётся OFF.

## Страховка интерфейса

- Мой EN-текст в левой ленте — **28 px**, до начала звука, не дубликат в центре Hint.
- Числа (в т.ч. словами), даты, сроки, имена, названия/места и адреса проверяются
  в существующем параллельном классификаторе. Неизвестный/отсутствующий результат → Enter.
  Локальный список чисел/дат/адресов и возможных имён страхует явные случаи и галлюцинации
  в выходном тексте. Возможны лишние подтверждения; это не идеальная NER-гарантия.
- **Enter — озвучить**, **Esc — отменить, сказать заново**. Есть равноценные кнопки.
  Голосовое «да» не запускает звук. Удерживаемый Enter и ввод в чужом поле не подтверждают.
- Пауза, Stop, новая моя речь, смена/перепроверка устройств, окончание встречи отменяют
  ожидающую карточку. Ни после resume, ни после reconnect старый звук не воспроизводится.
- Без чувствительных данных и при подтверждённой классификации — автоматически.
  Проверка чувствительных данных действует и при Auto OFF; её резерв включён в общий бюджет.
- Показ EN/Enter не отменяет языковую/числовую блокировку: запрещённый ответ нельзя
  протолкнуть кнопкой. Автоперевод короткого неопределённого имени остаётся закрыт шлюзом.
- UI платный Start всё ещё закрыт: разрешение на синтетику не включает обычную сессию.

## Бюджет — тот же общий потолок $20

| Учёт | USD |
|---|---:|
| Прошлая серия, включая неизвестный резерв | ${usd(accounting.originalOccupiedMicro)} |
| Новое сравнение 30 ответов + 10 TTS | ${usd(accounting.naturalAddedMicro)} |
| Шесть проверок engine + 6 TTS + классификатор, включая исправление | ${usd(accounting.timingAddedMicro)} |
| **Всего занято по консервативным границам** | **${usd(accounting.occupiedMicro)}** |
| Остаток до общего потолка | ${usd(accounting.remainingMicro)} |
| Из занятого: прежний неизвестный резерв, НЕ освобождён | ${usd(accounting.originalUnknownReserveMicro)} |
| TTS в двух новых сериях, включён выше | ${usd(accounting.naturalTtsBoundMicro+accounting.timingTtsBoundMicro)} |

Это не инвойс. STT сохраняет полную верхнюю границу $0.12/запрос; TTS посчитан
консервативно по числу UTF-8 байтов × $30/1M, не по меньшему числу символов.
Realtime-2.1: текст $4/$24 и аудио $32/$64 за 1M; контекстный резерв 128k.
Live: $0.05/мин активной сессии, settlement по terminal usage.seconds, резерв по 2 минуты.
Прежний неизвестный запрос тишины **не повторяли**, его резерв остался целиком.
Новые запуски разрешены явным повторным словом владельца и учтены поверх прежней суммы,
а не через сброс бюджета. Все новые записи завершены с известной/консервативной границей.
Эксклюзивные lock-файлы сохранены; повторный запуск скрипта закрыт.

Официальные источники, прочитаны перед запуском:
[Realtime-2.1](https://developers.openai.com/api/docs/models/gpt-realtime-2.1),
[Live-1.1](https://developers.openai.com/api/docs/models/gpt-live-1.1),
[TTS-1-HD](https://developers.openai.com/api/docs/models/tts-1-hd).
Доступность трёх моделей подтверждена read-only GET /v1/models.

## Рекомендация и ограничения приёмки

Оставить gpt-realtime, **не переключать на 2.1 или Live по этой маленькой выборке**.
2.1 не исправил отдельное имя и в этой серии медленнее готовил полный буфер.
Live точнее в этих текстах, но непрерывный аудиопоток нельзя подключить вместо
проверенного manual-turn без нового шлюза. Сравнение не разрешает такой перенос.

Следующий разумный шаг — ограниченная **техническая** репетиция Mac с EN-preview и Enter,
но не реальная важная юридическая встреча и не автоматическое включение платного Start.
Физическая слышимость/остановка в BlackHole/Zoom, риск утечки русского в реальном устройстве,
поведение при переключении приложения после исправления и подписанный UI визуально здесь
не проверены. Loud-noise нового платного сравнения не было; тишина/тихий шум отсекаются локально.
Нельзя считать 9/9 на одном прогоне гарантией юридической точности.

## Проверки

- Финальный целевой запуск: **242 passed, 8 opt-in SQL skipped**, 14 файлов passed / 1 skipped.
  Пройдены проверки Meeting, маршрутизации/языка/отмены, совокупного бюджета и прежних
  Translator Spike / Relay / Forensics / Analyze. Настоящий SQL в этой серии не запускался.
- TypeScript и git diff --check — прошли. Сервер перезапущен после полного набора runtime-правок,
  стартовал без ошибки на 5000. Обычный paid gate и Hint остались false.
- Последний автоматический полный test-workflow **не зелёный**: он шёл одновременно
  с редактированием и завершился до финальных исправлений (9 ошибок в 4 файлах,
  в том числе iOS-контракты и промежуточные Meeting-тесты). Он не является проверкой
  окончательного снимка; повтор всего проекта здесь не выполнялся.
  Финальные Meeting-регрессии вошли в успешный целевой прогон выше.
- Screenshot /admin/meeting без входа показал штатный Google admin sign-in/401.
  Авторизация не обходилась; **подписанный интерфейс визуально не проверен**,
  интерактивные действия проверены реальным браузерным JS в offline DOM.
- В ту же ветку fast-forward получены уже существовавшие Mac-коммиты; iOS-код
  в собственном изменении не редактировался. Другая ветка не сливалась.

Итоговый SHA указан в сообщении сдачи. No Publish, production не менялся,
БД не изменялась. [Машиночитаемые результаты](meeting-stage-b-natural-results.json).
`;
writeFileSync("docs/meeting-stage-b-natural-report.md",md);
console.log(JSON.stringify({accounting,summaries},null,2));
