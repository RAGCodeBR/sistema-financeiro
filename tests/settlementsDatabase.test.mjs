import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { correctPaymentDates, financialRows, recordPayment, reversePayment } from "../src/lib/settlements.ts";

test("baixas no PostgreSQL: atomicidade, concorrência, recarga, reversão e série", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create table entries (
        id uuid primary key, series_id uuid, kind text, amount numeric(14,2),
        date date, paid_date date, status text, juros numeric(14,2), discount numeric(14,2)
      );
      create table entry_series_stops (series_id uuid primary key, stop_date date);
      insert into entries values(gen_random_uuid(), gen_random_uuid(), 'despesa', 15000,
          '2021-12-30', '2021-12-21', 'previsto', 0, 10000);`);
    await db.exec(await readFile(new URL("../supabase/migrations/20261221110000_entry_settlements.sql", import.meta.url), "utf8"));
    const get = async () => (await db.query("select *, date::text as date, paid_date::text as \"paidDate\", amount::float as amount from entries")).rows[0];
    const save = async (obj, revision) => db.query(`update entries set settlements=$1,
      settlement_version=$2, status=$3, paid_date=$4, juros=$5, discount=$6
      where id=$7 and settlement_version=$8 returning id`,
      [JSON.stringify(obj.settlements), obj.settlement_version, obj.status, obj.paidDate || null, obj.juros, obj.discount, obj.id, revision]);
    const original = await get();
    assert.equal(Number(original.discount), 10000);
    assert.deepEqual(original.settlements, []);
    const pay = (e, value, diff = "partial") => recordPayment(e, value, "2021-12-21", "2021-12-21", diff);
    const a = pay(original, 5000);
    assert.equal((await save(a, 0)).rows.length, 1);
    // Migração sobre uma baixa já feita na versão antiga.
    await db.exec(await readFile(new URL("../supabase/migrations/20261221160000_settlement_dates.sql", import.meta.url), "utf8"));
    assert.equal((await save(pay(original, 999), 0)).rows.length, 0);
    assert.deepEqual((await get()).settlements, a.settlements);
    await assert.rejects(db.exec("update entries set status='realizado'"), /histórico/);
    await assert.rejects(db.exec("update entries set amount=20000"), /valor original/);
    await assert.rejects(db.exec("update entries set settlements='[]'"), /histórico/);
    await db.exec("insert into entry_series_stops select series_id,date from entries");
    await assert.rejects(db.exec("delete from entries"), /parciais/);
    const b = pay(await get(), 2000);
    const first = a.settlements[0];
    for (const patch of [{ cents: -1 }, { cents: 1500000 }, { cents: null }, { date: "3000-01-01" }, { id: first.id }]) {
      await assert.rejects(save({ ...b, settlements: [first, { ...b.settlements[1], ...patch }] }, 1));
    }
    assert.equal((await get()).settlement_version, 1);
    const corrected = correctPaymentDates(await get(), {
      id: first.id, date: "2021-12-19", nextDueDate: "2022-01-05",
    }, "2021-12-21");
    for (const patch of [{cents: 400000}, {id: randomUUID()}, {bankId: "outro"}, {nextDueDate: "2021-12-18"},
      {nextDueDate: "2021-02-29"}, {nextDueDate: null}, {date: "3000-01-01"}]) {
      await assert.rejects(save({...corrected, settlements: [{...corrected.settlements[0], ...patch}]}, 1));
    }
    await save(corrected, 1);
    assert.equal((await save(b, 1)).rows.length, 0);
    assert.deepEqual(financialRows([await get()]).map(x => [x.date, x.amount]), [["2022-01-05", 10000], ["2021-12-19", 5000]]);
    const changedBack = correctPaymentDates(await get(), {id:first.id, date:first.date, nextDueDate:undefined}, "2021-12-21");
    await save(changedBack, 2);
    assert.deepEqual((await get()).settlements, a.settlements);
    const second = pay(await get(), 2000);
    await save(second, 3);
    const multiple = second.settlements.map(p => ({...p, date:"2021-12-18"}));
    await assert.rejects(save({...second,settlements:multiple,settlement_version:5},4), /uma baixa por vez/);
    await assert.rejects(save({...second,settlements:[{...first,nextDueDate:"2022-01-01"},second.settlements[1]],settlement_version:5},4), /última baixa/);
    const c = pay(await get(), 7900, "discount");
    await save(c, 4);
    assert.equal((await get()).status, "realizado");
    assert.equal(Number((await get()).discount), 100);
    await save(reversePayment(await get(), c.settlements[2].id), 5);
    await save(reversePayment(await get(), first.id), 6);
    await save(reversePayment(await get(), second.settlements[1].id), 7);
    assert.equal((await get()).status, "previsto");
    assert.deepEqual((await get()).settlements, []);
    await db.query(`insert into entries (id, kind, amount, date, status, settlements, settlement_version)
      values ($1, 'receita', 15000, '2021-12-30', 'previsto', $2, 1)`, [randomUUID(), JSON.stringify(a.settlements)]);
  } finally { await db.close(); }
});
