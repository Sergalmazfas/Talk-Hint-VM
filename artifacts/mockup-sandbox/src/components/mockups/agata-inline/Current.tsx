import { AudioLines, ChevronLeft, Ellipsis, MessageCircle } from "lucide-react";
import "./_group.css";

export function Current() {
  return (
    <main className="agata" data-baseline="true">
      <header className="ag-header"><button className="ag-icon ag-back" aria-label="Назад"><ChevronLeft /></button><div className="ag-title"><AudioLines size={17} />Чат</div><button className="ag-icon" aria-label="Меню чата"><Ellipsis /></button></header>
      <div className="ag-thread-heading"><div><span className="ag-eyebrow">НАТИВНЫЙ ИСХОДНИК · СХЕМА</span><h1>Структура диалога</h1></div></div>
      <div className="ag-demo-note"><span className="ag-note-dot" />Исходник UIKit; схема, не рендер iOS</div>
      <div className="ag-messages">
        <section className="ag-current-diagram">
          <span className="ag-current-tag">СЕЙЧАС · ЧАТ</span>
          <div className="ag-current-header"><span><ChevronLeft /></span><strong>Чат</strong><span><Ellipsis /></span></div>
          <div className="ag-current-bubbles"><span>Сообщения</span><span>Пузырь сообщения</span></div>
          <div className="ag-current-composer"><span>＋</span><span>Сообщение…</span><span>Микрофон</span><b>↑</b></div>
          <p>Шапка · прокручиваемые сообщения · скруглённый композер</p>
        </section>
        <div className="ag-current-transition"><span />Переход к отдельному экрану Agata</div>
        <section className="ag-current-diagram voice">
          <span className="ag-current-tag">СЕЙЧАС · AGATA CONTROLLER</span>
          <div className="ag-current-orb"><AudioLines size={23} /></div>
          <strong>Статус · последняя реплика</strong>
          <div className="ag-current-plan">Карточка плана · кнопка подтверждения</div>
          <div className="ag-current-stop">Остановить</div>
          <p>UIKit задаёт fullScreen presentation; orb — около 24% высоты экрана.</p>
        </section>
        <div className="ag-current-disclaimer"><MessageCircle size={16} />Схематичная веб-адаптация структуры по исходному коду. Не точный скриншот нативного экрана и не описание нового режима.</div>
      </div>
    </main>
  );
}
export default Current;
