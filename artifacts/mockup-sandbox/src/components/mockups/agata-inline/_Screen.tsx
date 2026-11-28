import { useEffect, useRef, useState } from "react";
import {
  ArrowUp, AudioLines, Check, ChevronDown, ChevronLeft, CircleHelp,
  Ellipsis, Mic, MicOff, PhoneOff, Plus, Route, Volume2, X,
} from "lucide-react";
import "./_group.css";

export type VoicePhase = "idle" | "listening" | "thinking" | "speaking" | "approval" | "working" | "error" | "ended";
type Props = { initialPhase: VoicePhase; dark?: boolean; large?: boolean; baseline?: boolean };

const phaseNames: Record<VoicePhase, string> = {
  idle: "Голос не активен",
  listening: "Слушаю",
  thinking: "Обдумываю ответ",
  speaking: "Говорю",
  approval: "Жду вашего подтверждения",
  working: "Выполняю в демо",
  error: "Не удалось уточнить результат",
  ended: "Голосовой режим завершён",
};

const statusCopy: Record<VoicePhase, string> = {
  idle: "Микрофон выключен",
  listening: "Слушаю ваш голос",
  thinking: "Готовлю ответ",
  speaking: "Озвучиваю ответ",
  approval: "Ничего не выполнено",
  working: "Демо-сценарий, не реальное действие",
  error: "Неизвестно, успело ли действие выполниться",
  ended: "Микрофон выключен",
};

function isVoiceActive(phase: VoicePhase) {
  return ["listening", "thinking", "speaking", "approval", "working"].includes(phase);
}

export function Screen({ initialPhase, dark = false, large = false, baseline = false }: Props) {
  const params = new URLSearchParams(window.location.search);
  const useDark = dark || params.get("theme") === "dark";
  const useLarge = large || params.get("large") === "1";
  const [phase, setPhase] = useState<VoicePhase>(initialPhase);
  const [muted, setMuted] = useState(initialPhase === "idle" || initialPhase === "ended" || initialPhase === "error");
  const [route, setRoute] = useState("Динамик телефона");
  const [routeOpen, setRouteOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sent, setSent] = useState(false);
  const [sentMessage, setSentMessage] = useState("");
  const [receipt, setReceipt] = useState(false);
  const [toast, setToast] = useState("");
  const [proposalCurrent, setProposalCurrent] = useState(true);
  const sheetRef = useRef<HTMLDivElement>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const katyaRef = useRef<HTMLDivElement>(null);
  const active = isVoiceActive(phase);

  useEffect(() => {
    const target = scrollRef.current?.querySelector<HTMLElement>(
      initialPhase === "approval" ? ".ag-proposal" :
        initialPhase === "working" ? ".ag-cat-example" :
          initialPhase === "error" ? ".ag-error-inline" :
            initialPhase === "ended" ? ".ag-ended-note" : "[data-no-initial-scroll]",
    );
    if (target) target.scrollIntoView({ block: "start" });
  }, [initialPhase, useLarge]);

  useEffect(() => {
    if (!sheetOpen) return;
    const first = sheetRef.current?.querySelector<HTMLElement>("button:not([disabled])");
    (first ?? sheetRef.current)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeSheet();
      if (event.key === "Tab" && sheetRef.current) {
        const items = Array.from(sheetRef.current.querySelectorAll<HTMLElement>("button:not([disabled])"));
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        const inside = sheetRef.current.contains(document.activeElement);
        if (!inside) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
        else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sheetOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const first = menuRef.current?.querySelector<HTMLElement>("button:not([disabled])");
    first?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
      if (event.key === "Tab" && menuRef.current) {
        const items = Array.from(menuRef.current.querySelectorAll<HTMLElement>("button:not([disabled])"));
        if (!items.length) return;
        const firstItem = items[0], lastItem = items[items.length - 1];
        const inside = menuRef.current.contains(document.activeElement);
        if (!inside) { event.preventDefault(); (event.shiftKey ? lastItem : firstItem).focus(); }
        else if (event.shiftKey && document.activeElement === firstItem) { event.preventDefault(); lastItem.focus(); }
        else if (!event.shiftKey && document.activeElement === lastItem) { event.preventDefault(); firstItem.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  function closeSheet() {
    setSheetOpen(false);
    window.setTimeout(() => avatarRef.current?.focus(), 0);
  }
  function closeMenu() {
    setMenuOpen(false);
    window.setTimeout(() => menuTriggerRef.current?.focus(), 0);
  }
  function changePhase(next: VoicePhase) {
    setPhase(next);
    if (next === "error" || next === "ended" || next === "idle") setRouteOpen(false);
    if (next === "ended" || next === "idle" || next === "error") setMuted(true);
    else if (next === "listening") setMuted(false);
  }
  function jumpToKatya() {
    setSheetOpen(false);
    window.setTimeout(() => {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      katyaRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
      katyaRef.current?.focus({ preventScroll: true });
    }, 0);
  }
  function endVoice() {
    changePhase("ended");
    setRouteOpen(false);
    setToast("Голос завершён. Переписка осталась на месте.");
  }
  function editProposal() {
    setProposalCurrent(false);
    setDraft("Добавь напоминание на завтра утром");
    setPhase("listening");
    setToast("Предложение сброшено. Уточните запрос текстом.");
  }
  function declineProposal() {
    setProposalCurrent(false);
    setPhase("listening");
    setToast("Предложение отклонено и больше не действует.");
  }
  function approveProposal() {
    if (!proposalCurrent) return;
    setProposalCurrent(false);
    setReceipt(true);
    setPhase("ended");
    setMuted(true);
  }
  function sendText() {
    if (!draft.trim()) return;
    setSentMessage(draft.trim());
    setSent(true);
    setDraft("");
    if (active) setToast("Черновик добавлен в макет; во время голоса отправка не выполняется.");
    else setToast("Сообщение сохранено только в этом макете.");
  }

  const phaseLabel = phaseNames[phase];

  return (
    <main className={`agata ${useDark ? "is-dark" : ""} ${useLarge ? "is-large" : ""}`} data-baseline={baseline || undefined}>
      <header className="ag-header">
        <button className="ag-icon ag-back" aria-label="Назад" onClick={() => setToast("Навигация остаётся в демонстрационном чате.")}><ChevronLeft /></button>
        <div className="ag-title"><AudioLines size={17} aria-hidden="true" /><span>Чат</span></div>
        <div className="ag-header-actions">
          <button ref={avatarRef} className={`ag-avatar phase-${phase}`} aria-label={`Статус поручений Агаты. ${phaseLabel}`} onClick={() => setSheetOpen(true)}>
            <AudioLines size={17} aria-hidden="true" />
          </button>
          {active
            ? <button className="ag-hangup" aria-label="Завершить голосовой режим" onClick={endVoice}><PhoneOff aria-hidden="true" /></button>
            : <button ref={menuTriggerRef} className="ag-icon" aria-label="Меню чата" onClick={() => setMenuOpen(true)}><Ellipsis /></button>}
        </div>
      {active && <section className={`ag-voicebar ${phase === "error" ? "is-error" : ""}`} aria-label="Управление голосом">
        <div className="ag-live-state">
          <span className={`ag-state-mark ${phase}`} aria-hidden="true" />
          <span><strong>{phaseLabel}</strong><small>{muted ? "Микрофон выключен" : statusCopy[phase]}</small></span>
        </div>
        {phase === "error" ? <span className="ag-audio-stopped">Микрофон и звук остановлены</span> : <div className="ag-live-controls">
          <button className={`ag-mini-control ${muted ? "is-muted" : ""}`} aria-label={muted ? "Включить микрофон" : "Выключить микрофон"} onClick={() => setMuted((value) => !value)}>
            {muted ? <MicOff /> : <Mic />}<span>{muted ? "Вкл. микрофон" : "Выключить"}</span>
          </button>
          <button className="ag-mini-control" aria-label="Выбрать вывод звука" onClick={() => setRouteOpen((value) => !value)}>
            <Volume2 /><span>Звук</span><ChevronDown className="ag-down" />
          </button>
        </div>}
        {routeOpen && <div className="ag-route-menu" role="group" aria-label="Маршрут звука, демонстрация">
          {["Динамик телефона", "Наушники"].map((item) => <button key={item} onClick={() => { setRoute(item); setRouteOpen(false); setToast(`Демо-маршрут: ${item}`); }}>
            <span>{item}</span>{route === item && <Check size={16} />}
          </button>)}
          <small>Выбор только для макета</small>
        </div>}
      </section>}
      </header>

      {!active && <div className="ag-thread-heading">
        <div><span className="ag-eyebrow">ЛИЧНАЯ ПЕРЕПИСКА</span><h1>Что у меня завтра?</h1></div>
      </div>}
      <div className="ag-demo-note"><span className="ag-note-dot" />Макет · данные примера · без подключений</div>

      <section ref={scrollRef} className="ag-messages" aria-label="Сообщения">
        <div className="ag-date">29 ноября 2026 · Europe/Moscow · данные примера</div>
        <article className="ag-message user"><p>Что у меня завтра?</p><time>09:41</time></article>
        <article className="ag-message assistant">
          <p>В примере календаря на 29 ноября утром — приём у врача в 10:30. Во второй половине дня — рабочий слот с командой в 15:00.</p>
          <div className="ag-source"><span>Личный календарь</span><span>Рабочий календарь</span><i>Данные примера</i></div>
          <time>09:41</time>
        </article>
        <article className="ag-message user"><p>Напомни об этом завтра в 9</p><time>09:42</time></article>
        <article className="ag-message assistant"><p>Предлагаю напоминание на 29 ноября 2026 года, 09:00 (Europe/Moscow). Пока ничего не добавлено.</p><time>09:42</time></article>
        {phase === "approval" && <article className="ag-proposal" aria-label="Предложение действия">
          <div className="ag-proposal-kicker"><span>ПРЕДЛОЖЕНИЕ · ДЕМО</span><span>{proposalCurrent ? "ОЖИДАЕТ ВАС" : "СБРОШЕНО"}</span></div>
          <h2>Добавить напоминание?</h2>
          <p className="ag-action-quote">«Напомнить 29 ноября 2026 года в 09:00 (Europe/Moscow): подготовиться к приёму у врача»</p>
          <p className="ag-proposal-note">Это точный текст предполагаемого действия. Ничего не произойдёт без вашего текущего подтверждения.</p>
          <div className="ag-proposal-actions">
            <button className="ag-yes" disabled={!proposalCurrent} onClick={approveProposal}>Да, в демо</button>
            <button onClick={editProposal}>Изменить</button>
            <button onClick={declineProposal}>Нет</button>
          </div>
        </article>}
        {receipt && <article className="ag-receipt"><Check size={17} /><div><strong>Демо-квитанция</strong><p>В реальном календаре напоминание не создано.</p></div></article>}
        {sent && <article className="ag-message user"><p>{sentMessage}</p><time>сейчас</time></article>}
        {phase === "working" && <article className="ag-message assistant"><p>Демо-поручение: Катя, уточняю время в салоне. Результат ещё не получен. Звонок не выполняется.</p><button className="ag-jump-task" onClick={jumpToKatya}>К поручению</button><time>сейчас</time></article>}
        {phase === "error" && <article className="ag-error-inline" role="alert">
          <CircleHelp size={18} /><div><strong>Результат неизвестен</strong><p>Не удалось получить подтверждение. Не запускаю поручение повторно.</p><button onClick={() => changePhase("ended")}>Вернуться в чат</button><button onClick={() => changePhase("listening")}>Явно восстановить голос</button></div>
        </article>}
        {phase === "ended" && <p className="ag-ended-note">Голос выключен. Можно продолжить читать или написать сообщение.</p>}
        <div className="ag-cat-example" ref={katyaRef} tabIndex={-1}><span>ДРУГОЕ ПОРУЧЕНИЕ · ПРИМЕР</span><p>Катя уточняет время в салоне</p><small>Отдельно подтверждено · звонок не запускался и не относится к голосу Агаты</small></div>
      </section>

      <footer className="ag-compose-area">
        {active && <div className="ag-dictation-warning"><MicOff size={14} /> Диктовка отдельно выключена, пока активен голосовой диалог.</div>}
        {!active && phase === "idle" && <button className="ag-start-voice" onClick={() => changePhase("listening")}><span className="ag-orb"><AudioLines size={20} /></span><span><strong>Начать голосовой диалог</strong><small>Чат останется видимым</small></span></button>}
        {phase === "ended" && <button className="ag-start-voice" onClick={() => changePhase("listening")}><span className="ag-orb"><AudioLines size={20} /></span><span><strong>Явно восстановить голос</strong><small>Микрофон сейчас выключен</small></span></button>}
        <div className={`ag-composer ${active ? "voice-active" : ""}`}>
          <button className="ag-compose-icon" aria-label="Добавить вложение" onClick={() => setToast("Вложения недоступны в макете.")}><Plus /></button>
          <textarea value={draft} onChange={(event) => { setDraft(event.target.value); if (phase === "approval") setProposalCurrent(false); }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); sendText(); } }} placeholder={active ? "Написать в чат…" : "Сообщение…"} aria-label="Текст сообщения" rows={1} />
          <button className="ag-compose-icon" aria-label={active ? "Диктовка недоступна во время голосового диалога" : "Начать диктовку"} aria-disabled={active} disabled={active} onClick={() => setToast("Диктовка является отдельной функцией макета.")}><Mic /></button>
          <button className="ag-send" aria-label="Добавить сообщение в макет" onClick={sendText}><ArrowUp /></button>
        </div>
        <div className="ag-compose-foot"><span>Набранный текст можно редактировать</span><button onClick={() => setToast(`Вывод звука: ${route} · только демо`)}><Route size={13} />{route}</button></div>
      </footer>

      {sheetOpen && <div className="ag-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) closeSheet(); }}>
        <section ref={sheetRef} className="ag-assignment-sheet" role="dialog" aria-modal="true" aria-labelledby="ag-sheet-title">
          <div className="ag-sheet-head"><div><span className="ag-eyebrow">АГАТА · СТАТУС</span><h2 id="ag-sheet-title">Поручения</h2></div><button className="ag-icon" aria-label="Закрыть статус поручений" onClick={closeSheet}><X /></button></div>
          <p className="ag-sheet-description">Компактная сводка примеров. Здесь нет запуска задач и скрытого микрофона.</p>
          {active && phase !== "error" && <div className="ag-task-row"><span className="ag-task-state now">СЕЙЧАС</span><div><strong>{phaseLabel}</strong><small>{muted ? "Микрофон выключен" : "Голосовой диалог в этом макете"}</small></div></div>}
          {!receipt && phase === "approval" && proposalCurrent && <div className="ag-task-row"><span className="ag-task-state waiting">ОЖИДАЕТ</span><div><strong>Напоминание о приёме</strong><small>Точный текст предложен; ждёт текущего «Да»</small></div></div>}
          {receipt && <div className="ag-task-row"><span className="ag-task-state done">ГОТОВО</span><div><strong>Демо-подтверждение</strong><small>Реальное напоминание не создавалось</small></div></div>}
          <div className="ag-task-row"><span className={phase === "working" ? "ag-task-state now" : "ag-task-state waiting"}>{phase === "working" ? "СЕЙЧАС" : "ОЖИДАЕТ"}</span><div><strong>Катя уточняет время в салоне</strong><small>Отдельное подтверждённое демо-поручение; реальный звонок не выполняется.</small></div></div>
          <div className="ag-task-row"><span className="ag-task-state done">ГОТОВО</span><div><strong>Сводка календаря показана</strong><small>Демо-пример без изменений в реальных календарях</small></div></div>
          <p className="ag-sheet-foot">Закрытие окна не завершает активный голос. Для этого используйте красную кнопку завершения.</p>
          <button className="ag-sheet-link" onClick={jumpToKatya}>Показать поручение в переписке</button>
          <button className="ag-sheet-done" onClick={closeSheet}>Готово</button>
        </section>
      </div>}
      {menuOpen && <div className="ag-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) closeMenu(); }}>
        <section ref={menuRef} className="ag-menu-sheet" role="dialog" aria-modal="true" aria-label="Меню чата">
          <div className="ag-sheet-head"><h2>Меню чата</h2><button className="ag-icon" aria-label="Закрыть меню" onClick={closeMenu}><X /></button></div>
          <button onClick={() => { closeMenu(); setToast("Это демонстрационный чат."); }}>О переписке</button>
          <button onClick={() => { closeMenu(); setToast("Настройки в этом макете не подключены."); }}>Настройки</button>
        </section>
      </div>}
      {toast && <div className="ag-toast" role="status"><span>{toast}</span><button aria-label="Закрыть сообщение" onClick={() => setToast("")}><X size={15} /></button></div>}
      {baseline && <aside className="ag-baseline-stamp">Исходник UIKit; схема, не рендер iOS</aside>}
    </main>
  );
}

export default Screen;
