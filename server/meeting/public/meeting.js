import { audioBuses } from "./preflight.js";
const $=id=>document.getElementById(id), BASE="/api/admin/meeting";
const money=n=>"$"+(Number(n)/1e6).toFixed(6);
let readiness=null,meeting=null,pendingStart=false,startEpoch=0,runEpoch=0,paused=false;
let captures=[],players=[],inflight=new Set(),pollTimer=null,deadlineTimer=null;
let latestGuest=null,controllers=new Set(),recovery=0,connectionHealthy=false,routeEpoch=0;
let processingFailure=null;
let ownerSpeechEpoch=0;
const outputLanes={owner:{active:null,pending:[]},guest:{active:null,pending:[]}};
let approvals=new Set();
const consumedApprovalKeys=new WeakSet();
let hintController=null;
// Keep short fragments during provider latency; never silently lose the second
// sentence. Audio remains only in memory; pause/end/device changes clear it.
const queuedTurns={owner:[],guest:[]};
function clearQueued(speaker){
  for(const lane of speaker?[speaker]:["owner","guest"])queuedTurns[lane]=[];
}
function hideHint(){
  hintController?.abort();hintController=null;
  latestGuest=null;
  $("hintTray").hidden=true;$("hintCards").replaceChildren();$("hintStatus").textContent="";
}
async function requestHint(id,turnId,speechEnd,epoch){
  if(!meeting?.config?.hints&&!$("hintEnabled").checked)return;
  const controller=new AbortController();hintController?.abort();hintController=controller;
  const current=()=>meeting?.id===id&&runEpoch===epoch&&latestGuest===turnId&&!controller.signal.aborted;
  $("hintStatus").textContent="Hint думает…";
  try{
    const result=await request(`/sessions/${id}/hint`,{turnId},controller.signal);
    if(!current())return;
    const event=result.events?.find(e=>e.type==="hint"&&e.turnId===turnId);
    if(!event){$("hintStatus").textContent="Подсказка недоступна; перевод работает отдельно.";return;}
    $("hintCards").replaceChildren(...event.cards.slice(0,2).map(card=>{
      const c=elem("article",null,"hint-card");c.append(elem("p",card.en),elem("small",card.ru));return c;
    }));
    $("hintTray").hidden=false;$("hintStatus").textContent="";
    // Device monotonic times: includes VAD silence, STT, independent Hint
    // request, network and a paint opportunity. Never a TTS/playback receipt.
    afterPreviewPaint(()=>{
      if(!current()||$("hintTray").hidden)return;
      const painted=performance.now(),latencyMs=Math.max(0,painted-speechEnd);
      $("hintTray").dataset.latencyMs=String(Math.round(latencyMs));
      void request(`/sessions/${id}/hint-receipt`,{turnId,latencyMs}).catch(()=>{});
    });
  }catch{
    if(current())$("hintStatus").textContent="Hint недоступен. Перевод не остановлен; платного повтора нет.";
  }finally{if(hintController===controller)hintController=null;}
}
// Missing/uncertain server entity classification is fail-closed. Local checks
// backstop explicit digits and entities invented in the translated text.
function needsApproval(source,target,classified){
  const safe=/^(yes|no|thank you|thanks|yes thank you|no thank you|yes i understand|i understand|please repeat|please say that again|please speak slowly|could you repeat that|да|нет|спасибо|да спасибо|нет спасибо|я понимаю|да я понимаю|повторите пожалуйста|пожалуйста повторите|говорите медленнее)$/i;
  const normalize=s=>String(s||"").trim().replace(/[.,!?]+$/g,"").replace(/\s+/g," ");
  if(safe.test(normalize(source))&&safe.test(normalize(target)))return false;
  const text=source+" "+target;
  if(/\p{Number}/u.test(text))return true;
  const sensitive=/\d|адрес|улиц|квартир|имя|зовут|срок|подпис|дат[аыуе]|завтра|вчера|недел|месяц|сегодня|год[ауе]?\b|час|минут|понедельник|вторник|сред[ау]|четверг|пятниц|суббот|воскресень|январ|феврал|март|апрел|июн|июл|август|сентябр|октябр|ноябр|декабр|\b(address|street|avenue|road|apartment|name|deadline|due|until|before|after|tomorrow|yesterday|today|week|month|year|date|time|hour|minute|signature|sign|january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|million)\b|один|одна|два|две|три|четыр|пять|шест|семь|восем|девят|десят|двадцат|сот|тысяч/iu;
  const ordinary=new Set("I We You He She They It This That The Please Yes No Thank Thanks Could Would Can Do Let My Your Our Hello Hi".split(" "));
  const possibleName=(target.match(/\b[A-Z][a-z]+(?:[-'][A-Za-z]+)?\b/g)||[]).some(w=>!ordinary.has(w))||/\b[A-Z]{2,}\b/.test(target);
  return classified!==false||sensitive.test(text)||possibleName;
}
function clearApprovals(){for(const a of [...approvals])a.cancel();}
function afterPreviewPaint(fn){
  if(typeof window.requestAnimationFrame==="function"){
    window.requestAnimationFrame(()=>window.requestAnimationFrame(fn));
  }else setTimeout(fn,0); // offline tests; real browser uses two paint frames
}
const controls=["meetingMode","autoLanguage","guestVoice","hintEnabled","reviewAll","meetingGoal","meetingConsent"];
const freeTitle=$("modeTitle").textContent,freeDescription=$("modeDescription").textContent;
const notice=t=>{$("meetingNotice").textContent=t;};
const stat=t=>{$("status").textContent=t;};
function refreshButtons(){
  $("meetingStart").disabled=!readiness?.paidReady||!$("meetingConsent").checked||pendingStart||!!meeting;
  $("meetingEnd").disabled=!meeting&&!pendingStart;
  for(const id of controls)$(id).disabled=pendingStart||!!meeting||(id==="hintEnabled"&&(!readiness?.hintTariffReady||!readiness?.hintStageEnabled));
}
async function request(path,body,signal){
  const r=await fetch(BASE+path,{method:body===undefined?"GET":"POST",
    headers:body===undefined?{}:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),
    signal,cache:"no-store"});
  if(!r.ok){let e;try{e=(await r.json()).error;}catch{}throw Error(e||"Сервер недоступен. Повторного платного запуска нет.");}
  return r.json();
}
async function readinessCheck(){
  try{
    readiness=await request("/status");
    $("paidReadiness").textContent=readiness.reason||"Start разрешён владельцу в Dev: до 90 минут / $40. Проверьте устройства и тарифы.";
    $("hintEnabled").checked=!!readiness.hintStageEnabled&&!!readiness.hintTariffReady;
    const t=readiness.tariffs;
    $("tariffs").replaceChildren();
    for(const [key,label] of [["realtime","Realtime"],["transcription","STT"],["language","Определение языка"]]){
      const p=document.createElement("p"),rate=t[key];
      const a=document.createElement("a");a.href=rate.source;a.target="_blank";a.rel="noopener noreferrer";
      a.textContent=rate.model;
      p.append(label+": ",a,` · за 1M токенов: ${key==="realtime"?`аудио $${rate.audioIn}/$${rate.audioOut}, текст $${rate.textIn}/$${rate.textOut}`:
        key==="transcription"?`аудиовход $${rate.audioIn}, текстовый выход $${rate.textOut}`:`текст $${rate.textIn}/$${rate.textOut}`}.`);
      $("tariffs").append(p);
    }
    const calc=document.createElement("p");
    calc.textContent=`На одну реплику: резерв ${money(readiness.translationReserveMicro)} = полный контекст Realtime 32 000 × $32/1M + максимум 2048 × $64/1M + верхняя граница STT $0.12. Для языка и проверки чисел, имён и сроков владельца ещё до ${money(readiness.languageReserveMicro)}, в том числе при выключенном «Авто». Это не средняя цена и не счёт провайдера. После ответа освобождается только доказанная часть; STT учитывается по верхней границе. Оба направления используют один бюджет.`;
    const warning=document.createElement("p");
    warning.textContent=`Провайдер пометил исходные модели deprecated; автоматической замены нет. Hint: ${readiness.hintModel}. ${!readiness.hintStageEnabled?"Hint выключен в этой среде.":readiness.hintTariffReady?`За 1M токенов: вход $${readiness.hintTariff.textIn}, выход $${readiness.hintTariff.textOut}; входной резерв до $${readiness.hintTariff.inputBound??readiness.hintTariff.textIn} с учётом записи кэша. Подсказки и перевод используют общий бюджет.`:"Тариф не подтверждён — Hint заблокирован, другую модель не подставляем."}`;
    $("tariffs").append(calc,warning);
  }catch{notice("Не удалось проверить бюджет. Платный Start закрыт.");}
  refreshButtons();
  void history();
}
async function history(){
  try{
    const data=await request("/sessions");
    $("pastMeetings").replaceChildren(new Option("Выберите встречу",""));
    for(const row of data.sessions){
      const option=new Option(`${row.mode==="rehearsal"?"Репетиция":"Встреча"} · ${new Date(row.created_at).toLocaleString()} · ${row.status}`,row.id);
      option.dataset.active=String(row.status!=="ended");$("pastMeetings").add(option);
    }
    $("pastExport").disabled=true;$("pastEnd").disabled=true;
  }catch{$("pastMeetings").replaceChildren(new Option("Журнал недоступен",""));}
}
function elem(tag,text,cls){const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;}
function bubble(speaker){
  const b=elem("article",null,"utterance "+speaker);
  b.append(elem("small",speaker==="owner"?"Я":"Собеседник"));
  const source=elem("p"),target=elem("p",null,"meaning"),delivery=elem("small","Обработка…"),stop=elem("button","Стоп");
  stop.hidden=speaker!=="owner";b.append(source,target,delivery,stop);
  $("transcript").append(b);
  // Bounded DOM, full retained TEXT is in the server journal/export.
  while($("transcript").children.length>80)$("transcript").firstElementChild.remove();
  if(!approvals.size)$("transcript").scrollTop=$("transcript").scrollHeight;
  return {b,source,target,delivery,stop};
}
function stopPlayers(speaker,cancelApprovals=true){
  if(cancelApprovals&&(!speaker||speaker==="owner"))clearApprovals();
  for(const name of speaker?[speaker]:["owner","guest"]){
    const lane=outputLanes[name],old=lane.active,pending=lane.pending;
    lane.active=null;lane.pending=[];
    if(old&&!old.started)old.cancel();
    for(const item of pending)item.cancel();
  }
  for(const p of [...players])if(!speaker||p.speaker===speaker)p.cancel();
}
function failProcessing(message){
  processingFailure=message;connectionHealthy=false;++startEpoch;
  clearQueued();notice(message);stat("AI остановлен · ошибка");stopPlayers();
}
function queuePlayback(speaker,start,cancel){
  if(!connectionHealthy||processingFailure){cancel();return;}
  const lane=outputLanes[speaker];
  if(lane.pending.length>=3){cancel();notice("Очередь озвучки заполнена. Повторите последнюю фразу после её завершения.");return;}
  const item={start,cancel,started:false};lane.pending.push(item);
  drainPlayback(speaker);
}
function drainPlayback(speaker){
  const lane=outputLanes[speaker];
  if(lane.active||!connectionHealthy||processingFailure||!lane.pending.length)return;
  const item=lane.pending.shift();lane.active=item; // reserve BEFORE deferred paint
  const release=()=>{if(lane.active!==item)return;lane.active=null;drainPlayback(speaker);};
  afterPreviewPaint(()=>{
    if(lane.active!==item)return;
    if(!connectionHealthy||processingFailure){lane.active=null;item.cancel();return;}
    item.started=true;
    try{item.start(release);}catch(e){failProcessing(e.message);release();}
  });
}
async function receipt(id,turnId,speaker,delivery,speechEnd,outputStarted=null){
  try{
    await request(`/sessions/${id}/receipt`,{turnId,speaker,delivery,speechEnd,outputStarted,
      latencyMs:outputStarted===null?null:Math.max(0,outputStarted-speechEnd)});
  }catch{
    if(meeting?.id===id)failProcessing("Не удалось сохранить квитанцию вывода. Новые AI-запросы остановлены, расход нужно проверить.");
  }
}
function play(samples,ctx,speaker,ui,turnId,speechEnd,id,onFinished=()=>{}){
  if(!samples.length||ctx.state!=="running")throw Error("Аудиовыход недоступен");
  let first=-1;
  for(let i=0;i<samples.length;i++)if(Math.abs(samples[i])>.0003){first=i;break;}
  if(first<0)throw Error("Получена только тишина. Вывод не подтверждён.");
  const buffer=ctx.createBuffer(1,samples.length,24000);buffer.getChannelData(0).set(samples);
  const source=ctx.createBufferSource();source.buffer=buffer;
  const gain=ctx.createGain();gain.gain.value=1;
  source.connect(gain).connect(ctx.destination);
  const when=ctx.currentTime+.02,outputStarted=performance.now()+20+first/24;
  let finished=false;
  const remove=()=>{source.disconnect();gain.disconnect();players=players.filter(p=>p!==player);};
  const player={speaker,cancel(){
    if(finished)return;finished=true;try{gain.gain.setValueAtTime(0,ctx.currentTime);}catch{}
    try{source.stop();}catch{}remove();
    ui.delivery.textContent="Остановлено · вывод частичный или отменён";
    void receipt(id,turnId,speaker,"partial",speechEnd,outputStarted).finally(onFinished);
  }};
  source.onended=()=>{
    if(finished)return;finished=true;remove();
    ui.delivery.textContent=speaker==="owner"?"Выведено в BlackHole · слышимость у собеседника не подтверждена":"Выведено в наушники";
    void receipt(id,turnId,speaker,"completed",speechEnd,outputStarted).finally(onFinished);stat(connectionHealthy?"Слушаю":"AI остановлен");
  };
  players.push(player);source.start(when);
  ui.stop.onclick=()=>{stopPlayers("owner");};
  ui.delivery.textContent="Вывод…";stat("Перевожу");
  void receipt(id,turnId,speaker,"playing",speechEnd,outputStarted);
}
function decode(b64){
  const bin=atob(b64),out=new Float32Array(bin.length/2);
  for(let i=0;i<out.length;i++){let v=bin.charCodeAt(i*2)|(bin.charCodeAt(i*2+1)<<8);if(v>=32768)v-=65536;out[i]=v/32768;}
  return out;
}
function encode(samples){
  const pcm=new Int16Array(samples.length);
  for(let i=0;i<samples.length;i++)pcm[i]=Math.max(-32768,Math.min(32767,Math.round(samples[i]*32767)));
  const bytes=new Uint8Array(pcm.buffer);let s="";
  for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(s);
}
async function turn(speaker,samples,speechEnd,ownerGeneration=startEpoch,speechEpoch=ownerSpeechEpoch){
  if(!meeting||!connectionHealthy||audioBuses()?.checkingDevices||(speaker==="owner"&&paused))return;
  if(inflight.has(speaker)){
    if(queuedTurns[speaker].length>=3){notice("Очередь заполнена. Дождитесь перевода и повторите последнюю фразу.");return;}
    queuedTurns[speaker].push({samples,speechEnd,ownerGeneration,speechEpoch});return;
  }
  const id=meeting.id,turnId=crypto.randomUUID(),epoch=runEpoch,routingGeneration=routeEpoch;
  if(speaker==="guest"){hideHint();latestGuest=turnId;}
  else hideHint();
  inflight.add(speaker);
  const ui=bubble(speaker);let discarded=false,sourceText="";
  ui.stop.onclick=()=>{discarded=true;stopPlayers("owner");ui.delivery.textContent="Отменено. Поздний ответ не будет озвучен.";};
  const controller=new AbortController();controllers.add(controller);
  const current=()=>meeting?.id===id&&epoch===runEpoch;
  const outputAllowed=()=>current()&&!discarded&&!audioBuses()?.checkingDevices&&routingGeneration===routeEpoch&&
    (speaker!=="owner"||(!paused&&ownerGeneration===startEpoch));
  try{
    const response=await fetch(`${BASE}/sessions/${id}/turn`,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({turnId,speaker,audio:encode(samples)}),signal:controller.signal});
    if(!response.ok||!response.body)throw Error("Перевод не запущен. Проверьте бюджет и согласие.");
    const reader=response.body.getReader(),decoder=new TextDecoder();let line="",sawDone=false;
    const event=ev=>{
      if(!current())return;
      if(ev.type==="source"){
        sourceText=ev.text;
        ui.source.textContent=ev.text;
        if(speaker==="guest"&&latestGuest===turnId){
          $("guestText").textContent=ev.text;$("guestTranslation").textContent="";
          void requestHint(id,turnId,speechEnd,epoch);
        }
      }
      else if(ev.type==="translation"){
        ui.target.textContent=ev.text;
        if(speaker==="guest"&&latestGuest===turnId)$("guestTranslation").textContent=ev.text;
        if(ev.decision==="repeat"||!outputAllowed()){
          ui.delivery.textContent=ev.message||"Отменено · поздний ответ не озвучен";
          void receipt(id,turnId,speaker,"cancelled",speechEnd);return;
        }
        const buses=audioBuses();if(!buses)throw Error("Аудиоустройства выключены");
        if(speaker==="owner"){
          const sound=ev.decision==="original"?samples:decode(ev.audio);
          const english=ev.decision==="original"?sourceText:ev.text;
          let approvedSpeechEpoch=speechEpoch;
          ui.target.textContent=english;ui.target.classList.add("owner-preview");
          // Paint the EN preview before even neutral speech can be scheduled.
          const cancelOutput=()=>{ui.delivery.textContent="Вывод отменён";void receipt(id,turnId,speaker,"cancelled",speechEnd);};
          const speak=release=>{
            if(!outputAllowed()||!connectionHealthy||approvedSpeechEpoch!==ownerSpeechEpoch){cancelOutput();release();return;}
            try{play(sound,buses.zoom,speaker,ui,turnId,speechEnd,id,release);}
            catch(e){cancelOutput();failProcessing(e.message);release();}
          };
          const schedule=()=>queuePlayback(speaker,speak,cancelOutput);
          if(meeting.config.reviewAll||needsApproval(sourceText,english,ev.requiresApproval)||approvals.size>0){
            const yes=elem("button","Enter — озвучить"),no=elem("button","Esc — отменить");
            ui.b.append(yes,no);ui.delivery.textContent=meeting.config.reviewAll?
              "Проверка каждой фразы включена. Проверьте распознанное и EN. Жду Enter.":
              "Проверьте EN: числа, даты, сроки, имена и адреса. Жду Enter.";
            let active=true;
            const finish=()=>{
              if(!active)return false;active=false;approvals.delete(approval);
              document.removeEventListener("keydown",key);yes.remove();no.remove();
              [...approvals][0]?.focus();return true;
            };
            const approval={focus(){yes.scrollIntoView?.({block:"nearest"});yes.focus({preventScroll:true});},cancel(){if(!finish())return;discarded=true;
              ui.delivery.textContent="Отменено. Скажите заново.";void receipt(id,turnId,speaker,"cancelled",speechEnd);}};
            const key=e=>{
              if(consumedApprovalKeys.has(e)||[...approvals][0]!==approval)return;
              if(e.repeat||e.isComposing||e.ctrlKey||e.metaKey||e.altKey)return;
              if(e.key==="Escape"){consumedApprovalKeys.add(e);e.preventDefault();approval.cancel();}
              if(e.key==="Enter"){
                if(e.target!==yes&&/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.target?.tagName||""))return;
                consumedApprovalKeys.add(e);e.preventDefault();yes.click();
              }
            };
            yes.onclick=()=>{
              if([...approvals][0]!==approval){notice("Сначала подтвердите или отмените предыдущую фразу.");return;}
              if(outputLanes.owner.active||players.some(p=>p.speaker==="owner")){notice("Дождитесь окончания предыдущей озвучки или нажмите её «Стоп».");return;}
              if(finish()){approvedSpeechEpoch=ownerSpeechEpoch;schedule();}
            };
            no.onclick=()=>approval.cancel();
            approvals.add(approval);document.addEventListener("keydown",key);
            if(approvals.size===1)approval.focus();
            ui.stop.onclick=()=>approval.cancel();
          }else schedule();
        }else if(meeting.config.guestVoice){
          const sound=decode(ev.audio);
          queuePlayback(speaker,release=>{
            if(!outputAllowed()){void receipt(id,turnId,speaker,"cancelled",speechEnd);release();return;}
            play(sound,buses.headphones,speaker,ui,turnId,speechEnd,id,release);
          },()=>{ui.delivery.textContent="Вывод отменён";void receipt(id,turnId,speaker,"cancelled",speechEnd);});
        }else{ui.delivery.textContent="Перевод текстом · не озвучивался";void receipt(id,turnId,speaker,"completed",speechEnd);}
      }else if(ev.type==="error"){
        throw Error(ev.message+" · AI остановлен, автоматического повтора нет.");
      }else if(ev.type==="done")sawDone=true;
    };
    while(true){
      const chunk=await reader.read();line+=decoder.decode(chunk.value||new Uint8Array(),{stream:!chunk.done});
      if(line.length>4_000_000)throw Error("Ответ слишком большой");
      let split;
      while((split=line.indexOf("\n"))>=0){const row=line.slice(0,split);line=line.slice(split+1);if(row)event(JSON.parse(row));}
      if(chunk.done)break;
    }
    if(line.trim())throw Error("Неполный ответ. Расход необходимо проверить.");
    if(!sawDone)throw Error("Связь прервалась до квитанции. Новых платных запросов нет до проверки расхода.");
  }catch(e){
    if(current()){ui.delivery.textContent="Ошибка · вывод не подтверждён";failProcessing(e.message);}
  }finally{
    controllers.delete(controller);
    if(current()){
      inflight.delete(speaker);
      if(connectionHealthy){
        const next=queuedTurns[speaker].shift();
        if(next)void turn(speaker,next.samples,next.speechEnd,next.ownerGeneration,next.speechEpoch);
      }else clearQueued(speaker);
    }
  }
}
function capture(source,ctx,speaker){
  const worklet=new AudioWorkletNode(ctx,"meeting-capture");
  // A zero-output worklet is connected to KEEP PROCESSING, never to pass raw speech.
  source.connect(worklet);worklet.connect(ctx.destination);
  const r={node:worklet,source,reset:()=>{pieces=[];prefix=[];count=0;speaking=false;overflow=false;}};
  let pieces=[],prefix=[],count=0,speaking=false,lastVoice=0,overflow=false,resamplePhase=0;
  worklet.port.onmessage=({data})=>{
    if(!meeting||!connectionHealthy||audioBuses()?.checkingDevices||(speaker==="owner"&&paused)){r.reset();return;}
    // Linear streaming resampler; phase survives block boundaries.
    const step=ctx.sampleRate/24000,out=[];
    while(resamplePhase<data.length){out.push(data[Math.floor(resamplePhase)]);resamplePhase+=step;}
    resamplePhase-=data.length;
    const frame=Float32Array.from(out);
    const rms=Math.sqrt(frame.reduce((sum,x)=>sum+x*x,0)/Math.max(1,frame.length));
    const now=performance.now(),voiced=rms>.012;
    if(voiced){
      if(!speaking){hideHint();speaking=true;pieces=prefix;prefix=[];count=pieces.reduce((s,x)=>s+x.length,0);
        if(speaker==="owner"){++ownerSpeechEpoch;$("liveHint").classList.add("dimmed");stopPlayers("owner",false);}
        else stat("Говорит собеседник");
      }
      lastVoice=now;
    }
    if(speaking){
      if(!overflow){pieces.push(frame);count+=frame.length;}
      if(count>24000*14){overflow=true;pieces=[];notice("Фраза длиннее безопасного буфера. Повторите короче; исходная речь не отправлена в звонок.");}
      if(!voiced&&now-lastVoice>=500){
        const end=lastVoice,copy=pieces,total=count,skip=overflow;r.reset();
        if(speaker==="owner")$("liveHint").classList.remove("dimmed");
        if(!skip&&total>=2400){const samples=new Float32Array(total);let p=0;for(const x of copy){samples.set(x,p);p+=x.length;}
          stat("Перевожу");void turn(speaker,samples,end);
        }
      }
    }else{
      prefix.push(frame);while(prefix.reduce((s,x)=>s+x.length,0)>7200)prefix.shift();
    }
  };
  captures.push(r);
}
function closeCaptures(){
  hideHint();
  for(const c of captures){c.reset();c.node.port.onmessage=null;
    try{c.source.disconnect(c.node);c.node.disconnect();}catch{}}
  captures=[];$("liveHint").classList.remove("dimmed");
}
async function poll(){
  if(!meeting)return;
  const id=meeting.id;
  try{
    const state=await request(`/sessions/${id}`);
    if(meeting?.id!==id)return;
    recovery=0;connectionHealthy=!processingFailure&&state.status==="active";
    $("meetingBudget").textContent=`Верхняя оценка: ${money(state.settled_micro_usd)} · резерв: ${money(state.reserved_micro_usd)} · лимит ${money(state.budget_limit_micro_usd)}. Это не счёт провайдера.`;
    if(!connectionHealthy){stat("AI остановлен");notice(processingFailure||"Встреча остановлена или расход неизвестен. Новые платные операции запрещены.");stopPlayers("owner");return;}
    const left=Number(state.budget_limit_micro_usd)-Number(state.settled_micro_usd)-Number(state.reserved_micro_usd);
    if(left<readiness.translationReserveMicro+readiness.languageReserveMicro){
      notice("Недостаточно резерва для следующей реплики. AI не запускает её; оригинал собеседника остаётся доступен.");
      connectionHealthy=false;stat("AI остановлен · бюджет");
    }
    pollTimer=setTimeout(poll,1500);
  }catch{
    if(meeting?.id!==id)return;
    ++startEpoch;connectionHealthy=false;stat("AI остановлен · нет связи");stopPlayers("owner");
    if(recovery<3){const delay=[1000,2000,4000][recovery++];notice(`Связь с бюджетом потеряна. Проверка ${recovery}/3, без повтора аудио.`);pollTimer=setTimeout(poll,delay);}
    else notice("Связь не восстановлена за три попытки. AI остановлен. Ручное решение после проверки расхода.");
  }
}
async function startMeeting(){
  if(pendingStart||meeting||!readiness?.paidReady)return;
  const buses=audioBuses();if(!buses){notice("Сначала включите бесплатную проверку четырёх устройств.");return;}
  if(buses.paused){notice("Сначала снимите паузу бесплатной проверки.");return;}
  if(buses.checkingDevices){notice("Подождите завершения проверки выбранных устройств.");return;}
  // Immutable consent/config snapshot BEFORE any asynchronous work.
  const config=Object.freeze({mode:$("meetingMode").value,auto:$("autoLanguage").checked,
    guestVoice:$("guestVoice").checked,hints:!!readiness.hintStageEnabled&&$("hintEnabled").checked,
    reviewAll:$("reviewAll").checked,goal:$("meetingGoal").value,
    consent:$("meetingConsent").checked,reconnectConsent:true,configurationId:readiness.configurationId});
  if(!config.consent)return;
  const cap=Number(config.mode==="rehearsal"?readiness.rehearsalCapMicro:readiness.meetingCapMicro)/1e6;
  const seconds=readiness.maxSeconds||5400,minutes=seconds/60;
  if(!confirm(`Платная обработка OpenAI. До ${minutes} минут, лимит $${cap}. Резерв каждой реплики до ${money(readiness.translationReserveMicro+readiness.languageReserveMicro)}. Тарифы показаны выше. Текст сохраняется в Dev, аудио нет. Автоязык: ${config.auto?"включён":"всё RU→EN"}. Проверять каждую мою фразу: ${config.reviewAll?"да":"нет, чувствительные данные — всегда"}. RU-озвучка собеседника: ${config.guestVoice?"включена":"выключена"}. Начать?`))return;
  const token=++startEpoch;pendingStart=true;refreshButtons();notice("");
  try{
    await Promise.all([buses.zoom.audioWorklet.addModule("/admin/meeting/capture-worklet.js"),
      buses.headphones.audioWorklet.addModule("/admin/meeting/capture-worklet.js")]);
    if(startEpoch!==token||audioBuses()!==buses)return;
    const created=await request("/sessions",config);
    if(startEpoch!==token||audioBuses()!==buses){await request(`/sessions/${created.id}/end`,{});return;}
    meeting=created;++runEpoch;processingFailure=null;connectionHealthy=true;paused=false;latestGuest=null;recovery=0;
    $("modeTitle").textContent="Встреча · платная обработка OpenAI";
    $("modeBadge").textContent="Dev · перевод"+(config.hints?" + Hint":"");
    $("ownerRouteDescription").textContent="Исходная речь не проходит в видеозвонок. Выводится только проверенный английский после языкового шлюза и необходимого Enter.";
    $("ownerGate").textContent="Русский оригинал закрыт · только проверенный EN";
    $("modeDescription").textContent=`До ${minutes} минут / $${cap}. Оба направления и Hint — в одном бюджете. Аудио не сохраняется, текст — в Dev.`;
    $("paidLock").textContent=`AI включён · лимит $${cap}`;
    capture(buses.ownerSource,buses.zoom,"owner");capture(buses.guestStereo,buses.headphones,"guest");
    $("liveHint").hidden=false;document.querySelector(".empty").hidden=true;$("export").disabled=false;
    $("export").dataset.meetingId=created.id;
    stat("Слушаю");void poll();
    deadlineTimer=setTimeout(()=>{notice(`Лимит ${minutes} минут. Встреча завершена.`);void endMeeting();},Math.max(0,(created.max_duration_seconds||seconds)*1000-(Date.now()-Date.parse(created.created_at))));
  }catch(e){notice(e.message);if(meeting)await endMeeting();}
  finally{pendingStart=false;refreshButtons();}
}
async function endMeeting(){
  ++startEpoch;++runEpoch;
  const previous=meeting;meeting=null;pendingStart=false;connectionHealthy=false;
  closeCaptures();stopPlayers();clearTimeout(pollTimer);clearTimeout(deadlineTimer);
  $("modeTitle").textContent=freeTitle;$("modeDescription").textContent=freeDescription;
  $("modeBadge").textContent="Dev · preflight";
  $("ownerRouteDescription").textContent="Микрофон работает только на индикатор. Выход закрыт: исходная речь не проходит.";
  $("ownerGate").textContent="Выход в видеозвонок закрыт";
  $("paidLock").textContent=readiness?.paidReady?"AI выключен":"Платный Start заблокирован · AI не подключён";
  clearQueued();for(const c of controllers)c.abort();controllers.clear();inflight.clear();
  refreshButtons();stat("Разговор завершён");
  if(previous)try{await request(`/sessions/${previous.id}/end`,{});}
  catch{notice("Не удалось подтвердить завершение на сервере. Не начинайте новую встречу до проверки расхода.");}
}
$("meetingStart").addEventListener("click",startMeeting);
$("meetingEnd").addEventListener("click",()=>void endMeeting());
$("meetingConsent").addEventListener("change",refreshButtons);
$("refreshHistory").addEventListener("click",()=>void history());
$("pastMeetings").addEventListener("change",()=>{
  const select=$("pastMeetings");$("pastExport").disabled=!select.value;
  $("pastEnd").disabled=!select.value||select.selectedOptions[0]?.dataset.active!=="true";
});
$("pastExport").addEventListener("click",()=>{
  const id=$("pastMeetings").value;if(id)window.location.assign(`${BASE}/sessions/${id}/export`);
});
$("pastEnd").addEventListener("click",async()=>{
  const id=$("pastMeetings").value;
  if(id&&confirm("Завершить эту встречу? Неизвестный расход при этом не обнуляется.")){
    try{await request(`/sessions/${id}/end`,{});await history();}
    catch{notice("Не удалось завершить выбранную встречу.");}
  }
});
$("export").addEventListener("click",()=>{const id=$("export").dataset.meetingId;if(id)window.location.assign(`${BASE}/sessions/${id}/export`);});
document.addEventListener("meeting-audio-off",()=>void endMeeting());
document.addEventListener("meeting-audio-recheck",()=>{
  hideHint();
  clearQueued();++routeEpoch;++startEpoch;stopPlayers();
  for(const c of captures)c.reset();
});
document.addEventListener("meeting-pause",ev=>{
  paused=ev.detail;
  if(paused){hideHint();clearQueued("owner");++startEpoch;stopPlayers("owner");for(const c of captures)if(c.source===audioBuses()?.ownerSource)c.reset();}
  void Promise.resolve().then(()=>{if(meeting)stat(paused?"Пауза · мой выход закрыт":connectionHealthy?"Слушаю":"AI остановлен");});
});
window.addEventListener("pagehide",()=>void endMeeting());
void readinessCheck();
