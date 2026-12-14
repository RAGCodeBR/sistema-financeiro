import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { storeEntryAttachment } from "../src/lib/entryAttachment.ts";

test("anexo de lançamento: insere dois PDFs homônimos sob RLS sem sobrescrever nem pedir UPDATE", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role authenticated; create schema storage;
      create table storage.objects(bucket_id text, name text, body text, primary key(bucket_id,name));
      grant usage on schema storage to authenticated; grant all on storage.objects to authenticated;
      alter table storage.objects enable row level security;`);
    await db.exec(await readFile(new URL("../supabase/migrations/20261006160000_attachments_key_fix.sql", import.meta.url), "utf8"));
    await db.exec("set role authenticated");
    const sql = "insert into storage.objects values ('attachments',$1,$2)";
    const oldUpsert = sql + " on conflict (bucket_id,name) do update set body=excluded.body";
    await db.query(oldUpsert, ["antigo", "original"]);
    await assert.rejects(db.query(oldUpsert, ["antigo","outro"]), {code:"42501"});
    const paths = [];
    for (const content of ["%PDF-1.4 teste A","%PDF-1.4 teste B"]) {
      const path = await storeEntryAttachment("lancamento", new File([content], "Recibo São.pdf"), async (key, file, options) => {
        assert.equal(options.upsert, false);
        assert.equal(options.contentType, "application/pdf");
        await db.query(sql, [key,await file.text()]);
        return {error:null};
      });
      assert.match(path,/^lancamento\/[\da-f-]+\/\d+-Recibo_Sao\.pdf$/);
      paths.push(path);
    }
    assert.notEqual(paths[0],paths[1]);
    assert.deepEqual((await db.query("select body from storage.objects order by body")).rows.map(x=>x.body),
      ["%PDF-1.4 teste A","%PDF-1.4 teste B","original"]);
  } finally { await db.close(); }
});
