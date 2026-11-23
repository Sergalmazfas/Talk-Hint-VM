import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, copyFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { approved682Envelope } from "../../script/approved-682-owner.mjs";

describe("operator runs with only tracked files, outside the checkout", () => {
  it("ships the accepted full proof, not a new or reconstructed model answer", async () => {
    expect((await approved682Envelope()).hash).toBe("3a5208720f63a1c428e24bb38ee3fc819cd32f5abe42f472af6ca7a0accba45f");
  });
  it.each(["--status", "--activate"])("%s works in a clean copy with mocked HTTP, zero paid calls", async action => {
    const dir = await mkdtemp(join(tmpdir(), "approved-682-clean-"));
    try {
      const checkout = join(dir, "checkout"), cwd = join(dir, "outside");
      await mkdir(join(checkout, "script/data"), { recursive: true }); await mkdir(cwd);
      for (const file of ["approved-682-owner.mjs", "data/682-v2-bootstrap.json.gz.b64"])
        await copyFile(join(process.cwd(), "script", file), join(checkout, "script", file));
      const preload = join(dir, "offline.mjs");
      await writeFile(preload, `
        let receipt, calls=0;
        globalThis.fetch=async(url,o)=>{
          if(url!=="https://talkhint.app/api/product-crew/approved-682")throw Error("URL");
          calls++;if(calls>3)throw Error("RETRY");
          if(o.method==="POST"){
            const b=JSON.parse(o.body);
            if(b.envelope.hash!=="3a5208720f63a1c428e24bb38ee3fc819cd32f5abe42f472af6ca7a0accba45f")throw Error("HASH");
            receipt={requestId:b.requestId,action:"activate",books:true,operatorQuestions:true};
            return new Response(JSON.stringify({receipt}));
          }
          return new Response(JSON.stringify({revision:7,receipts:receipt?[receipt]:[]}));
        };`);
      const args = ["--import", preload, join(checkout, "script/approved-682-owner.mjs"), action,
        ...(action === "--activate" ? ["--owner-approved", "--request-id=00000000-0000-4000-a000-000000000001"] : [])];
      const result = JSON.parse(execFileSync(process.execPath, args, {
        cwd, env: { PRODUCT_CREW_KEY: "fixture_".padEnd(50, "x") }, timeout: 10000, encoding: "utf8",
      }));
      expect(action === "--status" ? result.revision : result.receipt.books).toBe(action === "--status" ? 7 : true);
      expect(JSON.stringify(result)).not.toContain("fixture_");
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
