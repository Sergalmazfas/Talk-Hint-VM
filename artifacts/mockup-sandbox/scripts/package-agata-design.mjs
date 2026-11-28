// Build the self-contained review and stage manifest from explicitly safe inputs.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const root = path.resolve(new URL("../../../", import.meta.url).pathname);
const output = path.join(root, "generated-artifacts/agata-compact-design");
await fs.mkdir(output, { recursive: true });
const checks = JSON.parse(await fs.readFile(path.join(output, "browser-checks.json"), "utf8"));
if (checks.failed || checks.passed !== 68) throw new Error("Require 68 successful design-only browser checks");
const figures = [];
for (const [group, label] of [["agata-inline", "A · Всё в шапке"], ["agata-controls", "B · Явные голосовые контролы"]]) {
  for (const [view, description] of [["Conversation", "Светлая тема"], ["Dark", "Тёмная тема"], ["Large-narrow", "Крупный текст · 320 px"]]) {
    const bytes = await fs.readFile(path.join(output, `${group}-${view}.jpg`));
    figures.push(`<figure style="margin:0"><img style="display:block;width:100%;max-width:390px;height:auto;border:1px solid var(--line);border-radius:16px" alt="${label}: ${description}, веб-макет" src="data:image/jpeg;base64,${bytes.toString("base64")}"><figcaption>${label}<br>${description}</figcaption></figure>`);
  }
}
const source = await fs.readFile(path.join(root, "docs/agata-compact-design-review.html"), "utf8");
const gallery = `<section id="snapshots"><h2>Снимки макетов</h2><p>Статичные примеры. Интерактивные состояния открываются в карточке Canvas в чате. На iPhone изображения идут друг под другом; это макеты, не установленное приложение.</p><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,270px),1fr));gap:20px">${figures.join("")}</div></section>`;
await fs.writeFile(path.join(output, "review.html"), source.replace('<section id="choice">', `${gallery}<section id="choice">`));
const inputs = [
  "docs/agata-compact-design-review.html", "docs/agata-muse-research.html",
  "ios/TalkHint/Chat/ChatScreenAppearance.swift", "ios/TalkHint/Chat/ChatViewController.swift",
  "ios/TalkHint/Chat/ChatAgataViewController.swift", "ios/TalkHint/Chat/ChatAgataSession.swift",
  "server/chat/agata/bridge.ts", "server/chat/provider.ts", "server/chat/agata/wsTrace.ts",
  "docs/agata-voice-lab-progress.md",
];
for (const group of ["agata-inline", "agata-controls"]) {
  const folder = `artifacts/mockup-sandbox/src/components/mockups/${group}`;
  for (const name of await fs.readdir(path.join(root, folder))) inputs.push(`${folder}/${name}`);
}
for (const name of ["verify-agata-design.mjs", "package-agata-design.mjs"])
  inputs.push(`artifacts/mockup-sandbox/scripts/${name}`);
const manifest = [];
for (const file of inputs) {
  const bytes = await fs.readFile(path.join(root, file));
  manifest.push({ file, bytes: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") });
}
await fs.writeFile(path.join(output, "source-manifest.json"), JSON.stringify({
  scope: "Canvas mockups and docs only, no app integration or paid calls",
  limitations: ["UIKit cannot render in a web iframe; source-grounded adaptation, not exact native extraction", "Native iOS 15/Dynamic Type/VoiceOver/installation and live audio unverified", "Production document read unavailable: authenticated user required; passport and competitor registry unchanged"],
  files: manifest,
}, null, 2));
console.log("Generated self-contained review.html and source-manifest.json");
