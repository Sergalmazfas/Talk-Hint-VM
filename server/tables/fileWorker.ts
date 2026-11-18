import { importFile, exportFile, previewBook } from "./files";
import { validateBook } from "./contracts";

// Subprocess boundary: no DB, environment secrets or network clients.
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", s => {
  input += s;
  if (input.length > 100 * 1024 * 1024) process.exit(3);
});
process.stdin.on("end", async () => {
  try {
    const p = JSON.parse(input);
    if (p.op === "export") {
      const result = await exportFile(validateBook(p.book));
      process.stdout.write(JSON.stringify({ base64: result.toString("base64") }));
    } else {
      const book = await importFile(Buffer.from(p.base64, "base64"), p.mime, p.name, p.headers, p.columns);
      process.stdout.write(JSON.stringify(p.op === "preview" ? previewBook(book) : book));
    }
  } catch (e: any) {
    process.stdout.write(JSON.stringify({ error: typeof e?.code === "string" && /^TABLE_/.test(e.code) ? e.code : "TABLE_FILE_INVALID_OR_UNSUPPORTED" }));
    process.exitCode = 1;
  }
});
