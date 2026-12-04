/** Offline packaging only. No API calls, credentials or audio in this report. */
import {readFileSync,writeFileSync,existsSync} from "node:fs";
const root="generated-artifacts/meeting-full-rehearsal";
const runs=["run4","run5","run6","run7","run8"].map(run=>({run,...JSON.parse(readFileSync(`${root}/${run}/ledger.json`,"utf8"))}));
const esc=(s:unknown)=>String(s??"—").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const usd=(n:number)=>"$"+(n/1e6).toFixed(6);
const gallery=[
 ["run4","01-preflight","До включения AI"],
 ["run8","02-started","Start: 90 минут / $40"],
 ["run4","greeting-en","EN-адвокат → RU и нижняя карточка Hint"],
 ["run4","status-en","Статус и запрет подписи: обе части сохранены"],
 ["run4","date-en","Дата и подпись собеседника"],
 ["run4","date-ru","Дата владельца: EN до Enter, в этой пробе нажат Esc"],
 ["run4","address-ru","Адрес: ожидание Enter"],
 ["run4","case-ru","Номер дела с другим разбиением цифр: озвучка запрещена"],
 ["run5","case-ru","Повтор: номер распознан и переведён точно, требуется Enter"],
 ["run4","documents-en","Документы и Hint"],
 ["run4","mixed-ru","Смешанная речь: перевод и подтверждение"],
 ["run4","short-name","Неясное отдельное имя: повторите, без звука"],
 ["run5","pause-voiced","Пауза: речь не уходит на платную обработку"],
 ["run5","pause-during-speech","Пауза во время озвучки"],
 ["run5","stop-during-speech","Стоп во время озвучки, Авто выключено"],
 ["run5","columns-swapped","Колонки поменяны местами"],
 ["run6","barge-in","Перебивание: старый звук остановлен; здесь обнаружена ошибка STT"],
 ["run7","greeting-ru","Новая опция: даже нейтральная фраза ждёт Enter"],
 ["run7","name-ru","Имена: EN и подтверждение"],
 ["run8","network-error","Реальное отключение сети браузера: три проверки, AI остановлен"],
 ["run8","ended","Встреча завершена"],
];
const latest=runs.at(-1)!;
let html=`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Встреча — аудиопроверка и инструкция</title><style>
body{font:17px/1.5 system-ui,sans-serif;color:#202331;background:#f6f5fa;margin:0}main{max-width:1200px;margin:auto;padding:28px}
h1,h2{line-height:1.2}section,figure{background:white;padding:22px;border:1px solid #ddd;border-radius:14px;margin:20px 0}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:10px;border:1px solid #ddd;text-align:left;vertical-align:top}
.scroll{overflow:auto}img{width:100%;height:auto}figcaption{font-weight:700;margin-bottom:12px}
.warning{background:#fff3d9;border:2px solid #b76a00}a{color:#5639b8}code{overflow-wrap:anywhere}summary{cursor:pointer;font-weight:650}
</style><main><h1>«Встреча»: аудиопрогон в Dev</h1>
<section class="warning"><b>Не сертифицированный юридический переводчик.</b>
В основном прогоне юридические факты сохранены либо заблокированы до повтора/Enter.
Но в стресс-прогоне с перебиванием был сбой STT: «я понимаю» → «я займаю», затем неправильный EN.
Модель не менялась. Для важного разговора включите «Проверять каждую мою фразу» и проверяйте исходный текст и EN.
Если вы не можете проверить английский смысл, нужен человек-переводчик; галочка не проверяет перевод за вас.</section>
<section><h2>Что действительно проверено</h2><p>Настоящая защищённая Dev-страница, AudioContext,
AudioWorklet, VAD, HTTP, PostgreSQL, OpenAI TTS <code>tts-1-hd / onyx</code>,
перевод <code>gpt-realtime</code>, STT и язык, Hint <code>gpt-5.6-terra</code>.
Вместо Mac/BlackHole/Zoom подключены синтетические аудиошины в Chromium. Аудио только в памяти.
Звук, назначенный на выход Zoom, повторно распознан отдельным STT.
Это проверка назначенного буфера, не микрофона удалённого собеседника.</p>
<p>Бюджет всех сегодняшних попыток по верхней оценке: <b>${usd(latest.occupiedMicro)} из $30</b>.
Включены TTS, проверочный STT, модель, Hint и полный консервативный конверт ранней прерванной попытки.
Это не счёт провайдера. Новые обычные встречи: до 90 минут и $40 каждая; не больше.</p></section>
<section><h2>Проверки</h2><div class="scroll"><table><tr><th>Проверка</th><th>Результат</th></tr>
<tr><td>EN→RU, RU→EN, имена, адрес, даты, статус, документы</td><td>Проверены на реальном аудио; результаты по фразам ниже. Ошибка STT в стресс-тесте указана отдельно.</td></tr>
<tr><td>Цифры / имя / дата до Enter</td><td>Нет вывода до подтверждения. Esc отменяет. Разбиение номера дела сначала дало безопасный отказ; точный повтор пропущен только после Enter.</td></tr>
<tr><td>Неясное имя</td><td>«Повторите», без озвучки.</td></tr>
<tr><td>Русский в назначенном выходе Zoom</td><td>Не обнаружен проверочным STT в выведенных тестовых буферах. Физический Zoom здесь недоступен.</td></tr>
<tr><td>Пауза / Стоп / перебивание</td><td>Во время звука проверены фактически; старый звук отменён, подтверждено частичное воспроизведение.</td></tr>
<tr><td>Тишина и тихий шум</td><td>Без новых платных запросов. Проверка не доказывает обработку любого сильного шума.</td></tr>
<tr><td>Hint</td><td>Реальные нижние EN/RU карточки, параллельно переводу, без озвучки; старые ответы отбрасываются.</td></tr>
<tr><td>Авто OFF / колонки</td><td>Проверены. При Авто OFF используется перевод, а не обход оригиналом.</td></tr>
<tr><td>Потеря сети</td><td>Три read-only проверки, AI закрывает вывод, старое аудио не повторяется.</td></tr>
<tr><td>Последовательная озвучка / ошибка квитанции</td><td>Офлайн-регрессии: отдельные последовательные очереди аудиошин; active-опрос не снимает локальную ошибку квитанции/потока. Новая речь отменяет запоздалый автоматический ответ, сохраняя карточки для Enter.203 теста «Встречи» и9 Dev PG прошли.</td></tr>
<tr><td>90 минут / $40</td><td>Ограничения сервера и клиента; границы 61/91 минуты и конкурентные резервы проверены в Dev PG без DDL. Не 90-минутный физический звонок.</td></tr>
<tr><td>Mac / Zoom / Dev uptime</td><td>Здесь не доказаны. Ранее владелец подтвердил preflight на Mac; бесперебойность Dev не гарантируется.</td></tr>
</table></div></section>
<section><h2>Пять шагов</h2><ol>
<li>Откройте прямую Dev-ссылку из сообщения в Chrome на Mac, войдите владельцем. Подключите питание и наушники. Оставьте Replit и эту вкладку открытыми.</li>
<li>На странице выберите: физический микрофон; физические наушники; вход — BlackHole 16ch; выход — BlackHole 2ch. В Zoom: Speaker=BlackHole 16ch, Microphone=BlackHole 2ch.</li>
<li>Нажмите «Включить проверку · $0», включите «Слушать собеседника». Проверьте индикаторы и звук. Цифровую петлю запускайте только при выключенном микрофоне Zoom; затем снова включите его.</li>
<li>Выберите «Встреча · до90 мин/$40», включите Hint и «Проверять каждую мою фразу». Озвучку RU собеседника оставьте выключенной. Прочитайте тарифы, получите необходимые согласия, отметьте галочку и нажмите «Начать встречу».</li>
<li>Говорите короткими фразами до14с. Проверяйте распознанное и EN: Enter — озвучить, Esc — отменить и сказать заново. Пауза/Стоп закрывают мой вывод. В конце — «Завершить встречу» и скачать журнал.</li></ol></section>
<section><h2>Если связь упала</h2><p>Сначала выключите микрофон в Zoom. Исходный русский через страницу
не подставляется вместо перевода. После трёх неудачных проверок автоповтора аудио нет.
Откройте Replit, проверьте Start application. После восстановления откройте страницу, завершите старую
встречу в сохранённых журналах, снова проверьте устройства и запустите новую вручную.
При unknown переводчика не обнуляйте резерв и не обходите блокировку.</p>
<p>Dev не имеет документированной гарантии отсутствия сна или рестарта. Открытое окно и сетевой опрос не являются такой гарантией.
На Mac выключите энергосбережение Chrome, запретите сон на время разговора; временно можно выполнить
<code>caffeinate -dimsu -t 7200</code>. Это удерживает Mac, не сервер Replit. Publish не выполнялся.</p></section>`;
for(const run of runs){
  html+=`<section><h2>${esc(run.run)} · реальные результаты</h2><div class="scroll"><table><tr><th>Сценарий / вход</th><th>Распознано STT</th><th>Переведено</th><th>Назначенное выходное аудио (STT)</th><th>Контроль / задержка</th></tr>`;
  for(const r of run.results){
    html+=`<tr><td>${esc(r.id)}<br>${esc(r.text)}</td><td>${esc(r.source)}</td><td>${esc(r.target)}</td><td>${esc(r.outputStt)}</td><td>${esc(r.delivery)}<br>Действие: ${esc(r.action)}<br>Hint: ${r.hintVisible?esc(r.hintMs)+"мс":"—"}<br>Выход: ${r.firstScheduledSoundMs===undefined?"—":esc(Math.round(r.firstScheduledSoundMs))+"мс"}</td></tr>`;
  }
  html+=`</table></div><p>Задержка выхода — от конца синтетического входного буфера до назначения воспроизведения,
не физический звук на Mac. При Enter включает действия теста. Hint — от последнего голосового кадра VAD до возможности отрисовки.</p></section>`;
}
html+="<h2>Скриншоты состояний</h2>";
for(const [run,name,title] of gallery){
  const path=`${root}/${run}/${name}.png`;if(!existsSync(path))continue;
  html+=`<figure><figcaption>${esc(title)}</figcaption><img loading="lazy" src="data:image/png;base64,${readFileSync(path).toString("base64")}" alt="${esc(title)}"></figure>`;
}
html+="</main></html>";
writeFileSync(root+"/report.html",html);
writeFileSync(root+"/results.json",JSON.stringify({audioStored:false,physicalZoomVerified:false,runs},null,2));
console.log(JSON.stringify({report:root+"/report.html",upperMicro:latest.occupiedMicro}));
