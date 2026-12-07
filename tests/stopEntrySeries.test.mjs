import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

test("encerra por vencimento e protege o histórico mesmo contra uma projeção atrasada", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated;
      create schema auth; create function auth.uid() returns uuid language sql as $$ select '00000000-0000-4000-8000-000000000001'::uuid $$;
      create table entries(id uuid primary key, series_id uuid, date date, status text, kind text, unit text);
      create function can_access_unit(text) returns boolean language sql as $$ select $1 = 'Consultoria' $$;
      create function can_manage_income() returns boolean language sql as $$ select false $$;`);
    await db.exec(await readFile(new URL("../supabase/migrations/20261207140000_stop_entry_series.sql", import.meta.url), "utf8"));
    const series = randomUUID(), other = randomUUID();
    const insert = async (date, status, group = series, kind = "despesa", unit = "Consultoria") => {
      const id = randomUUID();
      await db.query("insert into entries values ($1,$2,$3,$4,$5,$6)", [id,group,date,status,kind,unit]);
      return id;
    };
    const past = await insert("2026-11-10","previsto"), paid = await insert("2026-12-22","realizado"),
      unaffected = await insert("2027-01-10","previsto", other), earlier = await insert("2026-12-05","previsto"),
      selected = await insert("2026-12-10","previsto"), future = await insert("2027-01-10","previsto");
    const stop = (id, date) => db.query("select stop_entry_series($1,$2) as removed", [id,date]);
    await assert.rejects(stop(selected, "2026-11-01"), /mudou/);
    const income = await insert("2026-12-10","previsto", randomUUID(),"receita");
    await assert.rejects(stop(income,"2026-12-10"), /permissão/);
    const forbidden = await insert("2027-01-20","previsto",series,"despesa","Marketing");
    await assert.rejects(stop(selected,"2026-12-10"), /permissão/);
    await db.query("delete from entries where id=$1", [forbidden]);
    const { rows } = await stop(selected, "2026-12-10");
    assert.deepEqual(new Set(rows[0].removed), new Set([selected,future]));
    assert.deepEqual(new Set((await db.query("select id from entries")).rows.map(x=>x.id)), new Set([past,earlier,paid,unaffected,income]));
    await assert.rejects(insert("2028-01-10","previsto"), /encerrada/);
    await insert("2026-11-20","previsto");
  } finally { await db.close(); }
});
