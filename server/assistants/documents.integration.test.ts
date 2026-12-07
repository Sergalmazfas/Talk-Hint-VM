import { it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { withTableLab } from "../../scripts/assistants-step3-fixture";
import { TablePython } from "./tablePython";
import { AssistantStore } from "./store";
import { ConversationDocuments } from "./documents";
import { XLSX_MIME } from "../tables/contracts";

it.runIf(process.env.ASSISTANT_DB_TESTS === "1")("document selection cannot read another conversation or owner in the existing schema", async () => {
  await withTableLab(async l => {
    const files = new TablePython(l.tables, new AssistantStore(l.pool), {} as any, (l.tables as any).objects).files;
    const otherChat = randomUUID(), foreign = randomUUID(), otherOwner = randomUUID();
    await l.pool.query("INSERT INTO users(id,email) VALUES($1,$2)", [l.other, `${l.other}@example.invalid`]);
    await l.pool.query(`INSERT INTO chat_conversations(id,user_id,client_request_id,input_hash,title)
      VALUES($1,$2,$3,'synthetic','Other conversation')`, [otherChat, l.user, randomUUID()]);
    for (const [id, user] of [[foreign, l.user], [otherOwner, l.other]]) {
      await l.pool.query(`INSERT INTO chat_attachments(id,user_id,client_request_id,input_hash,name,mime_type,size,storage_key,status)
        VALUES($1,$2,$3,'synthetic','other.xlsx',$4,10,'not-downloaded','ready')`, [id, user, randomUUID(), XLSX_MIME]);
    }
    await l.pool.query(`INSERT INTO chat_messages(id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,attachment_ids)
      VALUES($1,$2,$3,0,$4,'synthetic','user','Other file','complete',$5::jsonb)`,
    [randomUUID(), l.user, otherChat, randomUUID(), JSON.stringify([foreign])]);
    const create = vi.fn(), reader = new ConversationDocuments(files, { responses: { create } } as any);
    const task: any = { user: l.user, conversation: l.conversation, text: "Read attachment" };
    expect((await reader.list(task)).map(a => a.id)).toEqual(expect.arrayContaining(l.attachmentIds));
    const download = vi.spyOn(files, "download");
    for (const id of [foreign, otherOwner]) {
      create.mockResolvedValue({ status: "completed", output_text: JSON.stringify({ attachmentIds: [id], question: null }),
        usage: { input_tokens: 1, output_tokens: 1 } });
      await expect(reader.run(task, { reserve: async () => "r", settle: async () => {} }, new AbortController().signal))
        .rejects.toThrow("DOCUMENT_ATTACHMENT_NOT_IN_CONVERSATION");
    }
    expect(download).not.toHaveBeenCalled();
    expect(l.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE)\b/i.test(s))).toBe(false);
  });
}, 120000);
