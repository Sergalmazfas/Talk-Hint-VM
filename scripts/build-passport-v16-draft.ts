/** Offline draft only. The canonical document is never written. */
import { readFile, writeFile } from "node:fs/promises";
import { readProductBook, productBookText } from "../shared/productBook";
import { createHash } from "node:crypto";

const dir = "generated-artifacts/passport-v16-2026-11-23";
const beforeText = await readFile(`${dir}/passport-before.md`, "utf8");
const original = readProductBook({ id: "DOC-TALKHINT-PRODUCT-PASSPORT", text: beforeText } as any);
if (!original || original.version !== 15) throw Error("PASSPORT_SOURCE_NOT_V15");
const audit = JSON.parse(await readFile(`${dir}/production-dev-evidence.json`, "utf8"));
const snapshot = JSON.parse(await readFile(`${dir}/evidence/production-build.json`, "utf8"));
if (snapshot.body.commit !== audit.source.publishedCommit || snapshot.http !== 200) throw Error("BUILD_CHANGED");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const draft = structuredClone(original);
draft.version = 16;
draft.updatedAt = "2026-11-23";
draft.snapshotDate = "2026-11-23";
draft.status = "ЧЕРНОВИК для решения владельца — НЕ записан и НЕ принят";
draft.current = `На 23.11.2026 production /api/build: ${snapshot.body.commit}. Код и фактически включённое по этим источникам разделены в приложении. Решение владельца: Copilot заморожен. Разбор 679/8 слов/682 есть в Dev, а не доказан в production. Канонический паспорт v15 сохранён без изменений.`;
draft.nextStage = "Проверка владельцем этого черновика; затем отдельно авторизованная read-only сверка production diff и один Publish владельцем для 679/8 слов/682. В последующем — первые три реальных звонка Кати. Письма и new-country отдельно разрешаются владельцем.";
draft.previousPassport = beforeText;
const changes: Record<string, string> = {};
for (const row of audit.directions) {
  let f = draft.features.find(f => f.id === row.id || row.id === "chatterbox" && f.id === "chat");
  if (!f) {
    const base = draft.features.find(f => f.id === "chat");
    if (!base) throw Error("CHAT_FEATURE_MISSING");
    f = structuredClone(base);
    f.id = row.id; f.name = row.name;
    f.behavior = `Пользовательский режим ${row.name}; это новая секция ЧЕРНОВИКА, не утверждённое обещание.`;
    f.next = "Оценка владельцем; без автоматического включения.";
    f.implementation = "Сверять с указанными production-исходниками; наличие кода не равно активации.";
    f.availability = "Не подтверждена на конкретном устройстве владельца.";
    f.errors = "Нет данных о частоте ошибок.";
    f.limitations = "Нет данных о полноценной живой доступности.";
    f.dependencies = "Конкретная сборка/сервер/флаг требуют проверки.";
    f.requests = "Нет данных.";
    f.responsible = "Не назначено этим черновиком.";
    f.receiver = "Владелец принимает отдельным решением.";
    f.resources = "Данные этого снимка и исходники, без внешнего теста.";
    f.priority = "На рассмотрении";
    f.rationale = "Отдельный статус продукта нужен, чтобы не смешивать с Copilot.";
    f.deadline = "Нет данных";
    draft.features.push(f);
  }
  const updated = `На 23.11.2026 · production-код ${snapshot.body.commit}: ${row.production}\nМодели/голоса: ${row.modelsAndVoices}\nДействующий стандарт: ${row.currentStandard}\nВ Dev, не опубликовано: ${row.devNotPublished}\nНет данных: ${row.unknown}`;
  changes[f.id] = updated;
  f.actual = updated;
  f.evidence = `Production /api/build и git commit ${snapshot.body.commit}; решения replit.md; ${audit.source.passportBefore}. Без живой проверки клиента/Retell.`;
  f.verification = "Снимок кода; это не приёмка поведения на телефоне. Владельцем не принят.";
  f.acceptance = "Не принято; ждёт решения владельца по черновику v16.";
}
draft.contradictions += "\n23.11: старый заголовок паспорта v14 при внутреннем version 15; прежнее описание Copilot как работающего расходится с решением владельца о заморозке; сравнение production-кода с Dev не доказывает live-флаги, Retell или установленный iOS.";
draft.roadmap += "\n23.11: 679 + ограничение 8 слов + 682 — Dev, не production. Порядок: согласовать v16 отдельно; затем сверить production diff read-only, собрать один Publish с владельцем, первые три новых звонка Кати, отдельные разрешения на запись/почту.";
const afterText = productBookText(draft);
await writeFile(`${dir}/passport-v16-after-DRAFT.md`, afterText);
await writeFile(`${dir}/passport-v16-after-DRAFT.json`, JSON.stringify(draft, null, 2));
await writeFile(`${dir}/passport-diff.json`, JSON.stringify({ beforeVersion: original.version, afterVersion: draft.version,
  beforeSha256: sha(beforeText), afterSha256: sha(afterText), changedFeatureIds: Object.keys(changes),
  preservedFeatures: draft.features.length, canonicalWrites: 0, priorPassportEmbeddedVerbatim: draft.previousPassport === beforeText,
  publishedCommit: snapshot.body.commit, sourceRevision: 1340 }, null, 2));
if (readProductBook({ id: "draft", text: afterText } as any)?.version !== 16) throw Error("DRAFT_NOT_READABLE");
if (sha(await readFile(`${dir}/passport-before.md`, "utf8")) !== sha(beforeText)) throw Error("BEFORE_CHANGED");
console.log(JSON.stringify({ version: 16, bytes: Buffer.byteLength(afterText), features: draft.features.length,
  changed: Object.keys(changes), canonicalWrites: 0, beforeSha256: sha(beforeText) }));
