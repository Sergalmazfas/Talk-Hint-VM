import React, { useCallback, useEffect, useState } from "react";
import { AGATA_LIVE_BASE, type LiveSessionReport, type LiveVariant } from "../../../../shared/agataVoiceLive";

type Entry = {id:string;variant:LiveVariant;state:string;committedUsd:number;createdAt:string};
export default function ReportHistory({refreshKey,onDownload}:{
  refreshKey:string;onDownload:(report:LiveSessionReport)=>void;
}) {
  const [items,setItems]=useState<Entry[]>([]), [cursor,setCursor]=useState<string|null>(null);
  const [error,setError]=useState(""), [busy,setBusy]=useState(false);
  const load=useCallback(async (before?:string) => {
    setBusy(true);setError("");
    try {
      const r=await fetch(`${AGATA_LIVE_BASE}/reports${before?`?before=${encodeURIComponent(before)}`:""}`,{credentials:"include"});
      if(!r.ok)throw Error("Не удалось загрузить отчёты. Можно повторить.");
      const body=await r.json();
      setItems(prev=>before?[...prev,...(body.sessions??[])]:body.sessions??[]);setCursor(body.nextCursor??null);
    }catch(e){setError(e instanceof Error?e.message:"Ошибка загрузки");}finally{setBusy(false);}
  },[]);
  useEffect(()=>{void load();},[load,refreshKey]);
  const download=async(id:string)=>{
    setBusy(true);setError("");
    try{
      const r=await fetch(`${AGATA_LIVE_BASE}/sessions/${encodeURIComponent(id)}`,{credentials:"include"});
      if(!r.ok)throw Error("Не удалось скачать отчёт. Можно повторить.");
      onDownload(await r.json());
    }catch(e){setError(e instanceof Error?e.message:"Ошибка скачивания");}finally{setBusy(false);}
  };
  return <section className="al-card" aria-label="История проб и JSON" style={{marginTop:20}}>
    <div className="al-card-head"><div><h2>Предыдущие пробы · JSON</h2>
      <p>Можно запускать A/B повторно и скачивать прежние отчёты после перезагрузки. Без аудиозаписи и текста разговора.</p></div>
      <button className="al-button small" disabled={busy} onClick={()=>void load()}>Обновить список</button></div>
    <div className="al-card-content">
      {error&&<p role="alert">{error}</p>}
      {!items.length&&<p>{busy?"Загружаем…":"Пока нет проб."}</p>}
      {items.map(item=><div key={item.id} className="al-baseline" style={{marginBottom:8}}>
        <span>{new Date(item.createdAt).toLocaleString()} · {item.variant} · {item.state} · учтено/резерв ${item.committedUsd.toFixed(2)}</span>
        <button className="al-button small" disabled={busy} onClick={()=>void download(item.id)}>Скачать JSON</button>
      </div>)}
      {cursor&&<button className="al-button" disabled={busy} onClick={()=>void load(cursor)}>Показать ещё</button>}
    </div>
  </section>;
}
