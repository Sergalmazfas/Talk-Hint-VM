import { useEffect, useRef, useState } from "react";
import {
  ArrowUp, ChevronLeft, Headphones, Mic, MicOff, MoreHorizontal,
  PhoneOff, Plus, Volume2, X,
} from "lucide-react";
import "./_group.css";

type Phase = "listening" | "idle" | "thinking" | "speaking" | "approval" | "working" | "error" | "ended";
type InitialView = Phase | "dark" | "large";
type Props = { initialPhase: InitialView };

const statusText: Record<Phase, string> = {
  listening: "Слушаю",
  idle: "Голосовой режим выключен",
  thinking: "Обдумываю",
  speaking: "Говорю",
  approval: "Жду вашего подтверждения",
  working: "Отдельное демо: ждём ответ Кати",
  error: "Связь прервалась",
  ended: "Голосовой режим завершён",
};

export function AgataScreen({ initialPhase }: Props) {
  const query = new URLSearchParams(window.location.search);
  const [phase, setPhase] = useState<Phase>(initialPhase === "dark" || initialPhase === "large" ? "approval" : initialPhase);
  const [muted, setMuted] = useState(initialPhase === "idle" || initialPhase === "ended" || initialPhase === "error");
  const [route, setRoute] = useState("Телефон");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [localMessages, setLocalMessages] = useState<string[]>([]);
  const [proposalValid, setProposalValid] = useState(initialPhase !== "working");
  const [receipt, setReceipt] = useState(initialPhase === "working");
  const [toast, setToast] = useState("");
  const avatarRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const assignmentRef = useRef<HTMLDivElement>(null);
  const activeVoice = phase === "listening" || phase === "thinking" || phase === "speaking" || phase === "approval" || phase === "working";
  const dark = query.get("theme") === "dark" || initialPhase === "dark" || initialPhase === "large";
  const large = query.get("large") === "1" || initialPhase === "large";
  const displayPhase = phase;
  useEffect(() => {
    const target = scrollRef.current?.querySelector<HTMLElement>(
      ["approval", "dark", "large"].includes(initialPhase) ? ".a-assignment" :
        initialPhase === "working" ? ".a-assignment-message" :
          initialPhase === "error" ? ".a-error-card" : "[data-no-initial-scroll]",
    );
    if (target) target.scrollIntoView({ block: "start", behavior: "instant" });
  }, [initialPhase, large]);

  const proposalVisible = displayPhase === "approval" || receipt || !proposalValid;
  const currentVoiceLabel = muted
    ? `${displayPhase === "listening" ? "Пауза" : statusText[displayPhase]} · микрофон выключен`
    : statusText[displayPhase];

  useEffect(() => {
    if (!sheetOpen) return;
    closeRef.current?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setSheetOpen(false);
        window.setTimeout(() => avatarRef.current?.focus(), 0);
        return;
      }
      if (event.key === "Tab") {
        const focusable = Array.from(sheetRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? []);
        if (!focusable.length) {
          event.preventDefault();
          closeRef.current?.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const current = document.activeElement;
        if (event.shiftKey && (current === first || !sheetRef.current?.contains(current))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (current === last || !sheetRef.current?.contains(current))) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [sheetOpen]);

  useEffect(() => {
    if (localMessages.length && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [localMessages.length]);

  function openSheet() { setSheetOpen(true); }
  function closeSheet() {
    setSheetOpen(false);
    window.setTimeout(() => avatarRef.current?.focus(), 0);
  }
  function showToast(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2600);
  }
  function hangUp() {
    setPhase("ended");
    setMuted(true);
    setMenuOpen(false);
    setSheetOpen(false);
  }
  function sendText() {
    if (!draft.trim()) return;
    setLocalMessages((messages) => [...messages, draft.trim()]);
    setDraft("");
  }
  function jumpToAssignment() {
    setSheetOpen(false);
    window.setTimeout(() => {
      assignmentRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      assignmentRef.current?.focus();
    }, 0);
  }
  function editProposal() {
    setProposalValid(false);
    setPhase("listening");
    setReceipt(false);
  }
  function declineProposal() {
    setProposalValid(false);
    setPhase("listening");
    setReceipt(false);
    showToast("Предложение отклонено. Действие не выполнено.");
  }
  function confirmDemo() {
    if (!proposalValid) return;
    setProposalValid(false);
    setReceipt(true);
    setPhase("working");
  }
  function startVoiceExplicitly() {
    setMuted(false);
    setPhase("listening");
    setReceipt(false);
    setProposalValid(true);
  }

  return (
    <main className={`agata-demo${dark ? " dark" : ""}${large ? " large" : ""}`}>
      <div className="a-shell">
        <header className="a-header">
          <button className="a-icon" aria-label="Назад в чат" onClick={() => showToast("Это демонстрация чата: переход назад не выполняется.")}><ChevronLeft size={21} /></button>
          <div className="a-head-title"><strong>Чат</strong><span>{currentVoiceLabel} · макет</span></div>
          <button ref={avatarRef} className="a-avatar" aria-label={`Агата: ${currentVoiceLabel}. Открыть статусы назначений`} aria-haspopup="dialog" onClick={openSheet}>
            <span className={`a-avatar-mark orb-${displayPhase}`} aria-hidden="true" />
          </button>
          {activeVoice
            ? <button className="a-hangup" aria-label="Завершить голосовой режим и остаться в чате" onClick={hangUp}><PhoneOff size={18} /></button>
            : <button className="a-icon" aria-label="Открыть меню чата" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}><MoreHorizontal size={21} /></button>}
          {menuOpen && <nav className="a-menu" aria-label="Меню чата">
            <button onClick={() => { setMenuOpen(false); showToast("История переписки — пример, без сохранения."); }}>Недавние сообщения</button>
            <button onClick={() => { setMenuOpen(false); showToast("Настройки здесь не подключены."); }}>Настройки чата</button>
          </nav>}
        </header>
        <div className="a-notice">Макет · данные примера · без подключений</div>

        <section className="a-rail" aria-label="Явные голосовые контролы">
          <div className="a-rail-control">
            <button type="button" aria-pressed={!muted && activeVoice} aria-label={muted ? "Включить микрофон в макете" : "Выключить микрофон"} onClick={() => {
              if (!activeVoice) { startVoiceExplicitly(); return; }
              setMuted((value) => !value);
            }}><span aria-hidden="true">{muted || !activeVoice ? <MicOff size={18} /> : <Mic size={18} />}</span></button>
            <div className="a-rail-label"><strong>{muted || !activeVoice ? "Микрофон выключен" : "Макет: микрофон включён"}</strong><span>{muted ? "Не слушаю" : currentVoiceLabel}</span></div>
          </div>
          <label className="a-rail-control">
            <span className="a-rail-label"><strong>Вывод звука</strong>
              <select className="a-route-select" aria-label="Симуляция маршрута вывода звука" value={route} onChange={(event) => setRoute(event.target.value)}>
                <option>Телефон</option><option>Наушники</option><option>Громкая связь</option>
              </select>
            </span>
            {route === "Наушники" ? <Headphones size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
          </label>
        </section>

        <section className="a-transcript" aria-label="Переписка, доступна для прокрутки" ref={scrollRef} tabIndex={0}>
          <div className="a-date">Демо-план · 29 ноября 2026</div>
          <article className="a-turn user"><div className="a-bubble">Что у меня завтра?</div></article>
          <article className="a-turn assistant">
            <span className="a-avatar-small" aria-hidden="true">A</span>
            <div><div className="a-bubble">Утром — личное событие в календаре, в 10:00. После обеда — рабочий блок, 14:00–15:00.</div>
              <div className="a-source">Источники: календарь и рабочий слот · данные примера</div>
            </div>
          </article>
          <article className="a-turn assistant">
            <span className="a-avatar-small" aria-hidden="true">A</span>
            <div className="a-bubble">Могу предложить напоминание об утреннем событии. Ничего не добавлено.</div>
          </article>
          {proposalVisible && <article className="a-turn user"><div className="a-bubble">Да, напомни мне об этом событии утром.</div></article>}

          {activeVoice && <div className="a-voice-status" role="status" aria-live="polite">
            <span className="a-status-mark" aria-hidden="true" />
            <div className="a-status-copy"><strong>{currentVoiceLabel}</strong>
              <span>{muted ? "Микрофон выключен — речь не поступает." : displayPhase === "speaking" ? "Чат остаётся доступен для чтения." : displayPhase === "thinking" ? "Можно продолжать читать переписку." : "Это текстовый статус, не индикатор реальной записи."}</span>
            </div>
            {displayPhase === "listening" && !muted && <span className="a-wave" aria-hidden="true"><i /><i /><i /><i /><i /><i /></span>}
          </div>}

          {proposalVisible && <div className="a-assignment" aria-label="Предложение действия из примера">
            <div className="a-assignment-top"><strong>Предложение · пример</strong><span className="a-demo-tag">Только макет</span></div>
            <p>Добавить напоминание: «Проверить личное событие в календаре» — 29 ноября 2026, 08:30 (Europe/Moscow, пример).</p>
            {displayPhase === "approval" && !receipt && proposalValid && <div className="a-assignment-actions">
              <button className="a-button primary" onClick={confirmDemo}>Да, подтвердить в демо</button>
              <button className="a-button" onClick={editProposal}>Изменить</button>
              <button className="a-button" onClick={declineProposal}>Нет</button>
            </div>}
            {receipt && <div className="a-receipt" role="status">Демо-квитанция: подтверждение показано в интерфейсе. Реальное напоминание не создано.</div>}
            {displayPhase === "working" && !receipt && <div className="a-meta">Ожидает действия пользователя; никакое действие не запущено.</div>}
            {!proposalValid && !receipt && <div className="a-meta">Предложение устарело. Новый шаг возможен только после явного запроса.</div>}
          </div>}

          <div className="a-assignment a-assignment-message" id="assignment-message" ref={assignmentRef} tabIndex={-1} aria-label="Отдельное демо-назначение">
            <div className="a-assignment-top"><strong>Отдельное назначение</strong><span className="a-demo-tag">Демо</span></div>
            <p>Катя уточняет время в салоне.</p>
            <div className="a-meta">Результат ещё не получен. Это не голосовая сессия Агаты; реальный звонок не выполняется.</div>
          </div>
          {localMessages.map((message, index) => <article className="a-turn user" key={`${index}-${message}`}><div className="a-bubble">{message}</div></article>)}
          {displayPhase === "error" && <div className="a-error-card" role="alert">
            <strong>Не удалось подтвердить состояние связи</strong>
            <p>Неизвестно, завершилось ли действие. Назначение автоматически не повторяется. Вернуть голос можно только вручную.</p>
            <button className="a-button" onClick={startVoiceExplicitly}>Явно восстановить голос</button>
          </div>}
          {displayPhase === "ended" && <div className="a-task-line">Сеанс остановлен. Микрофон выключен; переписка на месте.</div>}
          {displayPhase === "idle" && <div className="a-task-line">Голос не слушает. Нажмите кнопку микрофона в строке управления, чтобы показать активный режим макета.</div>}
          {displayPhase === "listening" && muted && <div className="a-task-line">Микрофон выключен. Нажмите «Включить микрофон», чтобы явно продолжить.</div>}
        </section>

        <div className="a-composer-wrap">
          <div className="a-composer">
            <button className="a-compose-button" aria-label="Дополнительные действия (пример)" onClick={() => showToast("Вложения не подключены в макете.")}><Plus size={21} /></button>
            <textarea aria-label="Написать сообщение" placeholder="Написать сообщение…" rows={1} value={draft} onChange={(event) => {
              setDraft(event.target.value);
              if (displayPhase === "approval" && proposalValid) { setProposalValid(false); setReceipt(false); }
            }} />
            <button className="a-compose-button" aria-label={activeVoice ? "Диктовка отключена: голосовой режим уже активен" : "Диктовка недоступна в макете"} aria-describedby="dictation-note" disabled><Mic size={19} /></button>
            <button className="a-compose-button send" aria-label="Добавить сообщение в демо" onClick={sendText} disabled={!draft.trim()}><ArrowUp size={19} /></button>
          </div>
          <div id="dictation-note" className={`a-composer-note${activeVoice ? " warning" : ""}`}>
            {activeVoice ? "Письмо можно набрать, но диктовка выключена, чтобы не конкурировать с голосовым режимом." : "Текстовый ввод — только локальная демонстрация. Ничего не отправляется."}
          </div>
        </div>

        {sheetOpen && <div className="a-task-sheet-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeSheet(); }}>
            <section ref={sheetRef} className="a-task-sheet" role="dialog" aria-modal="true" aria-labelledby="task-sheet-title" aria-describedby="task-sheet-description">
            <div className="a-sheet-head"><div><h2 id="task-sheet-title">Назначения Агаты</h2><p id="task-sheet-description">Состояния примера. Открытие аватара не начинает новую сессию и не включает микрофон.</p></div>
              <button ref={closeRef} className="a-sheet-close" aria-label="Закрыть статусы назначений" onClick={closeSheet}><X size={19} /></button>
            </div>
            <div className="a-task-row"><span>Сейчас</span><div><strong>Ответить: «Что у меня завтра?»</strong><small>Только демонстрация календаря и рабочего слота</small></div><span className="a-state-chip">Активно</span></div>
            <div className="a-task-row"><span>{receipt ? "Демо" : proposalValid && displayPhase === "approval" ? "Ожидает" : "Статус"}</span><div><strong>Напоминание о событии</strong><small>{receipt ? "Демо-квитанция показана; реальное напоминание не создано." : !proposalValid ? "Предложение изменено или отклонено; прежний ответ недействителен." : displayPhase === "approval" ? "29 ноября 2026, 08:30 (Europe/Moscow) · ждёт явного «Да»" : "Пока не запрошено; действие не подключено."}</small></div><span className={`a-state-chip ${receipt ? "done" : proposalValid && displayPhase === "approval" ? "wait" : ""}`}>{receipt ? "Демо" : !proposalValid ? "Снято" : displayPhase === "approval" ? "Ожидает" : "Не запрошено"}</span></div>
            <div className="a-task-row"><span>Ожидает</span><div><strong>Катя уточняет время в салоне</strong><small>Отдельное назначение · результат ещё не получен · звонок не выполняется</small></div><span className="a-state-chip wait">В работе</span></div>
            <div className="a-task-row"><span>Готово</span><div><strong>Прочитать пример календаря</strong><small>Демонстрационный обзор личного события и рабочего слота</small></div><span className="a-state-chip done">Готово</span></div>
            <button className="a-button" onClick={jumpToAssignment}>Показать назначение в чате</button>
            <div className="a-sheet-foot">В будущей версии выход из приложения или его сворачивание должен явно сообщать о состоянии микрофона. Здесь нет фоновой записи.</div>
          </section>
        </div>}
        {toast && <div className="a-toast" role="status" aria-live="polite">{toast}</div>}
        <span className="a-focus-sentinel" aria-hidden="true" />
      </div>
    </main>
  );
}

export default AgataScreen;
