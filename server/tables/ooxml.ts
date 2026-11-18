import { SaxesParser } from "saxes";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const ESC = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** ExcelJS 4.4 assumes unprefixed spreadsheet elements. Real OOXML can legally use x:.
 * Normalize by namespace URI with an XML parser, never by replacing user cell text. */
export function normalizeOoxml(bytes: Buffer): Buffer {
  const files = unzipSync(bytes);
  let changed = false;
  for (const name of Object.keys(files)) {
    if (!/\.xml$/i.test(name)) continue;
    const xml = strFromU8(files[name]);
    if (!new RegExp(`xmlns:[\\w]+=["']${MAIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`).test(xml)) continue;
    let out = '<?xml version="1.0" encoding="UTF-8"?>', root = true;
    const parser = new SaxesParser({ xmlns: true });
    const tagName = (n: { uri: string; local: string; name: string }) => n.uri === MAIN ? n.local : n.name;
    parser.on("opentag", node => {
      out += "<" + tagName(node);
      for (const a of Object.values(node.attributes)) {
        if (root && (a.name === "xmlns" || a.name === "xmlns:r")) continue;
        const key = a.uri === REL ? `r:${a.local}` : a.name;
        out += ` ${key}="${ESC(a.value)}"`;
      }
      if (root) { out += ` xmlns="${MAIN}" xmlns:r="${REL}"`; root = false; }
      out += ">";
    });
    parser.on("closetag", node => { out += `</${tagName(node)}>`; });
    parser.on("text", text => { out += ESC(text); });
    parser.on("cdata", text => { out += ESC(text); });
    parser.on("doctype", () => { throw new Error("TABLE_EXTERNAL_CONTENT"); });
    parser.write(xml).close();
    files[name] = strToU8(out); changed = true;
  }
  return changed ? Buffer.from(zipSync(files, { level: 1 })) : bytes;
}
