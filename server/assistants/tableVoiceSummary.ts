/** Facts reach the active voice, not just "file ready"; private links/JSON stay in chat. */
export function tableVoiceSummary(text: string) {
  return text.split("\nИсточники и строки:")[0].split("\n")
    .filter(line => !/^\s*(?:\[?Скачать|Download|https?:\/\/|sandbox:)/i.test(line))
    .join(" ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(?:https?:\/\/|sandbox:|\/api\/)\S+/g, "")
    .replace(/[*`#]/g, "").slice(0, 1100);
}
