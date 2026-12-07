/** Facts reach the active voice, not just "file ready"; private links/JSON stay in chat. */
export function tableVoiceSummary(text: string) {
  return text.split("\nИсточники и строки:")[0].split("\n")
    .filter(line => !/^\s*(?:\[?Скачать|Download|https?:\/\/|sandbox:)/i.test(line))
    .join(" ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(?:https?:\/\/|sandbox:|\/api\/)\S+/g, "")
    .replace(/[*`#]/g, "").slice(0, 1100);
}
/** Source quotes and page details stay in chat, rather than a long repeated readout. */
export function documentVoiceSummary(text: string) {
  const lines = text.split("\n"), clean = (s: string) => s.split("; источник:")[0]
    .replace(/\s*\(стр\.\/лист \d+\)/g, "");
  const summary = lines.find(l => l.startsWith("Главное:") && !l.startsWith("Главное: не установлено"));
  const unknown = lines.filter(l => /^(?:Номер|Адреса|Суммы и валюты): не установлено/.test(l))
    .map(l => l.split(":")[0]).join(", ");
  const result = summary ? clean(summary) : lines.filter(l => /^(?:Номер|Адреса|Суммы и валюты):/.test(l)).map(clean).join(" ");
  return tableVoiceSummary(result || text).slice(0, 700) +
    (unknown ? ` Не прочитано в этом файле: ${unknown}. Не подставляй из памяти или прежних файлов.` : "");
}
